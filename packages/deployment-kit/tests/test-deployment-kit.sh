#!/usr/bin/env bash
set -euo pipefail

kit_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fakes="$kit_dir/tests/fakes"
catalyst_deploy="$kit_dir/bin/catalyst-deploy"
scratch="$(mktemp -d)"
# The SheetJS integrity of core's pnpm-lock.yaml, which lib/lock-integrity.mjs pins.
sheetjs_integrity="sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA=="
trap 'rm -rf "$scratch"' EXIT

fail() {
  echo "deployment-kit test: $*" >&2
  exit 1
}

assert_contains() {
  grep -Fq -e "$2" "$1" || fail "$1 does not contain: $2"
}

assert_not_contains() {
  if grep -Fq -e "$2" "$1"; then
    fail "$1 contains: $2"
  fi
}

# Line number of the first line of $1 that contains $2.
line_of() {
  grep -n -F -e "$2" "$1" | head -n 1 | cut -d: -f1
}

expect_failure() {
  local output="$scratch/failure-output"
  if "$@" >"$output" 2>&1; then
    fail "command unexpectedly succeeded: $*"
  fi
}

# bump and every install drop the SheetJS integrity; bump puts it back and check refuses a
# lockfile an install left without it.
test_bump_lock_integrity() {
  local deployment="$scratch/bump/deployment.fixture" fake_bin="$scratch/bump/bin"
  local xlsx=https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz
  mkdir -p "$deployment/deploy" "$fake_bin"
  printf 'INSTANCE=fixture\nIMAGE_REPOSITORY=ghcr.io/example/fixture\nAPP_PACKAGE=@example/fixture\nEXECUTION_WORKSPACES=1\n' \
    > "$deployment/deploy/deployment.env"
  printf '{"name":"@example/fixture","dependencies":{"@work-shape/catalyst-chat-ui":"0.7.0"}}\n' \
    > "$deployment/package.json"
  printf '#!/usr/bin/env bash\necho "\\"${2##*@}\\""\n' > "$fake_bin/npm"
  printf '#!/usr/bin/env bash\nexit 1\n' > "$fake_bin/gh"
  cat > "$fake_bin/pnpm" <<SH
#!/usr/bin/env bash
printf 'packages:\\n  xlsx@%s:\\n    resolution: {tarball: %s}\\n' "$xlsx" "$xlsx" > pnpm-lock.yaml
SH
  chmod +x "$fake_bin/npm" "$fake_bin/gh" "$fake_bin/pnpm"

  (cd "$deployment" && PATH="$fake_bin:$PATH" "$kit_dir/bin/catalyst-deploy" bump 0.8.0) \
    > "$scratch/bump/output" 2>&1 || { cat "$scratch/bump/output" >&2; fail "bump failed"; }
  assert_contains "$deployment/package.json" '"@work-shape/catalyst-chat-ui": "0.8.0"'
  assert_contains "$deployment/pnpm-lock.yaml" \
    "resolution: {integrity: $sheetjs_integrity, tarball: $xlsx}"

  # A later install drops it again.
  (cd "$deployment" && PATH="$fake_bin:$PATH" pnpm install)
  expect_failure env DEPLOYMENT_ROOT="$deployment" "$kit_dir/bin/catalyst-deploy" check --static
  assert_contains "$scratch/failure-output" "$xlsx has no integrity in the lockfile"
  assert_contains "$scratch/failure-output" "catalyst-deploy bump to the pinned version puts it back"
}

# The entry points here are stand-ins that record how they were started. What a real process
# does on a resolve-only run is held by tests/resolve-only-run.tooling.test.ts.
test_resolve_entry_points() {
  local deployment="$scratch/resolve/deployment.fixture" runs="$scratch/resolve/runs"
  local record='import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const config = basename(process.env.CLIENT_CONFIG_PATH);
appendFileSync(process.env.RUNS, `${basename(process.argv[1])} ${config} ${process.argv[2]}\n`);
const resolved = () => console.log("resolve-only: this process starts with this config");'
  mkdir -p "$deployment/config" "$deployment/dist"
  printf 'modules: {}\n' > "$deployment/config/app.base.yaml"
  printf 'extends: ./app.base.yaml\n' > "$deployment/config/app.staging.yaml"
  printf 'extends: "./app.base.yaml"\n' > "$deployment/config/app.production.yaml"
  printf '%s\nresolved();\n' "$record" > "$deployment/dist/server.js"
  printf '%s\nresolved();\n' "$record" > "$deployment/dist/migrate.js"
  printf '%s\nif (config === "app.production.yaml") { console.error("Module is enabled but this build ships no code for it"); process.exit(1); }\nresolved();\n' \
    "$record" > "$deployment/dist/workspace-command-worker.js"
  # Ends with code 0 and resolved nothing, as an entry point that is no process of the instance.
  printf '%s\n' "$record" > "$deployment/dist/artifact-preview-worker.js"

  expect_failure env RUNS="$runs" node "$kit_dir/lib/resolve-entry-points.mjs" "$deployment"
  assert_contains "$scratch/failure-output" "Module is enabled but this build ships no code for it"
  assert_contains "$scratch/failure-output" \
    "check-release: workspace-command-worker.js with app.production.yaml: stopped"
  assert_contains "$scratch/failure-output" "resolved server.js with app.production.yaml"
  assert_contains "$scratch/failure-output" \
    "check-release: artifact-preview-worker.js with app.staging.yaml: ended with code 0 and resolved nothing"
  assert_contains "$scratch/failure-output" \
    "entry points run: server.js, workspace-command-worker.js, artifact-preview-worker.js"
  assert_contains "$scratch/failure-output" \
    "entry points this deployment does not build: agent-run-worker.js, knowledge-worker.js"
  # Every process entry point once per config a release starts from, and nothing else in dist/.
  [[ "$(LC_ALL=C sort "$runs")" == "artifact-preview-worker.js app.production.yaml --resolve-only
artifact-preview-worker.js app.staging.yaml --resolve-only
server.js app.production.yaml --resolve-only
server.js app.staging.yaml --resolve-only
workspace-command-worker.js app.production.yaml --resolve-only
workspace-command-worker.js app.staging.yaml --resolve-only" ]] || fail "unexpected resolve-only runs: $(cat "$runs")"

  rm "$deployment/config/app.production.yaml" "$deployment/dist/artifact-preview-worker.js"
  RUNS="$runs" node "$kit_dir/lib/resolve-entry-points.mjs" "$deployment" >/dev/null

  rm "$deployment/dist/server.js" "$deployment/dist/workspace-command-worker.js"
  expect_failure env RUNS="$runs" node "$kit_dir/lib/resolve-entry-points.mjs" "$deployment"
  assert_contains "$scratch/failure-output" "No built process entry point found under dist/"
}

test_compose_watch_preflight() {
  local root="$scratch/compose-fixture"
  local fake_bin="$root/fake-bin"
  mkdir -p "$fake_bin"
  cat > "$fake_bin/docker" <<'SH'
#!/usr/bin/env bash
if [[ "$*" == "compose config --format json" ]]; then
  printf '{"name":"fixture-project","services":{"api":{}}}\n'
elif [[ "$*" == "compose ps --format json" ]]; then
  printf '[]\n'
else
  exit 2
fi
SH
  cat > "$fake_bin/ps" <<'SH'
#!/usr/bin/env bash
exit 0
SH
  chmod +x "$fake_bin/docker" "$fake_bin/ps"
  PATH="$fake_bin:$PATH" node "$kit_dir/dev/compose-watch-preflight.mjs" \
    --root "$root" --services api
}

test_ensure_compose_dev_images() {
  local root="$scratch/dev-images-fixture"
  local fake_bin="$root/fake-bin"
  mkdir -p "$fake_bin" "$root/packages/example"
  printf '{"name":"fixture"}\n' > "$root/package.json"
  printf '{"name":"example"}\n' > "$root/packages/example/package.json"
  printf 'FROM scratch\n' > "$root/Dockerfile"
  cat > "$fake_bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == "compose config --images api" ]]; then
  printf 'fixture-api\n'
elif [[ "$*" == "image inspect fixture-api" ]]; then
  [[ -f "$FAKE_DOCKER_IMAGE" ]] && printf 'sha256:fixture\n'
elif [[ "$*" == "compose build api" ]]; then
  touch "$FAKE_DOCKER_IMAGE"
  printf 'build\n' >> "$FAKE_DOCKER_BUILDS"
else
  exit 2
fi
SH
  chmod +x "$fake_bin/docker"

  local command=(
    node "$kit_dir/dev/ensure-compose-dev-images.mjs"
    --root "$root"
    --services api
    --inputs package.json Dockerfile
    --package-roots packages
  )
  FAKE_DOCKER_IMAGE="$root/image" FAKE_DOCKER_BUILDS="$root/builds" \
    PATH="$fake_bin:$PATH" "${command[@]}"
  [[ "$(wc -l < "$root/builds" | tr -d ' ')" == "1" ]] \
    || fail "initial development image build did not run exactly once"

  FAKE_DOCKER_IMAGE="$root/image" FAKE_DOCKER_BUILDS="$root/builds" \
    PATH="$fake_bin:$PATH" "${command[@]}"
  [[ "$(wc -l < "$root/builds" | tr -d ' ')" == "1" ]] \
    || fail "unchanged development images rebuilt"

  printf '{"name":"example","version":"2.0.0"}\n' \
    > "$root/packages/example/package.json"
  FAKE_DOCKER_IMAGE="$root/image" FAKE_DOCKER_BUILDS="$root/builds" \
    PATH="$fake_bin:$PATH" "${command[@]}"
  [[ "$(wc -l < "$root/builds" | tr -d ' ')" == "2" ]] \
    || fail "changed package manifest did not rebuild development images"
}

test_compose_helpers() {
  KIT_DIR="$kit_dir" node --input-type=module <<'NODE'
import { pathToFileURL } from "node:url";
const helpers = await import(pathToFileURL(`${process.env.KIT_DIR}/verify/compose-helpers.mjs`));
helpers.assert((await helpers.readReleaseDockerfile()).includes("FROM "), "platform Dockerfile");
const dockerfile = "FROM base AS api\nRUN api\nFROM base AS ui\nRUN ui\n";
helpers.assert(helpers.extractDockerStage(dockerfile, "api").includes("RUN api"), "stage");
const compose = "services:\n  api:\n    image: api\n  ui:\n    image: ui\n";
helpers.assert(helpers.extractServiceBlock(compose, "api").includes("image: api"), "service");
helpers.assert(
  helpers.workflowTagsImageSuffix("${{ env.IMAGE_REPOSITORY }}-api:latest", "api"),
  "workflow tag"
);
NODE
}

# Consumers call the packaged entry points directly after freeze C.
test_kit_paths() {
  bash "$kit_dir/lib/check-release.sh" --help > "$scratch/kit-help"
  assert_contains "$scratch/kit-help" "check-release.sh"
  node "$kit_dir/dev/compose-watch-preflight.mjs" --help > "$scratch/kit-help"
  assert_contains "$scratch/kit-help" "compose-watch-preflight.mjs"
  expect_failure node "$kit_dir/dev/ensure-compose-dev-images.mjs" --unknown-option
}

digest_a="sha256:$(printf '%064d' 1)"
digest_b="sha256:$(printf '%064d' 2)"
fixture_repository="ghcr.io/example/vivd-catalyst-fixture"

write_fixture_manifest() {
  local file="$1" release="$2" commit="$3"
  jq -n --arg release "$release" --arg commit "$commit" \
    --arg repository "$fixture_repository" --arg a "$digest_a" --arg b "$digest_b" '{
      schema: 1,
      release: $release,
      commits: { deployment: $commit, platform: $commit, capabilities: $commit },
      images: {
        api: "\($repository)-api@\($a)",
        ui: "\($repository)-ui@\($b)",
        "doc-worker": "\($repository)-doc-worker@\($a)",
        "workspace-command-worker": "\($repository)-workspace-command-worker@\($a)",
        "artifact-preview-worker": "\($repository)-artifact-preview-worker@\($a)",
        runner: "\($repository)-catalyst-runner-base@\($b)"
      }
    }' > "$file"
}

# The instance of the fixture deployment. A test sets it as a local to run under another name.
fixture_instance="fixture"

# A deployment repo named deployment.<fixture instance> with an origin, on main.
init_fixture_deployment() {
  local root="$1" deployment="$1/deployment.$fixture_instance"
  mkdir -p "$deployment/deploy" "$deployment/.github/workflows"
  cat > "$deployment/deploy/deployment.env" <<ENV
# The one input of the deployment kit.
INSTANCE=$fixture_instance
IMAGE_REPOSITORY=$fixture_repository
APP_PACKAGE=@example/fixture
EXECUTION_WORKSPACES=1
ENV
  printf 'services: {}\n' > "$deployment/docker-compose.prod.yml"
  printf '{$PUBLIC_HOSTNAMES} {\n}\n' > "$deployment/deploy/Caddyfile"
  printf '{"name":"@example/fixture","dependencies":{"@work-shape/catalyst-core":"0.8.0"}}\n' > "$deployment/package.json"
  printf 'name: Deploy\n' > "$deployment/.github/workflows/deploy.yml"
  git init -q --bare "$root/origin.git"
  git -C "$deployment" init -q -b main
  git -C "$deployment" config user.name Fixture
  git -C "$deployment" config user.email fixture@example.test
  git -C "$deployment" add -A
  git -C "$deployment" commit -qm "fixture"
  git -C "$deployment" remote add origin "$root/origin.git"
  git -C "$deployment" push -q origin main
}

test_deployment_env() {
  local root="$scratch/env-fixture" deployment="$scratch/env-fixture/deployment.fixture"
  init_fixture_deployment "$root"
  mkdir -p "$deployment/src/nested"
  (
    cd "$deployment/src/nested"
    # shellcheck source=../lib/deployment-env.sh
    source "$kit_dir/lib/deployment-env.sh"
    load_deployment_env
    [[ "$DEPLOYMENT_ROOT" == "$deployment" ]] || fail "deployment root was not found from a subdirectory"
    [[ "$REMOTE_APP_DIR" == "/opt/vivd-catalyst/fixture" ]] || fail "unexpected app dir"
    [[ "$REMOTE_ENV_FILE" == "/etc/vivd-catalyst/fixture/app.env" ]] || fail "unexpected env file"
  )

  local env_file="$deployment/deploy/deployment.env" original
  original="$(cat "$env_file")"
  printf '%s\nSERVICES=api\n' "$original" > "$env_file"
  expect_failure env DEPLOYMENT_ROOT="$deployment" "$catalyst_deploy" check --static
  assert_contains "$scratch/failure-output" "unknown key SERVICES"
  local refused
  for refused in Fixture/.. -fixture fixture_one; do
    printf '%s\n' "${original/INSTANCE=fixture/INSTANCE=$refused}" > "$env_file"
    expect_failure env DEPLOYMENT_ROOT="$deployment" "$catalyst_deploy" check --static
    assert_contains "$scratch/failure-output" "INSTANCE must be"
  done
  printf '%s\n' "${original/EXECUTION_WORKSPACES=1/EXECUTION_WORKSPACES=yes}" > "$env_file"
  expect_failure env DEPLOYMENT_ROOT="$deployment" "$catalyst_deploy" check --static
  assert_contains "$scratch/failure-output" "EXECUTION_WORKSPACES must be 0 or 1"

  expect_failure env -u DEPLOYMENT_ROOT bash -c 'cd / && "$0" deploy --host h --manifest m' \
    "$catalyst_deploy"
  assert_contains "$scratch/failure-output" "no deploy/deployment.env here or above"
}

test_release_manifest() {
  local root="$scratch/manifest-fixture" deployment="$scratch/manifest-fixture/deployment.fixture"
  local manifest="$scratch/manifest-fixture/manifest.json" commit images
  init_fixture_deployment "$root"
  commit="$(git -C "$deployment" rev-parse HEAD)"
  images="$(jq -c '.images' <(write_fixture_manifest /dev/stdout staging-1 "$commit"))"

  (cd "$deployment" && "$catalyst_deploy" manifest write --release staging-2026.10.06-1 \
    --images "$(jq -c '{api, ui}' <<< "$images")" \
    --images "$(jq -c 'del(.api, .ui)' <<< "$images")") > "$manifest"
  [[ "$(jq -r '.schema' "$manifest")" == "2" ]] || fail "manifest schema is not 2"
  [[ "$(jq -r '.commits.deployment' "$manifest")" == "$commit" ]] \
    || fail "manifest does not record the deployment commit"
  [[ "$(jq -r '.catalystVersion' "$manifest")" == "0.8.0" ]] \
    || fail "manifest does not record the published version"
  [[ "$(jq -c '.commits | keys' "$manifest")" == '["deployment"]' ]] \
    || fail "manifest includes source commits"
  # Earlier immutable manifests remain readable for rollback.
  write_fixture_manifest "$scratch/legacy-manifest.json" staging-1 "$commit"
  "$catalyst_deploy" manifest check "$scratch/legacy-manifest.json" --commit "$commit"
  "$catalyst_deploy" manifest check "$manifest" --commit "$commit"
  # The PDF renderer's image is optional: a release has it when the deployment builds it.
  (cd "$deployment" && "$catalyst_deploy" manifest write --release staging-2026.10.06-1 \
    --images "$(jq -c '. + {"preview-capture": .api}' <<< "$images")") > "$scratch/with-renderer.json"
  "$catalyst_deploy" manifest check "$scratch/with-renderer.json" --commit "$commit"
  expect_failure "$catalyst_deploy" manifest check "$manifest" --commit "$(printf '%040d' 9)"
  assert_contains "$scratch/failure-output" "another deployment commit"

  # One image short, a tag instead of a digest, a production tag as release, an unknown schema.
  expect_failure bash -c 'cd "$1" && "$2" manifest write --release staging-1 --images "$3"' _ \
    "$deployment" "$catalyst_deploy" "$(jq -c 'del(.runner)' <<< "$images")"
  local broken="$scratch/manifest-fixture/broken.json" filter
  for filter in \
    '.images.api = "ghcr.io/example/api:latest"' \
    '.release = "v2026.10.06-1"' \
    '.images.extra = .images.api' \
    '.images["preview-capture"] = "ghcr.io/example/preview-capture:latest"' \
    '.schema = 3'
  do
    jq "$filter" "$manifest" > "$broken"
    expect_failure "$catalyst_deploy" manifest check "$broken"
    assert_contains "$scratch/failure-output" "invalid manifest"
  done

  local fixtures="$scratch/manifest-fixture/gh"
  mkdir -p "$fixtures"
  cp "$manifest" "$fixtures/release-manifest.json"
  jq -n --arg ref staging-2026.10.06-1 '[{ id: 7, ref: $ref }, { id: 8, ref: "staging-other" }]' \
    > "$fixtures/deployments.json"
  local gh_env=(env "PATH=$fakes:$PATH" "GH_FIXTURES=$fixtures" "GH_LOG=$fixtures/gh.log")

  "${gh_env[@]}" "$catalyst_deploy" manifest fetch staging-2026.10.06-1 "$scratch/fetched.json"
  cmp -s "$scratch/fetched.json" "$manifest" || fail "manifest fetch did not download the asset"

  printf '[{ "state": "in_progress" }, { "state": "failure" }]\n' > "$fixtures/statuses.json"
  expect_failure "${gh_env[@]}" "$catalyst_deploy" manifest staging-deployed "$manifest"
  assert_contains "$scratch/failure-output" "has no successful staging deployment"
  printf '[{ "state": "in_progress" }, { "state": "success" }]\n' > "$fixtures/statuses.json"
  "${gh_env[@]}" "$catalyst_deploy" manifest staging-deployed "$manifest" > "$scratch/staging-deployed"
  assert_contains "$scratch/staging-deployed" "was deployed to staging successfully (deployment 7)"
  assert_contains "$fixtures/gh.log" \
    "api repos/{owner}/{repo}/deployments?environment=staging&sha=$commit&per_page=100"
  assert_not_contains "$fixtures/gh.log" "deployments/8/statuses"
}

test_publish() {
  local root="$scratch/publish-fixture" deployment="$scratch/publish-fixture/deployment.fixture"
  local fixtures="$scratch/publish-fixture/gh" commit
  init_fixture_deployment "$root"
  commit="$(git -C "$deployment" rev-parse HEAD)"
  mkdir -p "$fixtures"
  local publish=(env "PATH=$fakes:$PATH" "GH_FIXTURES=$fixtures" "GH_LOG=$fixtures/gh.log"
    "DEPLOYMENT_ROOT=$deployment" "$catalyst_deploy" publish)

  # Staging tags the pushed main commit; anything else is refused.
  printf 'dirty\n' > "$deployment/untracked"
  expect_failure "${publish[@]}" staging --skip-local-checks
  assert_contains "$scratch/failure-output" "working tree has uncommitted changes"
  rm "$deployment/untracked"
  git -C "$deployment" switch -q -c feature
  expect_failure "${publish[@]}" staging --skip-local-checks
  assert_contains "$scratch/failure-output" "publish from main"
  git -C "$deployment" switch -q main
  expect_failure "${publish[@]}" staging --skip-local-checks --tag v1
  assert_contains "$scratch/failure-output" "staging tags must start with staging-"

  "${publish[@]}" staging --skip-local-checks --tag staging-2026.10.06-1 > "$scratch/publish-output"
  [[ "$(git -C "$root/origin.git" rev-parse 'refs/tags/staging-2026.10.06-1^{commit}')" == "$commit" ]] \
    || fail "publish staging did not push the tag for main"
  assert_contains "$scratch/publish-output" "Published staging tag: staging-2026.10.06-1"
  assert_contains "$fixtures/gh.log" "--branch staging-2026.10.06-1 --event push"

  # Production promotes a staging release, and only one that staging ran.
  write_fixture_manifest "$fixtures/release-manifest.json" staging-2026.10.06-1 "$commit"
  jq -n '[{ id: 7, ref: "staging-2026.10.06-1" }]' > "$fixtures/deployments.json"
  printf '[{ "state": "failure" }]\n' > "$fixtures/statuses.json"
  : > "$fixtures/gh.log"
  expect_failure "${publish[@]}" production --tag v2026.10.06-1
  assert_contains "$scratch/failure-output" "has no successful staging deployment"
  [[ -z "$(git -C "$deployment" tag --list 'v*')" ]] \
    || fail "publish production tagged a release that staging did not run"
  assert_not_contains "$fixtures/gh.log" "workflow run"

  expect_failure "${publish[@]}" production --tag v2026.10.06-1 --release v2026.10.01-1
  assert_contains "$scratch/failure-output" "--release must be a staging-* tag"
  rm "$fixtures/release-manifest.json"
  expect_failure "${publish[@]}" production --tag v2026.10.06-1
  assert_contains "$scratch/failure-output" "has no release-manifest.json"

  # A commit after the staging release must not change what production gets.
  write_fixture_manifest "$fixtures/release-manifest.json" staging-2026.10.06-1 "$commit"
  printf '[{ "state": "success" }]\n' > "$fixtures/statuses.json"
  git -C "$deployment" commit -q --allow-empty -m "later"
  git -C "$deployment" push -q origin main
  : > "$fixtures/gh.log"
  "${publish[@]}" production --tag v2026.10.06-1 --release staging-2026.10.06-1 \
    > "$scratch/publish-output"
  [[ "$(git -C "$root/origin.git" rev-parse 'refs/tags/v2026.10.06-1^{commit}')" == "$commit" ]] \
    || fail "publish production did not tag the commit of the staging release"
  assert_contains "$fixtures/gh.log" "release create v2026.10.06-1"
  assert_contains "$fixtures/gh.log" "workflow run deploy.yml --ref v2026.10.06-1 -f environment=production"
  assert_contains "$scratch/publish-output" "Deploy run: https://github.example/runs/4711"

  # Without --release, production promotes the staging release of origin/main.
  expect_failure "${publish[@]}" production --tag v2026.10.06-2
  assert_contains "$scratch/failure-output" "origin/main has no staging release"
}

# Runs the kit's deploy against a fake ssh and rsync; the capture lands in $1.
capture_fixture_deploy() {
  local capture="$1" root="$1/workspace" deployment="$1/workspace/deployment.$fixture_instance"
  shift
  mkdir -p "$capture"
  init_fixture_deployment "$root"
  write_fixture_manifest "$capture/manifest.json" staging-2026.10.06-1 \
    "$(git -C "$deployment" rev-parse HEAD)"
  (cd "$deployment" && PATH="$fakes:$PATH" CAPTURE_DIR="$capture" "$catalyst_deploy" deploy \
    --host host.example.test --manifest "$capture/manifest.json" "$@" <<< "stdin of the caller") \
    > "$capture/output"
}

test_deploy() {
  local capture="$scratch/deploy-capture"
  capture_fixture_deploy "$capture"
  assert_contains "$capture/output" "Deploying staging-2026.10.06-1 to host.example.test"

  # The host keeps its paths: scripts in the app directory, units under deploy/systemd.
  local app_dir=/opt/vivd-catalyst/fixture path
  for path in docker-compose.prod.yml deploy/Caddyfile backup-postgres.sh restore-postgres.sh \
    deploy/systemd/vivd-catalyst-fixture-backup.service \
    deploy/systemd/vivd-catalyst-fixture-backup.timer check-upload.mjs \
    continuous-backup.sh deploy/systemd/vivd-catalyst-fixture-continuous-backup.service \
    deploy/systemd/vivd-catalyst-fixture-continuous-backup.timer \
    deploy/systemd/vivd-catalyst-fixture-base-backup.service \
    deploy/systemd/vivd-catalyst-fixture-base-backup.timer
  do
    assert_contains "$capture/rsync.log" " deploy@host.example.test $app_dir/$path "
  done
  [[ "$(wc -l < "$capture/rsync.log" | tr -d ' ')" == "12" ]] \
    || fail "deploy sent files that are not part of a release"
  if grep -R -q '@INSTANCE' "$capture/host"; then
    fail "a host file was sent with an unfilled placeholder"
  fi
  local host="$capture/host$app_dir"
  assert_contains "$host/backup-postgres.sh" "app_dir=\"\${APP_DIR:-$app_dir}\""
  assert_contains "$host/backup-postgres.sh" "env_file=\"\${ENV_FILE:-/etc/vivd-catalyst/fixture/app.env}\""
  assert_contains "$host/backup-postgres.sh" "name=\"fixture-\${POSTGRES_DB}-"
  assert_contains "$host/restore-postgres.sh" "app_dir=\"\${APP_DIR:-$app_dir}\""
  assert_contains "$host/deploy/systemd/vivd-catalyst-fixture-backup.service" \
    "ExecStart=$app_dir/backup-postgres.sh"
  assert_contains "$host/deploy/systemd/vivd-catalyst-fixture-backup.service" \
    "Description=Back up Fixture Postgres to object storage"
  bash -n "$host/backup-postgres.sh"
  bash -n "$host/restore-postgres.sh"

  # Two ssh calls: create the directories, then run the remote script. The script
  # travels as an argument and ssh gets no stdin, see lib/deploy.sh.
  [[ "$(cat "$capture/ssh.count")" == "2" ]] || fail "deploy made an unexpected number of ssh calls"
  assert_contains "$capture/ssh-1.command" "mkdir -p '$app_dir/deploy/scripts' '$app_dir/deploy/systemd'"
  [[ "$(cat "$capture/ssh-2.target")" == "deploy@host.example.test" ]] || fail "unexpected ssh target"
  [[ ! -s "$capture/ssh-2.stdin" ]] || fail "the remote script could read the caller's stdin"
  local remote_command="$capture/ssh-2.command"
  assert_contains "$remote_command" "REMOTE_APP_DIR=$app_dir REMOTE_ENV_FILE=/etc/vivd-catalyst/fixture/app.env"
  assert_contains "$remote_command" "IMAGE_REPOSITORY=$fixture_repository IMAGE_TAG=staging-2026.10.06-1"
  assert_contains "$remote_command" "API_IMAGE_DIGEST=$digest_a UI_IMAGE_DIGEST=$digest_b"
  # A release without the PDF renderer sends none of its files.
  assert_contains "$remote_command" "PREVIEW_CAPTURE_IMAGE_DIGEST='' RUNNER_IMAGE_DIGEST="
  assert_not_contains "$capture/rsync.log" "preview-capture"
  assert_contains "$remote_command" "RUNNER_IMAGE_DIGEST=$digest_b AGENT_WORKSPACE_IMAGE_DIGEST='' EXECUTION_WORKSPACES=1 RESTORE=0 bash -c "
  if grep -v '^[[:space:]]*#' "$kit_dir/lib/deploy.sh" | grep -E 'bash -s([[:space:]"]|$)' > /dev/null; then
    fail "deploy.sh must not feed the remote script to bash on stdin"
  fi

  # A manifest of another image repository is not this instance's release.
  jq '.images |= map_values(sub("vivd-catalyst-fixture"; "vivd-catalyst-other"))' \
    "$capture/manifest.json" > "$capture/foreign.json"
  expect_failure env "PATH=$fakes:$PATH" "CAPTURE_DIR=$capture" \
    "DEPLOYMENT_ROOT=$capture/workspace/deployment.fixture" \
    "$catalyst_deploy" deploy --host host.example.test --manifest "$capture/foreign.json"
  assert_contains "$scratch/failure-output" "Unexpected image name for api"
  expect_failure env "DEPLOYMENT_ROOT=$capture/workspace/deployment.fixture" \
    "$catalyst_deploy" deploy --host host.example.test --manifest "$capture/manifest.json" \
    --remote-app-dir /srv/elsewhere
  assert_contains "$scratch/failure-output" "Unknown argument: --remote-app-dir"
}

# The scripts that run on the host expand empty arrays under "set -u". The hosts'
# bash accepts that; bash before 4.4 (macOS) does not, so those cases run on Linux only.
has_host_bash() {
  if (( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404 )); then
    return 0
  fi
  echo "deployment-kit test: bash $BASH_VERSION is older than the hosts', skipping $1" >&2
  return 1
}

# Runs the command a deploy sends to the host, with docker, sudo and the backup
# script replaced. HOST_LOG lists what ran, in order.
run_remote_deploy() {
  local capture="$1" host="$2"
  shift 2
  local app_dir="$host/app" bin="$host/bin"
  mkdir -p "$app_dir" "$bin" "$host/state"
  cp "$fakes/host-docker" "$bin/docker"
  printf '#!/usr/bin/env bash\necho "sleep $*" >> "$HOST_LOG"\nexit 0\n' > "$bin/sleep"
  cat > "$bin/sudo" <<'SH'
#!/usr/bin/env bash
if [[ "$1" == "install" ]]; then
  cp "${@: -2:1}" "${@: -1}"
else
  exec "$@"
fi
SH
  cat > "$app_dir/backup-postgres.sh" <<'SH'
#!/usr/bin/env bash
echo "backup-postgres.sh $* prefix=$BACKUP_PREFIX app=$APP_DIR env=$ENV_FILE" >> "$HOST_LOG"
[[ "${HOST_BACKUP_FAILS:-0}" != "1" ]]
SH
  cp "$app_dir/backup-postgres.sh" "$app_dir/restore-postgres.sh"
  cat > "$app_dir/continuous-backup.sh" <<'SH'
#!/usr/bin/env bash
echo "continuous-backup.sh $* app=$APP_DIR env=$ENV_FILE" >> "$HOST_LOG"
[[ "${HOST_RESTORE_FAILS:-0}" != "1" ]] || exit 1
SH
  grep '^rclone_image=' "$kit_dir/host/continuous-backup.sh" >> "$app_dir/continuous-backup.sh"
  cp "$kit_dir/host/check-upload.mjs" "$app_dir/"
  chmod +x "$bin"/* "$app_dir"/*.sh
  printf 'POSTGRES_DB=agent_chat\nPUBLIC_HOSTNAMES=a.example.test,b.example.test\nIMAGE_TAG=previous\n' \
    > "$host/app.env"
  if [[ -n "${HOST_APP_UPLOAD_TIMEOUT:-}" ]]; then
    printf 'UPLOAD_CHECK_TIMEOUT_SECONDS=%s\n' "$HOST_APP_UPLOAD_TIMEOUT" >> "$host/app.env"
  fi
  if [[ -n "${HOST_APP_ENV:-}" ]]; then
    printf '%s\n' "$HOST_APP_ENV" >> "$host/app.env"
  fi
  # The command names the real host paths; point it at the scratch host instead.
  sed -e "s#REMOTE_APP_DIR=[^ ]*#REMOTE_APP_DIR=$app_dir#" \
    -e "s#REMOTE_ENV_FILE=[^ ]*#REMOTE_ENV_FILE=$host/app.env#" \
    "$capture/ssh-2.command" > "$host/command"
  local host_path="$bin:$PATH"
  if [[ "${HOST_MINIMAL_PATH:-0}" == "1" ]]; then
    # Only Ubuntu base utilities and Docker; no jq, Node, Python, gh or AWS CLI.
    local tool
    for tool in bash chmod awk mktemp cp rm sed grep wc tr nohup sh cat touch tee tail; do
      ln -s "$(command -v "$tool")" "$bin/$tool"
    done
    host_path="$bin"
    env "PATH=$host_path" bash -c 'command -v jq' >/dev/null 2>&1 && fail "host fixture contains jq"
  fi
  env "PATH=$host_path" "HOST_LOG=$host/log" "HOST_STATE=$host/state" "$@" \
    bash -c "$(cat "$host/command")" > "$host/output" 2>&1 < /dev/null
}

test_remote_deploy() {
  local capture="$scratch/deploy-capture" host="$scratch/host" log="$scratch/host/log"
  local release="staging-2026.10.06-1"
  run_remote_deploy "$capture" "$host" || { cat "$host/output" >&2; fail "remote deploy failed"; }
  assert_contains "$host/output" "All services run the images of $release."

  # The release reaches the env file for later manual Compose commands.
  assert_contains "$host/app.env" "IMAGE_TAG=$release"
  assert_contains "$host/app.env" "API_IMAGE_DIGEST=$digest_a"
  assert_contains "$host/app.env" "RUNNER_IMAGE_DIGEST=$digest_b"
  assert_contains "$host/app.env" 'PUBLIC_HOSTNAMES="a.example.test, b.example.test"'
  assert_not_contains "$host/app.env" "IMAGE_TAG=previous"

  # Order: pull, postgres, backup under pre-deploy/, migrate, services, health, roll.
  local profile="compose --profile execution-workspaces --env-file $host/app.env -f $host/app/docker-compose.prod.yml"
  local backup="backup-postgres.sh pre-deploy-$release prefix=pre-deploy app=$host/app env=$host/app.env"
  local previous=0 current step
  for step in \
    "docker create --pull never rclone/rclone:" \
    "docker image prune --all --force" \
    "docker rm rclone-holder" \
    "docker $profile pull" \
    "docker pull $fixture_repository-catalyst-runner-base:$release@$digest_b" \
    "docker $profile up -d --wait postgres" \
    "$backup" \
    "docker $profile run --rm -T migrate" \
    "docker $profile up -d api doc-worker artifact-preview-worker ui caddy workspace-command-worker" \
    "docker $profile exec -T api node -e" \
    "docker $profile up -d --no-deps --no-recreate --scale agent-run-worker=2 agent-run-worker" \
    "docker inspect -f {{.Config.Image}} {{.State.Running}} api-new" \
    "docker $profile exec -T api sh -c printf %s \"\$CHAT_SERVER_CREDENTIAL\" | node --input-type=module -e"
  do
    current="$(line_of "$log" "$step")"
    [[ -n "$current" ]] || fail "remote deploy did not run: $step"
    (( current > previous )) || fail "remote deploy ran out of order: $step"
    previous="$current"
  done
  assert_not_contains "$log" "--profile preview-capture"
  assert_not_contains "$log" "preview-capture.compose.yml"
  assert_not_contains "$log" "docker rm --force"
  assert_not_contains "$log" "continuous-backup.sh"
  assert_not_contains "$host/app.env" "PREVIEW_CAPTURE"
  if grep -E 'up -d [^-].*agent-run-worker' "$log" | grep -v -e '--no-recreate' > /dev/null; then
    fail "agent-run-worker was recreated instead of rolled"
  fi

  # The previous worker is stopped only after the new one runs, and in the background.
  assert_contains "$host/output" "Draining previous agent-run-worker container(s) in the background: agent-run-worker-old"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    grep -Fq "docker rm agent-run-worker-old" "$log" && break
    command sleep 0.5
  done
  (( $(line_of "$log" "docker stop agent-run-worker-old") \
    > $(line_of "$log" "docker inspect -f {{.State.Running}} agent-run-worker-new") )) \
    || fail "the previous agent-run-worker was stopped before the new one was verified"
  local service
  for service in api agent-run-worker doc-worker artifact-preview-worker ui workspace-command-worker; do
    assert_contains "$log" "docker inspect -f {{.Config.Image}} {{.State.Running}} $service-new"
  done

  # A failed backup aborts before migrations and before any service is replaced.
  host="$scratch/host-backup-fails"
  if run_remote_deploy "$capture" "$host" HOST_BACKUP_FAILS=1; then
    fail "remote deploy went on after a failed pre-deploy backup"
  fi
  assert_contains "$host/log" "backup-postgres.sh pre-deploy-$release"
  assert_not_contains "$host/log" "run --rm -T migrate"
  assert_not_contains "$host/log" "up -d api"

  # A service that does not run the release digest fails the deploy.
  for service in api agent-run-worker ui; do
    host="$scratch/host-stale-$service"
    if run_remote_deploy "$capture" "$host" "HOST_STALE_SERVICE=$service"; then
      fail "remote deploy passed although $service runs another image"
    fi
    assert_contains "$host/output" "Service $service is not running the release image"
  done

  # The services run, and then a file has to get through them.
  assert_contains "$scratch/host/output" "upload-check: a file uploaded as catalyst-deploy-check was processed"
  host="$scratch/host-upload-stuck"
  if run_remote_deploy "$capture" "$host" HOST_UPLOAD_CHECK=stuck; then
    fail "remote deploy passed although the uploaded file was not processed"
  fi
  assert_contains "$host/output" 'its state is still "queued"'
  assert_contains "$host/output" \
    "upload-check: job of the file: conversation_attachment.preprocess is queued, attempt 0 of 3"
  assert_contains "$host/output" "The upload check failed: $release runs"
  assert_contains "$host/log" "logs --tail=30 doc-worker"

  # Without execution workspaces neither the worker nor the runner is touched.
  has_host_bash "the deploy without execution workspaces" || return 0
  capture="$scratch/deploy-capture-without-workspaces"
  mkdir -p "$capture"
  init_fixture_deployment "$capture/workspace"
  sed -i.bak 's/^EXECUTION_WORKSPACES=1$/EXECUTION_WORKSPACES=0/' \
    "$capture/workspace/deployment.fixture/deploy/deployment.env"
  write_fixture_manifest "$capture/manifest.json" "$release" "$(printf '%040d' 3)"
  (cd "$capture/workspace/deployment.fixture" && PATH="$fakes:$PATH" CAPTURE_DIR="$capture" \
    "$catalyst_deploy" deploy --host host.example.test --manifest "$capture/manifest.json") \
    > /dev/null
  host="$scratch/host-without-workspaces"
  run_remote_deploy "$capture" "$host" || { cat "$host/output" >&2; fail "remote deploy failed"; }
  assert_not_contains "$host/log" "execution-workspaces"
  assert_not_contains "$host/log" "catalyst-runner-base"
  assert_not_contains "$host/log" "workspace-command-worker"
}

# A rebuild on an empty host: Postgres must not start before the restore, because it would create
# an empty database that the instance then runs on.
test_restore_deploy() {
  local capture="$scratch/restore-capture" host="$scratch/host-restore"
  capture_fixture_deploy "$capture" --restore
  run_remote_deploy "$capture" "$host" || { cat "$host/output" >&2; fail "restoring deploy failed"; }
  local restore="continuous-backup.sh restore app=$host/app env=$host/app.env"
  (( $(line_of "$host/log" " pull") < $(line_of "$host/log" "$restore") \
    && $(line_of "$host/log" "$restore") < $(line_of "$host/log" "up -d --wait postgres") )) \
    || fail "the restore did not run between the pull and the first start of Postgres"

  host="$scratch/host-restore-fails"
  if run_remote_deploy "$capture" "$host" HOST_RESTORE_FAILS=1; then
    fail "remote deploy went on after a failed restore"
  fi
  assert_contains "$host/log" "continuous-backup.sh restore"
  assert_not_contains "$host/log" "up -d"
  assert_not_contains "$host/log" "run --rm -T migrate"
}

# The PDF renderer (PDF-1): a release that bakes the preview-capture image carries its overlay and
# seccomp profile to the host, and the host env file turns it on.
test_preview_capture_deploy() {
  local capture="$scratch/renderer-capture" release="staging-2026.10.06-1" app_dir=/opt/vivd-catalyst/fixture
  local deployment="$scratch/renderer-capture/workspace/deployment.fixture"
  mkdir -p "$capture"
  init_fixture_deployment "$capture/workspace"
  write_fixture_manifest "$capture/plain.json" "$release" "$(git -C "$deployment" rev-parse HEAD)"
  jq --arg image "$fixture_repository-preview-capture@$digest_b" '.images["preview-capture"] = $image' \
    "$capture/plain.json" > "$capture/manifest.json"
  (cd "$deployment" && PATH="$fakes:$PATH" CAPTURE_DIR="$capture" \
    "$catalyst_deploy" deploy --host host.example.test --manifest "$capture/manifest.json") > /dev/null
  assert_contains "$capture/ssh-2.command" "PREVIEW_CAPTURE_IMAGE_DIGEST=$digest_b RUNNER_IMAGE_DIGEST="
  assert_contains "$capture/rsync.log" " deploy@host.example.test $app_dir/deploy/preview-capture.compose.yml "
  assert_contains "$capture/rsync.log" " deploy@host.example.test $app_dir/deploy/preview-capture-seccomp.json "
  cmp -s "$kit_dir/docker/preview-capture-seccomp.json" \
    "$capture/host$app_dir/deploy/preview-capture-seccomp.json" || fail "the seccomp profile changed on its way"
  [[ "$(wc -l < "$capture/rsync.log" | tr -d ' ')" == "14" ]] || fail "deploy sent unexpected renderer files"

  jq '.images["preview-capture"] = "ghcr.io/example/other-preview-capture@\(.images.api | split("@")[1])"' \
    "$capture/manifest.json" > "$capture/foreign.json"
  expect_failure env "PATH=$fakes:$PATH" "CAPTURE_DIR=$capture" "DEPLOYMENT_ROOT=$deployment" \
    "$catalyst_deploy" deploy --host host.example.test --manifest "$capture/foreign.json"
  assert_contains "$scratch/failure-output" "Unexpected image name for preview-capture"

  local token="fixture-preview-capture-token-0123456789"
  local on="PREVIEW_CAPTURE_ENABLED=true
PREVIEW_CAPTURE_SERVICE_TOKEN=$token
CHAT_UI_ORIGIN=https://chat.example.test"

  # Off, the default: the release's image is neither pulled nor started.
  local host="$scratch/renderer-off"
  run_remote_deploy "$capture" "$host" || { cat "$host/output" >&2; fail "remote deploy failed"; }
  assert_not_contains "$host/log" "--profile preview-capture"
  assert_not_contains "$host/log" "preview-capture env:"
  assert_not_contains "$host/log" "docker rm --force"

  # On: the overlay and its profile join every Compose command, and the service runs the release.
  host="$scratch/renderer-on"
  HOST_APP_ENV="$on" run_remote_deploy "$capture" "$host" \
    || { cat "$host/output" >&2; fail "remote deploy with the renderer failed"; }
  local compose="docker compose --profile execution-workspaces --profile preview-capture --env-file $host/app.env -f $host/app/docker-compose.prod.yml -f $host/app/deploy/preview-capture.compose.yml"
  assert_contains "$host/log" "$compose pull"
  assert_contains "$host/log" "$compose up -d api doc-worker artifact-preview-worker ui caddy workspace-command-worker preview-capture"
  assert_contains "$host/log" "$compose up -d --no-deps --no-recreate --scale agent-run-worker=2 agent-run-worker"
  local image="$fixture_repository-preview-capture:$release@$digest_b"
  assert_contains "$host/log" \
    "preview-capture env: image=$image seccomp=$host/app/deploy/preview-capture-seccomp.json interface=https://chat.example.test"
  assert_contains "$host/log" "docker inspect -f {{.Config.Image}} {{.State.Running}} preview-capture-new"
  assert_contains "$host/app.env" "PREVIEW_CAPTURE_IMAGE=$image"
  assert_contains "$host/output" "All services run the images of $release."
  assert_not_contains "$host/output" "$token"
  # A token that is there is kept as it is.
  [[ "$(grep -c '^PREVIEW_CAPTURE_SERVICE_TOKEN=' "$host/app.env")" == 1 ]] \
    || fail "the deploy added a second renderer token"
  assert_contains "$host/app.env" "PREVIEW_CAPTURE_SERVICE_TOKEN=$token"
  assert_not_contains "$host/output" "Generated PREVIEW_CAPTURE_SERVICE_TOKEN"

  # Without a token, or with an empty one, the deploy makes one and never prints it.
  local case generated
  for case in missing empty; do
    host="$scratch/renderer-token-$case"
    local env="PREVIEW_CAPTURE_ENABLED=true
CHAT_UI_ORIGIN=https://chat.example.test"
    [[ "$case" == empty ]] && env="$env
PREVIEW_CAPTURE_SERVICE_TOKEN="
    HOST_APP_ENV="$env" run_remote_deploy "$capture" "$host" \
      || { cat "$host/output" >&2; fail "remote deploy with a $case renderer token failed"; }
    generated="$(sed -n 's/^PREVIEW_CAPTURE_SERVICE_TOKEN=//p' "$host/app.env" | tail -n 1)"
    [[ "$generated" =~ ^[0-9a-f]{64}$ ]] || fail "the deploy generated no 64-character token ($case)"
    [[ "$(grep -c -E "^PREVIEW_CAPTURE_SERVICE_TOKEN=.+" "$host/app.env")" == 1 ]] \
      || fail "the deploy wrote more than one renderer token ($case)"
    assert_contains "$host/output" "Generated PREVIEW_CAPTURE_SERVICE_TOKEN in $host/app.env."
    assert_contains "$host/output" "All services run the images of $release."
    assert_not_contains "$host/output" "$generated"
    assert_not_contains "$host/log" "$generated"
    (( $(line_of "$host/app.env" "PREVIEW_CAPTURE_SERVICE_TOKEN=$generated") \
      > $(line_of "$host/app.env" "CHAT_UI_ORIGIN=") )) || fail "the token was not appended ($case)"
  done
  # Each deploy without a token draws a new one.
  [[ "$(sed -n 's/^PREVIEW_CAPTURE_SERVICE_TOKEN=\(.\{1,\}\)$/\1/p' "$scratch/renderer-token-missing/app.env")" \
    != "$generated" ]] || fail "two hosts got the same renderer token"

  # An origin of its own in the env file is left to Compose.
  host="$scratch/renderer-own-origin"
  HOST_APP_ENV="$on
PREVIEW_CAPTURE_INTERFACE_ORIGIN=https://pages.example.test" run_remote_deploy "$capture" "$host" \
    || { cat "$host/output" >&2; fail "remote deploy with the renderer's own origin failed"; }
  grep -q 'preview-capture env: .* interface=$' "$host/log" \
    || fail "the deploy replaced the renderer's own interface origin"

  # A renderer on another image fails the deploy.
  host="$scratch/renderer-stale"
  if HOST_APP_ENV="$on" run_remote_deploy "$capture" "$host" HOST_STALE_SERVICE=preview-capture; then
    fail "remote deploy passed although preview-capture runs another image"
  fi
  assert_contains "$host/output" "Service preview-capture is not running the release image"

  # Turned on without what it needs, the deploy stops before it pulls anything.
  host="$scratch/renderer-short-token"
  if HOST_APP_ENV="PREVIEW_CAPTURE_ENABLED=true
PREVIEW_CAPTURE_SERVICE_TOKEN=short" run_remote_deploy "$capture" "$host"; then
    fail "remote deploy accepted a short renderer token"
  fi
  assert_contains "$host/output" "PREVIEW_CAPTURE_SERVICE_TOKEN in $host/app.env has 5 characters"
  [[ ! -e "$host/log" ]] || fail "the deploy ran Docker before it refused a short renderer token"
  host="$scratch/renderer-not-built"
  local plain="$scratch/renderer-plain"
  mkdir -p "$plain"
  init_fixture_deployment "$plain/workspace"
  (cd "$plain/workspace/deployment.fixture" && PATH="$fakes:$PATH" CAPTURE_DIR="$plain" \
    "$catalyst_deploy" deploy --host host.example.test --manifest "$capture/plain.json") > /dev/null
  if HOST_APP_ENV="$on" run_remote_deploy "$plain" "$host"; then
    fail "remote deploy turned the renderer on for a release without its image"
  fi
  assert_contains "$host/output" "release $release has no preview-capture image"
  [[ ! -e "$host/log" ]] || fail "the deploy ran Docker before it refused a release without the renderer"

  # Turned off again, the renderer of the earlier deploy is removed.
  host="$scratch/renderer-turned-off"
  run_remote_deploy "$capture" "$host" HOST_PREVIOUS_PREVIEW_CAPTURE=1 \
    || { cat "$host/output" >&2; fail "remote deploy that turns the renderer off failed"; }
  assert_contains "$host/log" "docker ps --all --quiet --filter label=com.docker.compose.project=fixture --filter label=com.docker.compose.service=preview-capture"
  assert_contains "$host/log" "docker rm --force preview-capture-old"
  (( $(line_of "$host/log" "docker rm --force") < $(line_of "$host/log" "up -d api") )) \
    || fail "the renderer was removed after the services started"
}

# Inspect every project service, including a healthy-looking worker that restarted and an
# auxiliary container not named in require_release_image. Existing historical counts are OK.
# The image of boxes with a browser (AW-6): optional in a release; one that has it reaches the
# host's env file as the worker's image and is pulled beside the runner.
test_agent_workspace_deploy() {
  local capture="$scratch/agent-workspace-capture" release="staging-2026.10.06-1"
  local deployment="$capture/workspace/deployment.fixture" host="$scratch/agent-workspace-host"
  mkdir -p "$capture"
  init_fixture_deployment "$capture/workspace"
  write_fixture_manifest "$capture/plain.json" "$release" "$(git -C "$deployment" rev-parse HEAD)"
  jq --arg image "$fixture_repository-agent-workspace@$digest_b" '.images["agent-workspace"] = $image' \
    "$capture/plain.json" > "$capture/manifest.json"
  (cd "$deployment" && PATH="$fakes:$PATH" CAPTURE_DIR="$capture" \
    "$catalyst_deploy" deploy --host host.example.test --manifest "$capture/manifest.json") > /dev/null
  assert_contains "$capture/ssh-2.command" "AGENT_WORKSPACE_IMAGE_DIGEST=$digest_b EXECUTION_WORKSPACES=1"
  run_remote_deploy "$capture" "$host" || { cat "$host/output" >&2; fail "remote deploy failed"; }
  local image="$fixture_repository-agent-workspace:$release@$digest_b"
  assert_contains "$host/app.env" "AGENT_WORKSPACE_IMAGE=$image"
  assert_contains "$host/log" "docker pull $image"
  assert_contains "$host/output" "All services run the images of $release."
}

test_remote_service_health() {
  local capture="$scratch/deploy-capture" host service state
  for state in restarting exited unhealthy starting restarted; do
    host="$scratch/health-$state"
    if run_remote_deploy "$capture" "$host" HOST_FAIL_SERVICE=workspace-command-worker "HOST_FAIL_STATE=$state"; then
      fail "deploy accepted worker state $state"
    fi
    assert_contains "$host/output" "Service workspace-command-worker"
    assert_contains "$host/output" "worker failed: missing configuration"
    assert_contains "$host/log" "logs --tail=30 workspace-command-worker-new"
    assert_not_contains "$host/output" "fixture-storage-secret"
    assert_not_contains "$host/output" "fixture token"
    assert_not_contains "$host/output" "fixture-password"
    assert_not_contains "$host/output" "fixture-api-key"
    assert_not_contains "$host/output" "fixture credential"
    assert_not_contains "$host/output" "fixture-bearer"
    assert_not_contains "$host/output" "fixture-db-password"
    assert_not_contains "$host/output" "eyJhbGci"
  done
  for service in auxiliary caddy postgres schema-setup; do
    host="$scratch/health-$service"
    if run_remote_deploy "$capture" "$host" "HOST_FAIL_SERVICE=$service" HOST_FAIL_STATE=exited; then
      fail "deploy accepted exited $service"
    fi
    assert_contains "$host/output" "Service $service"
  done
  # Exit 0 only exempts the explicitly completed dependency, not a name/restart=no.
  host="$scratch/health-exit-zero"
  if run_remote_deploy "$capture" "$host" HOST_FAIL_SERVICE=auxiliary HOST_FAIL_STATE=exited HOST_EXIT_CODE=0; then
    fail "deploy accepted an ordinary service that exited zero"
  fi
  # Second sample and final post-upload sample both enforce the original restart baseline.
  for sample in 1 2; do
    host="$scratch/health-late-$sample"
    if run_remote_deploy "$capture" "$host" HOST_FAIL_SERVICE=workspace-command-worker HOST_FAIL_STATE=restarted "HOST_FAIL_AFTER_SAMPLE=$sample"; then
      fail "deploy missed restart at sample $sample"
    fi
    assert_contains "$host/output" "restart count grew from 0 to 1"
    assert_contains "$host/log" "sleep 60"
    assert_contains "$host/log" "sleep 30"
  done
  host="$scratch/health-historical"
  run_remote_deploy "$capture" "$host" HOST_BASELINE_RESTARTS=4 \
    || { cat "$host/output" >&2; fail "historical restarts failed deploy"; }
  host="$scratch/health-baseline-growth"
  if run_remote_deploy "$capture" "$host" HOST_BASELINE_RESTARTS=4 HOST_FAIL_SERVICE=postgres HOST_FAIL_STATE=restarted; then
    fail "deploy missed restart of unchanged postgres"
  fi
  assert_contains "$host/output" "restart count grew from 4 to 5"
}

test_remote_upload_readiness() {
  local capture="$scratch/deploy-capture" host="$scratch/upload-readiness"
  HOST_APP_UPLOAD_TIMEOUT=720 run_remote_deploy "$capture" "$host" HOST_READY_FAILURES=2 HOST_EXPECT_UPLOAD_TIMEOUT=720 \
    || { cat "$host/output" >&2; fail "upload readiness retry failed"; }
  assert_contains "$host/output" "doc-worker not ready after"
  assert_contains "$host/output" "doc-worker is ready; processing timeout is 720 s"
  [[ "$(cat "$host/state/ready-attempt")" == 3 ]] || fail "readiness was not polled before upload"
  (( $(line_of "$host/log" "sleep 5") < $(line_of "$host/log" "api sh -c") )) \
    || fail "upload started before readiness"
  host="$scratch/upload-readiness-timeout"
  # The fake probe sleeps for real here so Bash's SECONDS deadline advances.
  if run_remote_deploy "$capture" "$host" HOST_READY_FAILURES=100000 UPLOAD_CHECK_TIMEOUT_SECONDS=1; then
    fail "deploy accepted a document worker that never became ready"
  fi
  assert_contains "$host/output" "readiness timed out after 1 s"
  assert_not_contains "$host/log" "api sh -c"
}

test_remote_upload_progress() {
  local capture="$scratch/deploy-capture" host="$scratch/upload-stream" deploy_pid observed=0
  run_remote_deploy "$capture" "$host" HOST_UPLOAD_CHECK=pause &
  deploy_pid=$!
  for _ in $(seq 100); do
    if [[ -f "$host/output" ]] && grep -Fq 'processing: state=preprocessing' "$host/output"; then
      observed=1
      break
    fi
    command sleep 0.1
  done
  # Always unblock and reap the deploy, including when progress was buffered.
  mkdir -p "$host/state"
  touch "$host/state/finish-upload"
  wait "$deploy_pid" || { cat "$host/output" >&2; fail "streamed upload check failed"; }
  [[ "$observed" == 1 ]] || fail "upload progress was buffered until the check finished"
}

# Runs host/check-upload.mjs against the fake API in mode $2, as the deploy does: the script
# as the argument of "-e", the credential ($3, default the fixture's) on stdin. Output and API
# log land in $1.
run_upload_check() {
  local dir="$1" mode="$2" credential="${3-fixture-credential}" api status=0
  mkdir -p "$dir"
  : > "$dir/api.log"
  rm -f "$dir/port"
  node "$kit_dir/tests/support/upload-api.mjs" "$mode" "$dir/api.log" "$dir/port" &
  api=$!
  for _ in $(seq 50); do [[ -s "$dir/port" ]] && break; command sleep 0.1; done
  local wait_option=(--release=staging-2026.10.06-1) node_options=(--input-type=module)
  if [[ "${4:-}" != default ]]; then wait_option+=("--wait=${4:-1}"); fi
  if [[ "$mode" == slow ]]; then node_options+=(--import "$kit_dir/tests/support/upload-clock.mjs"); fi
  printf '%s' "$credential" | node "${node_options[@]}" -e "$(cat "$kit_dir/host/check-upload.mjs")" -- \
    "${wait_option[@]}" "--api=http://127.0.0.1:$(cat "$dir/port")" \
    > "$dir/output" 2>&1 || status=$?
  kill "$api" 2> /dev/null || true
  wait "$api" 2> /dev/null || true
  return "$status"
}

test_remote_deploy_without_jq() {
  local host="$scratch/host-no-jq" capture="$scratch/deploy-capture"
  HOST_MINIMAL_PATH=1 run_remote_deploy "$capture" "$host" HOST_KNOWLEDGE_WORKER=1 \
    || { cat "$host/output" >&2; fail "remote deploy requires a non-base host tool"; }
  assert_contains "$host/output" "All services run the images of staging-2026.10.06-1."
  assert_contains "$host/log" "up -d api doc-worker artifact-preview-worker ui caddy knowledge-worker doc-worker-knowledge workspace-command-worker"
  assert_contains "$host/log" "docker inspect -f {{.Config.Image}} {{.State.Running}} knowledge-worker-new"
  assert_contains "$host/log" "docker inspect -f {{.Config.Image}} {{.State.Running}} doc-worker-knowledge-new"
  assert_contains "$host/log" "exec -T knowledge-worker node fixture/dist/knowledge-worker.js --check-ready"
}

# Exercise the real remote script repeatedly with a streaming Compose producer. A quiet
# grep used to close the pipe before Docker finished, skipping replacement and readiness.
test_remote_deploy_streaming_services() {
  local capture="$scratch/deploy-capture" host attempt
  for attempt in {1..10}; do
    host="$scratch/host-streaming-$attempt"
    run_remote_deploy "$capture" "$host" HOST_KNOWLEDGE_WORKER=1 \
      || { cat "$host/output" >&2; fail "streaming service detection failed on attempt $attempt"; }
    assert_contains "$host/log" "up -d api doc-worker artifact-preview-worker ui caddy knowledge-worker doc-worker-knowledge workspace-command-worker"
    assert_contains "$host/log" "exec -T knowledge-worker node fixture/dist/knowledge-worker.js --check-ready"
    [[ "$(grep -c 'config --services$' "$host/log")" == "1" ]] \
      || fail "service detection must read Compose once"
  done
}

test_upload_check() {
  local dir="$scratch/upload-check" removed
  removed="DELETE /api/v1/conversations/conv_fixture Bearer fixture-token"

  # A file that gets processed: signed in with the server credential as the check's own user,
  # with the two conversation scopes, and everything it made is deleted.
  run_upload_check "$dir/ready" ready || { cat "$dir/ready/output" >&2; fail "upload check failed"; }
  assert_contains "$dir/ready/output" "upload-check: a file uploaded as catalyst-deploy-check was processed"
  assert_contains "$dir/ready/output" "processing: state=preprocessing"
  assert_contains "$dir/ready/api.log" "POST /api/v1/instance/session-tokens server-credential"
  assert_contains "$dir/ready/api.log" "token for catalyst-deploy-check with conversation:read,conversation:write"
  assert_contains "$dir/ready/api.log" "title Deploy check staging-2026.10.06-1 (synthetic, safe to delete)"
  assert_contains "$dir/ready/api.log" "file deploy-check-synthetic.txt true"
  assert_contains "$dir/ready/api.log" "DELETE /api/v1/conversations/conv_fixture/draft-attachments/att_fixture"
  assert_contains "$dir/ready/api.log" "$removed"
  assert_not_contains "$dir/ready/output" "fixture-credential"

  # First processing after a deploy took seven minutes. The default must accommodate it;
  # the old 60 s budget still times out under exactly the same accelerated fake clock.
  run_upload_check "$dir/slow-default" slow fixture-credential default \
    || { cat "$dir/slow-default/output" >&2; fail "default timeout rejected seven-minute processing"; }
  assert_contains "$dir/slow-default/output" "waiting up to 600 s"
  assert_contains "$dir/slow-default/output" "processing: state=preprocessing"
  if run_upload_check "$dir/slow-short" slow fixture-credential 60; then
    fail "the short processing timeout was ignored"
  fi
  assert_contains "$dir/slow-short/output" "not processed within 60 s"
  assert_contains "$dir/slow-short/api.log" "$removed"

  # A file nobody processes fails after the wait, names its state and the attachment for the
  # job lookup, and is removed all the same. So is one whose processing failed.
  if run_upload_check "$dir/stuck" stuck; then fail "upload check passed for a file that stays queued"; fi
  assert_contains "$dir/stuck/output" \
    'upload-check: FAILED: the file was not processed within 1 s: its state is still "queued"'
  assert_contains "$dir/stuck/output" "upload-check: attachment=att_fixture"
  assert_contains "$dir/stuck/api.log" "$removed"
  if run_upload_check "$dir/failed" failed; then fail "upload check passed for a failed file"; fi
  assert_contains "$dir/failed/output" 'its state is "failed" (the converter gave up)'
  assert_contains "$dir/failed/api.log" "$removed"

  # What it cannot do is said in one line: sign in, and remove its conversation.
  if run_upload_check "$dir/no-tokens" no-session-tokens; then fail "upload check passed without a sign-in"; fi
  assert_contains "$dir/no-tokens/output" "this instance issues no session tokens (auth.sessionToken"
  if run_upload_check "$dir/no-credential" ready ""; then
    fail "upload check passed without the server credential"
  fi
  assert_contains "$dir/no-credential/output" "CHAT_SERVER_CREDENTIAL is not set in this container"
  [[ ! -s "$dir/no-credential/api.log" ]] || fail "upload check called the API without a credential"
  if run_upload_check "$dir/kept" keeps-conversation; then
    fail "upload check passed although its conversation stayed"
  fi
  assert_contains "$dir/kept/output" \
    'conversation conv_fixture "Deploy check staging-2026.10.06-1 (synthetic, safe to delete)" was not removed'
}

# Backup and restore run on the host; docker is replaced and logs its arguments.
test_host_backup_scripts() {
  local capture="$scratch/deploy-capture" host="$scratch/backup-host"
  local scripts="$capture/host/opt/vivd-catalyst/fixture" log="$scratch/backup-host/log"
  mkdir -p "$host/bin" "$host/app" "$host/uploads"
  cat > "$host/bin/docker" <<'SH'
#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> "$HOST_LOG"
case "$*" in
  *"datconnlimit = -2"*) echo "catalyst_ds_dropped" ;;
  *" psql "*"pg_database"*) printf 'agent_chat\ncatalyst_ds_0123\n' ;;
  *"pg_dumpall"*) echo "CREATE ROLE catalyst_ds_0123_app;" ;;
  *"pg_dump"*) echo "-- dump of ${*: -1}" ;;
  *"s3 cp /backup/"*)
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -v) mount="${2%%:*}"; shift ;;
        cp) source="${2#/backup/}"; shift ;;
      esac
      shift
    done
    cp "$mount/$source" "$HOST_UPLOADS/" ;;
  *"s3 ls s3://backups/postgres/")
    echo "2026-10-06 02:15:14 1234 fixture-agent_chat-20261006T021514Z.sql.gz"
    echo "2026-10-14 02:15:14 4321 fixture-agent_chat-20261014T021514Z.tar" ;;
  *"s3 ls s3://backups/pre-deploy/") echo "2026-10-05 10:00:00 99 fixture-agent_chat-20261005T100000Z-pre-deploy-v1.sql.gz" ;;
esac
SH
  chmod +x "$host/bin/docker"
  cat > "$host/app.env" <<'ENV'
POSTGRES_USER=catalyst
POSTGRES_DB=agent_chat
BACKUP_OBJECT_STORE_ENDPOINT=https://objects.example.test
BACKUP_OBJECT_STORE_BUCKET=backups
BACKUP_OBJECT_STORE_REGION=eu
BACKUP_AWS_ACCESS_KEY_ID=key
BACKUP_AWS_SECRET_ACCESS_KEY="secret value"
ENV
  local run=(env "PATH=$host/bin:$PATH" "HOST_LOG=$log" "HOST_UPLOADS=$host/uploads"
    "APP_DIR=$host/app" "ENV_FILE=$host/app.env")

  # Every database the server lists is dumped, the roles with it, into one archive.
  "${run[@]}" "$scripts/backup-postgres.sh" > "$host/output" 2> "$host/errors"
  # A database left invalid by an interrupted DROP DATABASE is named, not dumped.
  assert_contains "$host/errors" "invalid after an interrupted DROP DATABASE (drop them): catalyst_ds_dropped"
  # The test copy of a Data Store is rebuilt from its draft and never backed up (ADR-0031).
  assert_contains "$log" "and datname !~ '^catalyst_ds_[0-9a-f]+_test\$'"
  local compose="docker compose --env-file $host/app.env -f $host/app/docker-compose.prod.yml exec -T postgres"
  assert_contains "$log" "$compose pg_dumpall -U catalyst --globals-only"
  assert_contains "$log" "$compose pg_dump -U catalyst -Fc -d agent_chat"
  assert_contains "$log" "$compose pg_dump -U catalyst -Fc -d catalyst_ds_0123"
  grep -Eq '^Backup uploaded: postgres/fixture-agent_chat-[0-9]{8}T[0-9]{6}Z\.tar \(.*globals and 2 databases: agent_chat catalyst_ds_0123\)$' "$host/output" \
    || fail "nightly backup is not named <instance>-<database>-<timestamp>.tar under postgres/"
  grep -Eq ' amazon/aws-cli:[0-9]+\.[0-9]+\.[0-9]+ --endpoint-url https://objects.example.test --region eu s3 cp /backup/fixture-.* s3://backups/postgres/fixture-' "$log" \
    || fail "backup did not upload with the pinned aws-cli image"
  assert_contains "$log" "-e AWS_SECRET_ACCESS_KEY=secret value"
  local archive
  archive="$(find "$host/uploads" -name 'fixture-agent_chat-*.tar' | head -n 1)"
  [[ -n "$archive" ]] || fail "backup uploaded no archive"
  [[ "$(tar -tf "$archive" | sed 's#^\./##' | grep -v '^$' | sort | paste -sd ' ' -)" \
    == "agent_chat.dump catalyst_ds_0123.dump globals.sql" ]] \
    || fail "the archive does not hold globals.sql and one dump per database"
  mkdir "$host/unpacked" && tar -xf "$archive" -C "$host/unpacked"
  assert_contains "$host/unpacked/catalyst_ds_0123.dump" "-- dump of catalyst_ds_0123"
  assert_contains "$host/unpacked/globals.sql" "CREATE ROLE catalyst_ds_0123_app;"

  "${run[@]}" BACKUP_PREFIX=pre-deploy "$scripts/backup-postgres.sh" pre-deploy-v1 > "$host/output"
  grep -Eq '^Backup uploaded: pre-deploy/fixture-agent_chat-[0-9TZ]+-pre-deploy-v1\.tar ' "$host/output" \
    || fail "pre-deploy backup is not stored under pre-deploy/ with its label"
  expect_failure "${run[@]}" "$scripts/backup-postgres.sh" "bad label"
  assert_contains "$scratch/failure-output" "Invalid backup label"
  expect_failure "${run[@]}" POSTGRES_DB=elsewhere "$scripts/backup-postgres.sh"
  assert_contains "$scratch/failure-output" "The server has no database elsewhere."

  # Backups of both layouts are listed: archives, and single dumps written before them.
  "${run[@]}" "$scripts/restore-postgres.sh" list > "$host/output"
  assert_contains "$host/output" "2026-10-05T10:00:00Z 99 pre-deploy/fixture-agent_chat-20261005T100000Z-pre-deploy-v1.sql.gz"
  assert_contains "$host/output" "2026-10-06T02:15:14Z 1234 postgres/fixture-agent_chat-20261006T021514Z.sql.gz"
  assert_contains "$host/output" "2026-10-14T02:15:14Z 4321 postgres/fixture-agent_chat-20261014T021514Z.tar"
  assert_contains "$log" "-e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY amazon/aws-cli:"
  expect_failure "${run[@]}" "$scripts/restore-postgres.sh" verify "other/x.sql.gz"
  assert_contains "$scratch/failure-output" "Invalid dump key"
  expect_failure "${run[@]}" "$scripts/restore-postgres.sh" verify "postgres/x.zip"
  assert_contains "$scratch/failure-output" "Invalid dump key"
  expect_failure "${run[@]}" "$scripts/restore-postgres.sh" recover postgres/x.sql.gz \
    --replace-database not_the_live_database
  assert_contains "$scratch/failure-output" "must name the live database of this host"

  if grep -Eq 'amazon/aws-cli(:latest)?[}"[:space:]]' \
    "$kit_dir/host/backup-postgres.sh" "$kit_dir/host/restore-postgres.sh"; then
    fail "backup and restore scripts must pin the amazon/aws-cli version"
  fi
}

# A setting that is missing or misspelt must stop the continuous backup: it once ran, and restored,
# without a single file, or without the second storage, and called that in order.
test_continuous_backup_settings() {
  local host="$scratch/continuous-host" setting mode
  local script="$scratch/deploy-capture/host/opt/vivd-catalyst/fixture/continuous-backup.sh"
  mkdir -p "$host/bin" "$host/app"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "docker $*" >> "$HOST_LOG"' > "$host/bin/docker"
  chmod +x "$host/bin/docker"
  cat > "$host/complete.env" <<'ENV'
POSTGRES_USER=catalyst
POSTGRES_DB=agent_chat
DOCUMENT_OBJECT_STORE_ENDPOINT=https://objects.example.test
DOCUMENT_OBJECT_STORE_REGION=eu
AWS_ACCESS_KEY_ID=key
AWS_SECRET_ACCESS_KEY=secret
CONTINUOUS_BACKUP_KEY=0123456789012345678901234567890123456789012345678901234567890123
CONTINUOUS_BACKUP_ENDPOINT=https://backup.example.test
CONTINUOUS_BACKUP_BUCKET=backup
CONTINUOUS_BACKUP_REGION=eu
CONTINUOUS_BACKUP_ACCESS_KEY_ID=key
CONTINUOUS_BACKUP_SECRET_ACCESS_KEY=secret
CONTINUOUS_BACKUP_COPY_ENDPOINT=https://copy.example.test
CONTINUOUS_BACKUP_COPY_BUCKET=copy
CONTINUOUS_BACKUP_COPY_REGION=eu
CONTINUOUS_BACKUP_COPY_ACCESS_KEY_ID=key
CONTINUOUS_BACKUP_COPY_SECRET_ACCESS_KEY=secret
CONTINUOUS_BACKUP_FILES="documents=s3:files workspaces=/srv/objects"
ENV
  local run=(env "PATH=$host/bin:$PATH" "HOST_LOG=$host/log" "APP_DIR=$host/app" "ENV_FILE=$host/app.env")
  for setting in $(cut -d= -f1 "$host/complete.env"); do
    grep -v "^$setting=" "$host/complete.env" > "$host/app.env"
    for mode in status restore; do
      : > "$host/log"
      expect_failure "${run[@]}" bash "$script" "$mode"
      assert_contains "$scratch/failure-output" "$setting is not set"
      [[ ! -s "$host/log" ]] || fail "$mode went on without $setting"
    done
  done
  # Two places under one label would delete each other's files.
  sed 's/ workspaces=/ documents=/' "$host/complete.env" > "$host/app.env"
  expect_failure "${run[@]}" bash "$script" status
  assert_contains "$scratch/failure-output" "is there twice"
  sed 's/^CONTINUOUS_BACKUP_FILES=.*/CONTINUOUS_BACKUP_FILES=" "/' "$host/complete.env" > "$host/app.env"
  expect_failure "${run[@]}" bash "$script" status
  assert_contains "$scratch/failure-output" "names no place"
  # Every setting of the second storage misspelt in the same way.
  sed 's/_COPY_/_COPPY_/' "$host/complete.env" > "$host/app.env"
  expect_failure "${run[@]}" bash "$script" status
  assert_contains "$scratch/failure-output" "there is no setting CONTINUOUS_BACKUP_COPPY_ENDPOINT"
  [[ ! -s "$host/log" ]] || fail "status went on with settings that cannot be right"
  # No second storage at all is fine.
  grep -v _COPY_ "$host/complete.env" > "$host/app.env"
  expect_failure "${run[@]}" bash "$script" status
  [[ -s "$host/log" ]] || fail "status wants a second storage: $(cat "$scratch/failure-output")"
}

# The time of the last copy is written every two minutes. In one object that made 720 versions a day
# in a versioned bucket, and some providers stop at 1000 for an object.
test_continuous_backup_copy_time() {
  local host="$scratch/copy-time-host" now most
  local store="$host/store" script="$host/continuous-backup.sh"
  mkdir -p "$host/bin" "$host/app" "$host/state" "$store"
  sed "s#/srv/objects#$host/app#" "$scratch/continuous-host/complete.env" > "$host/app.env"
  sed "s#^state_dir=.*#state_dir=$host/state#" \
    "$scratch/deploy-capture/host/opt/vivd-catalyst/fixture/continuous-backup.sh" > "$script"
  printf '%s\n' '#!/usr/bin/env bash' 'echo 0' > "$host/bin/id"
  printf '%s\n' '#!/usr/bin/env bash' > "$host/bin/flock"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "$NOW"' > "$host/bin/date"
  # Runs what the script gives to rclone's container; Postgres does not answer.
  cat > "$host/bin/docker" <<'SH'
#!/usr/bin/env bash
[[ "$1" == run ]] || exit 1
while (($#)); do
  case "$1" in
    files=*) export "$1" ;;
    -euc) exec sh "$@" ;;
    cat) exec rclone "$@" ;;
  esac
  shift
done
SH
  cat > "$host/bin/rclone" <<'SH'
#!/usr/bin/env bash
case "$1" in
  rcat)
    mkdir -p "$STORE/$(dirname "$2")"
    cat > "$STORE/$2"
    echo "$2" >> "$STORE.writes"
    ;;
  cat) find "$STORE/$2" -type f -exec cat {} + ;;
  delete)
    [[ -z "${REFUSE_DELETE:-}" ]] || exit 1
    find "$STORE/$2" -type f ! -path "$STORE/$2$4" -delete
    ;;
esac
SH
  chmod +x "$host/bin"/*
  local run=(env "PATH=$host/bin:$PATH" "STORE=$store" "APP_DIR=$host/app" "ENV_FILE=$host/app.env")
  for now in 20261229T100000Z 20261229T100200Z 20261229T110000Z 20261229T120000Z 20261229T130000Z; do
    touch "$host/state/last-good-run"
    "${run[@]}" "NOW=$now" bash "$script" run > "$host/output" 2>&1 \
      || { cat "$host/output" >&2; fail "the copy at $now failed"; }
  done
  [[ "$(wc -l < "$store.writes" | tr -d ' ')" == 20 ]] || fail "not every copy left its time in both storages"
  most="$(sort "$store.writes" | uniq -c | sort -rn | awk 'NR == 1 { print $1 }')"
  [[ "$most" == 2 ]] || fail "an object of the backup is written again hour after hour: $most times in four hours"
  [[ "$(find "$store" -type f | wc -l | tr -d ' ')" == 4 ]] || fail "the times of earlier hours stay"
  # The files are copied even when the time of an earlier copy cannot be deleted, and it does not
  # hide the last one.
  "${run[@]}" NOW=20261229T140000Z REFUSE_DELETE=1 bash "$script" run > "$host/output" 2>&1 || true
  grep -q "earlier copy was not deleted" "$host/output" || fail "a time that stays is not reported"
  ! grep -q "did not reach storage" "$host/output" || fail "a time that stays is reported as a missing copy"
  expect_failure "${run[@]}" NOW=unused bash "$script" status
  [[ "$(grep -c 'last copied 2026-12-29 14:00:00 UTC' "$scratch/failure-output")" == 4 ]] \
    || { cat "$scratch/failure-output" >&2; fail "status does not say when the files were last copied"; }
}

# What "catalyst-deploy check" requires from the files a deployment repo owns.
test_deployment_policy() {
  local root="$scratch/policy-fixture" deployment="$scratch/policy-fixture/deployment.fixture"
  local fake_bin="$scratch/policy-fixture/fake-bin" pinned unpinned
  init_fixture_deployment "$root"
  mkdir -p "$fake_bin"
  cat > "$fake_bin/docker" <<'SH'
#!/usr/bin/env bash
[[ "$1 $2" == "buildx bake" ]] || exit 2
jq -n --arg targets "$BAKE_TARGETS" '{
  target: ($targets | split(" ") | map({
    key: .,
    value: { tags: ["ghcr.io/example/vivd-catalyst-fixture-\(.):local"] }
  }) | from_entries)
}'
SH
  chmod +x "$fake_bin/docker"
  local all_targets="api ui doc-worker workspace-command-worker artifact-preview-worker runner"
  local policy=(env "PATH=$fake_bin:$PATH" "DEPLOYMENT_ROOT=$deployment"
    bash "$kit_dir/lib/check-deployment-policy.sh")
  pinned='    image: ${IMAGE_REPOSITORY}-api:${IMAGE_TAG}@${API_IMAGE_DIGEST:?API_IMAGE_DIGEST is required}'
  unpinned='    image: ${IMAGE_REPOSITORY}-ui:${IMAGE_TAG}'
  local gate='        run: catalyst-deploy manifest staging-deployed "$RUNNER_TEMP/release-manifest.json"'

  printf '{"name":"@example/other"}\n' > "$deployment/package.json"
  expect_failure "${policy[@]}"
  assert_contains "$scratch/failure-output" "APP_PACKAGE in deploy/deployment.env is not the name"
  printf '{"name":"@example/fixture","dependencies":{"@work-shape/catalyst-core":"0.8.0"}}\n' > "$deployment/package.json"

  printf 'services:\n  api:\n%s\n  ui:\n%s\n' "$pinned" "$unpinned" \
    > "$deployment/docker-compose.prod.yml"
  expect_failure "${policy[@]}"
  assert_contains "$scratch/failure-output" "must pin every first-party image by digest"

  printf 'services:\n  api:\n%s\n' "$pinned" > "$deployment/docker-compose.prod.yml"
  expect_failure "${policy[@]}"
  assert_contains "$scratch/failure-output" "must require a successful staging deployment"

  printf '%s\n' "$gate" >> "$deployment/.github/workflows/deploy.yml"
  expect_failure env BAKE_TARGETS="${all_targets% runner}" "${policy[@]}"
  assert_contains "$scratch/failure-output" "invalid manifest"
  expect_failure env BAKE_TARGETS="$all_targets extra" "${policy[@]}"
  assert_contains "$scratch/failure-output" "invalid manifest"

  # With matching bake targets the check moves on to the Compose wiring, which
  # this fixture does not have.
  expect_failure env BAKE_TARGETS="$all_targets" "${policy[@]}"
  assert_not_contains "$scratch/failure-output" "invalid manifest"
  assert_contains "$scratch/failure-output" "verify/artifact-preview-worker-compose.mjs"
  # A deployment that runs the PDF renderer bakes its image too.
  expect_failure env BAKE_TARGETS="$all_targets preview-capture" "${policy[@]}"
  assert_not_contains "$scratch/failure-output" "invalid manifest"
}

# Writes the local Compose file of the guard fixture: the API and the three workers, with
# the lines of $3 added to the worker $2 and the lines of $4 added at the top level.
write_guard_compose() {
  local deployment="$1" target="$2" worker_lines="$3" top_level="${4:-}" worker
  {
    printf 'x-leaked-environment: &leaked-environment\n'
    printf '  ACME_MODEL_KEY: ${ACME_MODEL_KEY:?}\n  BETTER_AUTH_SECRET: ${BETTER_AUTH_SECRET:?}\n'
    printf 'services:\n  api:\n    image: example\n'
    for worker in agent-run-worker workspace-command-worker artifact-preview-worker; do
      printf '  %s:\n    image: example\n' "$worker"
      [[ "$worker" != "$target" ]] || printf '%s\n' "$worker_lines"
    done
    printf '%s\n' "$top_level"
  } > "$deployment/docker-compose.yml"
}

# What a worker must not have is judged on the stack as Docker resolves it. Each case below
# hands one worker a secret, or a way to one, that the text of its service block does not
# show, and each of the three checks must refuse it for its worker.
test_worker_isolation_guards() {
  local deployment="$scratch/guard-fixture/deployment.fixture" worker secret
  docker compose version >/dev/null 2>&1 \
    || fail "docker compose is required: the worker guards resolve the Compose files with it"
  mkdir -p "$deployment/config/profiles"
  # The model key has a name of the deployment's own, which only its config knows, and the
  # config spells the entry as a flow mapping with a quoted key.
  printf 'infrastructure:\n  models:\n    main: { "credentialSecret": ACME_MODEL_KEY }\n' \
    > "$deployment/config/profiles/acme.yaml"

  printf 'LOG_LEVEL=debug\n' > "$deployment/worker.env"

  for worker in agent-run-worker workspace-command-worker artifact-preview-worker; do
    # The check judges the files. What the caller's environment holds changes nothing.
    local guard=(env "DEPLOYMENT_ROOT=$deployment" "DATA_ROOT=/etc/vivd-catalyst/fixture"
      "ACME_MODEL_KEY=value" "BETTER_AUTH_SECRET=value" node "$kit_dir/verify/$worker-compose.mjs")
    # refused LINES MESSAGE [TOP-LEVEL]: the worker with LINES is refused with MESSAGE.
    refused() {
      write_guard_compose "$deployment" "$worker" "$1" "${3:-}"
      expect_failure "${guard[@]}"
      assert_contains "$scratch/failure-output" "docker-compose.yml: $worker must not $2"
    }
    # The agent run worker calls the model and may hold its key; a signing secret it may not.
    secret="ACME_MODEL_KEY"
    [[ "$worker" != "agent-run-worker" ]] || secret="BETTER_AUTH_SECRET"

    # Without any of it the worker passes the guard and the check stops at the wiring. A
    # mount whose variable has a default is judged by the default.
    write_guard_compose "$deployment" "$worker" \
      '    volumes: ["${DATA_ROOT:-/var/lib/fixture}:${DATA_ROOT:-/var/lib/fixture}"]'
    expect_failure "${guard[@]}"
    assert_contains "$scratch/failure-output" "worker entrypoint"

    refused $'    environment:\n      <<: *leaked-environment' "receive $secret"
    refused "    environment: { RENAMED: \"\${$secret:-}\" }" "receive $secret"
    refused '    env_file: [worker.env]' "use env_file"
    # The env file of the host is not where the check runs. Optional, it leaves no trace in
    # the resolved stack; required, it stops Compose itself.
    refused '    env_file: [{ path: /etc/vivd-catalyst/fixture/app.env, required: false }]' "use env_file"
    write_guard_compose "$deployment" "$worker" '    env_file: [/etc/vivd-catalyst/fixture/app.env]'
    expect_failure "${guard[@]}"
    assert_contains "$scratch/failure-output" "docker-compose.yml: docker compose config failed"
    refused '    extends: { service: api }' "use extends"
    refused '    secrets: [model-key]' "use secrets" \
      $'secrets:\n  model-key:\n    environment: ACME_MODEL_KEY'
    refused '    configs: [model-key]' "use configs" \
      $'configs:\n  model-key:\n    content: ${ACME_MODEL_KEY}'
    refused '    volumes_from: [api]' "use volumes_from"
    refused '    pid: "service:api"' "set pid (service:api)"
    refused '    volumes: ["/etc/vivd-catalyst/fixture:/instance:ro"]' \
      "mount /etc/vivd-catalyst/fixture/: /etc/vivd-catalyst holds the secrets"
    refused '    volumes: ["/etc:/host-etc:ro"]' "mount /etc/: /etc/vivd-catalyst holds the secrets"
    refused '    volumes: ["instance:/instance"]' "mount /etc/vivd-catalyst/fixture/" \
      $'volumes:\n  instance:\n    driver_opts: { type: none, o: bind, device: /etc/vivd-catalyst/fixture }'
    refused '    volumes: ["${SOMEWHERE}:/somewhere"]' 'mount ${SOMEWHERE}'
    # The worker that starts the command containers is the one that has the socket.
    if [[ "$worker" != "workspace-command-worker" ]]; then
      refused '    volumes: ["/run/docker.sock:/tmp/engine.sock"]' "mount /run/docker.sock/"
      refused '    volumes: ["${RUN_DIR:-/var/run}:/host-run"]' "mount /var/run/: it reaches the Docker socket"
    fi

    # An override file is part of the local stack.
    write_guard_compose "$deployment" "$worker" ""
    printf 'services:\n  %s:\n    environment:\n      %s: from-the-override\n' "$worker" "$secret" \
      > "$deployment/docker-compose.override.yml"
    expect_failure "${guard[@]}"
    assert_contains "$scratch/failure-output" "docker-compose.yml: $worker must not receive $secret"
    rm "$deployment/docker-compose.override.yml"
  done
}

# An instance name may start with a digit. Every command that reads INSTANCE runs under such a
# name here, and so do the files a deploy renders for the host.
test_digit_leading_instance() {
  local fixture_instance="123-example"
  local capture="$scratch/digit-capture" host="$scratch/digit-host"
  capture_fixture_deploy "$capture"
  local root="$capture/workspace" deployment="$capture/workspace/deployment.123-example"
  local app_dir=/opt/vivd-catalyst/123-example commit
  commit="$(git -C "$deployment" rev-parse HEAD)"

  # deploy: host paths, unit names and the dump name carry the instance as it is.
  assert_contains "$capture/ssh-2.command" \
    "REMOTE_APP_DIR=$app_dir REMOTE_ENV_FILE=/etc/vivd-catalyst/123-example/app.env"
  assert_contains "$capture/rsync.log" " $app_dir/deploy/systemd/vivd-catalyst-123-example-backup.timer "
  assert_contains "$capture/host$app_dir/deploy/systemd/vivd-catalyst-123-example-backup.service" \
    "ExecStart=$app_dir/backup-postgres.sh"
  run_remote_deploy "$capture" "$host" || { cat "$host/output" >&2; fail "remote deploy failed"; }
  assert_contains "$host/output" "All services run the images of staging-2026.10.06-1."

  # The rendered backup script names its backups after the instance.
  mkdir -p "$host/backup-bin"
  printf '#!/usr/bin/env bash\n[[ "$*" == *"datconnlimit = -2"* || "$*" != *pg_database* ]] || echo agent_chat\n' > "$host/backup-bin/docker"
  chmod +x "$host/backup-bin/docker"
  printf 'POSTGRES_USER=catalyst\nPOSTGRES_DB=agent_chat\nBACKUP_OBJECT_STORE_ENDPOINT=https://objects.example.test\nBACKUP_OBJECT_STORE_BUCKET=backups\nBACKUP_OBJECT_STORE_REGION=eu\nBACKUP_AWS_ACCESS_KEY_ID=key\nBACKUP_AWS_SECRET_ACCESS_KEY=secret\n' \
    > "$host/backup.env"
  local run=(env "PATH=$host/backup-bin:$PATH" "APP_DIR=$host/app" "ENV_FILE=$host/backup.env")
  "${run[@]}" "$capture/host$app_dir/backup-postgres.sh" > "$host/backup-output"
  grep -Eq '^Backup uploaded: postgres/123-example-agent_chat-[0-9]{8}T[0-9]{6}Z\.tar \(' \
    "$host/backup-output" || fail "the backup of a digit-leading instance is not named after it"
  # restore accepts that key and goes on to its next refusal.
  expect_failure "${run[@]}" "$capture/host$app_dir/restore-postgres.sh" recover \
    postgres/123-example-agent_chat-20261006T021514Z.tar --replace-database not_the_live_database
  assert_contains "$scratch/failure-output" "must name the live database of this host"

  # manifest and publish, on the clean checkout.
  local manifest="$capture/written.json" fixtures="$capture/gh"
  (cd "$deployment" && "$catalyst_deploy" manifest write --release staging-2026.10.06-1 \
    --images "$(jq -c '.images' "$capture/manifest.json")") > "$manifest"
  "$catalyst_deploy" manifest check "$manifest" --commit "$commit"
  mkdir -p "$fixtures"
  env "PATH=$fakes:$PATH" "GH_FIXTURES=$fixtures" "GH_LOG=$fixtures/gh.log" \
    "DEPLOYMENT_ROOT=$deployment" "$catalyst_deploy" publish staging --skip-local-checks \
    --tag staging-2026.10.06-1 > "$scratch/digit-publish"
  assert_contains "$scratch/digit-publish" "Published staging tag: staging-2026.10.06-1"

  expect_failure env "DEPLOYMENT_ROOT=$deployment" "$catalyst_deploy" check
  assert_contains "$scratch/failure-output" "must require a successful staging deployment"
}

# pnpm pack keeps the executable bit of the bin only. The commands must not depend
# on any other file being executable.
test_packed_layout() {
  local packed="$scratch/packed" capture="$scratch/packed-capture"
  mkdir -p "$packed"
  cp -R "$kit_dir/package.json" "$kit_dir/bin" "$kit_dir/lib" "$kit_dir/host" "$kit_dir/verify" \
    "$kit_dir/dev" "$kit_dir/docker" "$packed/"
  find "$packed/lib" "$packed/host" "$packed/verify" "$packed/dev" "$packed/docker" -type f \
    -exec chmod 0644 {} +
  mkdir -p "$scratch/packed-bin"
  ln -s "$packed/bin/catalyst-deploy" "$scratch/packed-bin/catalyst-deploy"

  catalyst_deploy="$scratch/packed-bin/catalyst-deploy" capture_fixture_deploy "$capture"
  cmp -s "$capture/ssh-2.command" "$scratch/deploy-capture/ssh-2.command" \
    || fail "the packed kit sends another remote command"
  local deployment="$capture/workspace/deployment.fixture"
  expect_failure env "DEPLOYMENT_ROOT=$deployment" "$scratch/packed-bin/catalyst-deploy" publish
  expect_failure env "DEPLOYMENT_ROOT=$deployment" "$scratch/packed-bin/catalyst-deploy" check
  assert_contains "$scratch/failure-output" "must require a successful staging deployment"
}

test_shell_files() {
  local file
  local files=("$kit_dir/bin/catalyst-deploy" "$kit_dir"/lib/*.sh "$kit_dir"/host/*.sh
    "$kit_dir"/tests/*.sh "$kit_dir"/tests/continuous-backup/*.sh "$kit_dir"/tests/fakes/*)
  for file in "${files[@]}"; do
    bash -n "$file"
  done
  if ! command -v shellcheck >/dev/null 2>&1; then
    echo "deployment-kit test: shellcheck is not installed, skipping the lint" >&2
    return
  fi
  # deploy-remote.sh has no shebang because it is sent to the host as it is.
  # SC2024: its redirect of "sudo awk" writes a temp file the deploy user owns.
  shellcheck --severity=warning --shell=bash --exclude=SC2024 "${files[@]}"
}

test_shell_files
test_bump_lock_integrity
test_resolve_entry_points
test_compose_watch_preflight
test_ensure_compose_dev_images
test_compose_helpers
test_kit_paths
test_deployment_env
test_release_manifest
test_publish
test_deploy
test_remote_deploy
test_restore_deploy
test_preview_capture_deploy
test_agent_workspace_deploy
test_remote_deploy_without_jq
test_remote_deploy_streaming_services
test_remote_service_health
test_remote_upload_readiness
test_remote_upload_progress
test_upload_check
test_host_backup_scripts
test_continuous_backup_settings
test_continuous_backup_copy_time
test_deployment_policy
test_worker_isolation_guards
test_digit_leading_instance
test_packed_layout
echo "deployment-kit tests passed"
