# syntax=docker/dockerfile:1.7

FROM node:24-bookworm-slim AS base

WORKDIR /app
RUN corepack enable

# `dependency-filters <package>...` prints `--filter=<name>...` for every workspace project the
# packages declare as a dependency, so that pnpm selects it together with its own dependencies.
# pnpm's `--filter "<package>^..."` would select the same only where the packages name those
# dependencies with `workspace:`. A deployment pins released Catalyst versions instead, and in
# the local workspace root it reaches their source through overrides (`pnpm dev:links` in the
# workspace repository), which that filter does not follow. The helper fails rather than print
# nothing, so that pnpm never runs without a filter.
COPY --chmod=755 <<'EOF' /usr/local/bin/dependency-filters
#!/bin/sh
set -eu
pnpm --recursive list --depth -1 --json | node -e '
  const projects = new Map(
    JSON.parse(require("node:fs").readFileSync(0, "utf8")).map((project) => [project.name, project.path])
  );
  const fail = (message) => {
    console.error(`dependency-filters: ${message}`);
    process.exit(1);
  };
  const names = new Set();
  for (const name of process.argv.slice(1)) {
    const path = projects.get(name);
    if (path === undefined) fail(`no workspace project is named ${name}`);
    const manifest = require(`${path}/package.json`);
    for (const group of ["dependencies", "devDependencies", "optionalDependencies"])
      for (const dependency of Object.keys(manifest[group] ?? {}))
        if (projects.has(dependency)) names.add(dependency);
  }
  if (names.size === 0) fail(`${process.argv.slice(1).join(" ")} depend on no workspace project`);
  for (const name of [...names].sort()) console.log(`--filter=${name}...`);
' "$@"
EOF

FROM node:24-trixie-slim AS workspace-artifact-runtime

WORKDIR /workspace
ENV NODE_ENV=production
ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8
ENV PIP_DISABLE_PIP_VERSION_CHECK=1
ENV PYTHONDONTWRITEBYTECODE=1
ENV SAL_USE_VCLPLUGIN=svp

RUN --mount=type=cache,id=vivd-apt-lists,target=/var/lib/apt/lists,sharing=locked \
  --mount=type=cache,id=vivd-apt-cache,target=/var/cache/apt,sharing=locked \
  apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    file \
    fontconfig \
    fonts-crosextra-caladea \
    fonts-crosextra-carlito \
    fonts-dejavu \
    fonts-inter-variable \
    fonts-lato \
    fonts-liberation \
    fonts-montserrat \
    fonts-noto-cjk \
    fonts-noto-color-emoji \
    fonts-noto-core \
    fonts-open-sans \
    fonts-roboto \
    fonts-urw-base35 \
    imagemagick \
    jq \
    libreoffice-calc-nogui \
    libreoffice-impress-nogui \
    libreoffice-writer-nogui \
    poppler-utils \
    python3 \
    python3-pip \
    unzip \
    zip \
  && python3 -m pip install --no-cache-dir --break-system-packages \
    Pillow==10.4.0 \
    XlsxWriter==3.2.0 \
    openpyxl==3.1.5 \
    pdfplumber==0.11.4 \
    pypdf==4.3.1 \
    python-docx==1.1.2 \
    python-pptx==0.6.23 \
    reportlab==4.2.2 \
  && mkdir -p /usr/local/share/catalyst \
  && python3 -m pip list --format=json > /usr/local/share/catalyst/runner-packages.json \
  && /bin/bash --version \
  && fc-match Carlito | grep -qi Carlito \
  && fc-match Caladea | grep -qi Caladea \
  && fc-match "Noto Sans" | grep -qi "Noto Sans" \
  && fc-match Montserrat | grep -qi Montserrat \
  && python3 -c "import docx, openpyxl, pdfplumber, pptx, pypdf, reportlab, xlsxwriter; from PIL import Image" \
  && node --version \
  && soffice --headless --version \
  && pdfinfo -v \
  && pdftoppm -v \
  && convert -version \
  && rm -rf /var/lib/apt/lists/*

# The command that builds a saved Page (the `apps` module). It runs in the runner image, so it
# is built here from the lockfile and copied there with its production dependencies only. The
# first three steps are those of `deps`, so both stages share their layers.
# The runner's tabular packages are separate from the shared artifact-preview layer.
# Its manifest is also copied into API/worker images, which validate Workflow requirements.
FROM workspace-artifact-runtime AS workspace-runner-runtime

RUN python3 -m pip install --no-cache-dir --break-system-packages \
    numpy==2.1.3 \
    pandas==2.2.3 \
    pydantic==2.14.2 \
    PyYAML==6.0.2 \
  && python3 -c "import yaml; yaml.safe_load('ok: true')" \
  && python3 -c "import pydantic" \
  && python3 -m pip list --format=json > /usr/local/share/catalyst/runner-packages.json

FROM base AS page-build-command

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

RUN --mount=type=cache,id=vivd-pnpm-store,target=/root/.local/share/pnpm/store \
  pnpm fetch --frozen-lockfile

COPY . ./

RUN --mount=type=cache,id=vivd-pnpm-store,target=/root/.local/share/pnpm/store \
  pnpm --filter "@work-shape/catalyst-app-build..." install --offline --frozen-lockfile \
  && pnpm --filter "@work-shape/catalyst-app-build..." build \
  && pnpm --config.inject-workspace-packages=true --filter "@work-shape/catalyst-app-build" deploy --prod --offline /opt/catalyst-page-build

# The command that keeps the repository of an asset. It is built beside the Page build and
# reaches the runner image the same way.
RUN --mount=type=cache,id=vivd-pnpm-store,target=/root/.local/share/pnpm/store \
  pnpm --filter "@work-shape/catalyst-asset-repo..." install --offline --frozen-lockfile \
  && pnpm --filter "@work-shape/catalyst-asset-repo..." build \
  && pnpm --config.inject-workspace-packages=true --filter "@work-shape/catalyst-asset-repo" deploy --prod --offline /opt/catalyst-asset-repo

# The egress proxy of an agent step's box with network: one file without dependencies, which
# the Docker provider runs from this image as the box's sidecar (agent-workspace.md, AW-5).
# `pnpm exec` copies it from the package's own folder, which is `platform/packages/...` in a
# deployment's build workspace and `packages/...` in this repository.
RUN --mount=type=cache,id=vivd-pnpm-store,target=/root/.local/share/pnpm/store \
  pnpm --filter "@work-shape/catalyst-tool-execution..." install --offline --frozen-lockfile \
  && pnpm --filter "@work-shape/catalyst-tool-execution" build:egress-proxy \
  && pnpm --filter "@work-shape/catalyst-tool-execution" exec \
    install -D -m 0755 dist/egress-proxy/sandbox-egress-proxy.js /opt/catalyst-egress-proxy/sandbox-egress-proxy

FROM workspace-runner-runtime AS workspace-command-runner

# Git is in this image alone: `catalyst-asset-repo` runs it here, in a container without a
# network. The API image and the worker images, which build on other stages, carry none.
RUN --mount=type=cache,id=vivd-apt-lists,target=/var/lib/apt/lists,sharing=locked \
  --mount=type=cache,id=vivd-apt-cache,target=/var/cache/apt,sharing=locked \
  apt-get update \
  && apt-get install -y --no-install-recommends git \
  && git --version \
  && rm -rf /var/lib/apt/lists/*

COPY --from=page-build-command /opt/catalyst-page-build /opt/catalyst-page-build
COPY --from=page-build-command /opt/catalyst-asset-repo /opt/catalyst-asset-repo
COPY --from=page-build-command /opt/catalyst-egress-proxy/sandbox-egress-proxy /usr/local/bin/sandbox-egress-proxy
# pnpm deploy preserves source modes, including an owner-only checkout from umask 077.
# These command trees contain shipped code and must be readable by the runner user.
RUN chmod -R a+rX /opt/catalyst-page-build /opt/catalyst-asset-repo \
  && chmod +x /opt/catalyst-page-build/dist/cli.js /opt/catalyst-asset-repo/dist/cli.js \
  && ln -s /opt/catalyst-page-build/dist/cli.js /usr/local/bin/catalyst-page-build \
  && ln -s /opt/catalyst-asset-repo/dist/cli.js /usr/local/bin/catalyst-asset-repo \
  && catalyst-page-build --version \
  && catalyst-page-build --check \
  && catalyst-asset-repo --version \
  && catalyst-asset-repo --check \
  && sandbox-egress-proxy --check

# Commands run as this user, never as root. The worker names the same ids on `docker run`
# (RUNNER_USER_ID in packages/tool-execution/src/docker-workspace-command-runner.ts); the image
# has the user so that a container started without them is not root either.
RUN groupadd --gid 10001 catalyst-runner \
  && useradd --uid 10001 --gid 10001 --home-dir /workspace --no-create-home --shell /bin/bash catalyst-runner \
  && chown 10001:10001 /workspace

ENV HOME=/workspace
USER 10001:10001
WORKDIR /workspace
RUN test "$(id -u)" = "10001" \
  && catalyst-page-build --check \
  && catalyst-asset-repo --check \
  && sandbox-egress-proxy --check
CMD ["/bin/bash"]

FROM workspace-command-runner AS agent-workspace

# The image of a box whose execution profile names `agent-workspace` (agent-workspace.md,
# AW-6): the runner plus Chromium and Playwright for Python and Node, which share one browser.
# Its fonts are the runner's. The browser is Chrome for Testing in its headless mode, not
# Playwright's headless shell: the shell reads no managed policy, and only the policy turns off
# Encrypted Client Hello, which a box's egress proxy refuses (Chromium sends a GREASE one on
# every connection, and `--disable-features=EncryptedClientHello` no longer turns it off).
# Playwright's headless launch finds `chromium` at the shell's path. Chromium takes the box's
# proxy from HTTPS_PROXY. The image holds no profile and no credential; each Playwright launch
# makes a fresh profile, and `chromium` makes one for a launch that names none. The policy
# also turns off signing in to the browser; the box's sync never saves a profile folder.
# The Python package runs its driver with the image's Node and the Node package's
# playwright-core instead of copies of its own.
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers
ENV NODE_PATH=/usr/local/lib/node_modules

COPY --chmod=755 <<'EOF' /usr/local/bin/chromium
#!/bin/bash
set -u
browser=/usr/local/lib/catalyst-chromium/chrome
for arg in "$@"; do
  case "$arg" in --user-data-dir=*) exec "$browser" "$@" ;; esac
done
profile="$(mktemp -d)"
trap 'rm -rf -- "$profile"' EXIT
"$browser" "--user-data-dir=$profile" "$@"
EOF

RUN --mount=type=cache,id=vivd-runner-apt-lists,target=/var/lib/apt/lists,sharing=locked \
  --mount=type=cache,id=vivd-runner-apt-cache,target=/var/cache/apt,sharing=locked \
  apt-get update \
  && apt-get install -y --no-install-recommends \
    libasound2t64 \
    libatk-bridge2.0-0t64 \
    libatk1.0-0t64 \
    libatspi2.0-0t64 \
    libcups2t64 \
    libgbm1 \
    libpango-1.0-0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
  && npm install --global --no-audit --no-fund playwright@1.65.2 \
  && python3 -m pip install --break-system-packages --no-cache-dir \
    playwright==1.65.2 \
  && driver="$(python3 -c 'import os, playwright; print(os.path.join(os.path.dirname(playwright.__file__), "driver"))')" \
  && rm -rf "$driver/node" "$driver/package" \
  && ln -s "$(command -v node)" "$driver/node" \
  && ln -s "$NODE_PATH/playwright/node_modules/playwright-core" "$driver/package" \
  && playwright install --no-shell chromium \
  && install -d -m 0755 /etc/opt/chrome_for_testing/policies/managed \
  && printf '%s\n' '{ "EncryptedClientHelloEnabled": false, "BrowserSignin": 0 }' \
    > /etc/opt/chrome_for_testing/policies/managed/catalyst-agent-workspace.json \
  && revision="$(node -p 'require(process.env.NODE_PATH + "/playwright/node_modules/playwright-core/browsers.json").browsers.find((b) => b.name === "chromium-headless-shell").revision')" \
  && case "$(uname -m)" in x86_64) shell=chrome-headless-shell-linux64 ;; *) shell=chrome-headless-shell-linux-arm64 ;; esac \
  && mkdir -p /usr/local/lib/catalyst-chromium "$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-$revision/$shell" \
  && ln -s "$(ls -d "$PLAYWRIGHT_BROWSERS_PATH"/chromium-"$revision"/chrome-linux*/chrome)" /usr/local/lib/catalyst-chromium/chrome \
  && ln -s /usr/local/bin/chromium "$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-$revision/$shell/chrome-headless-shell" \
  && touch "$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-$revision/INSTALLATION_COMPLETE" \
  && ! ldd /usr/local/lib/catalyst-chromium/chrome | grep "not found" \
  && rm -rf /var/lib/apt/lists/* /root/.npm /root/.cache /tmp/*

USER 10001:10001
RUN check="$(mktemp -d)" \
  && cd "$check" \
  && sandbox-egress-proxy --check \
  && grep -q '"EncryptedClientHelloEnabled": false' /etc/opt/chrome_for_testing/policies/managed/catalyst-agent-workspace.json \
  && HOME="$check" python3 -c 'from playwright.sync_api import sync_playwright; p = sync_playwright().start(); b = p.chromium.launch(); page = b.new_page(); page.set_content("<p>ok</p>"); assert page.screenshot()[:4] == b"\x89PNG"; b.close(); p.stop(); print("python playwright ok")' \
  && HOME="$check" node -e 'const { chromium } = require("playwright"); (async () => { const b = await chromium.launch(); const page = await b.newPage(); await page.setContent("<p>ok</p>"); if ((await page.screenshot()).subarray(1, 4).toString() !== "PNG") throw new Error("no PNG"); await b.close(); console.log("node playwright ok"); })().catch((error) => { console.error(error); process.exit(1); })' \
  && HOME="$check" chromium --headless --no-sandbox --screenshot="$check/shot.png" --window-size=200,100 "data:text/html,<p>ok</p>" 2>/dev/null \
  && test -s "$check/shot.png" \
  && rm -rf "$check"

FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# The cache mount only speeds up downloads. "pnpm fetch" also writes every package into
# node_modules/.pnpm, which is part of this layer, and the offline install below links from
# there. A restored layer on a builder with an empty mount therefore still installs.
RUN --mount=type=cache,id=vivd-pnpm-store,target=/root/.local/share/pnpm/store \
  pnpm fetch --frozen-lockfile

COPY . ./

ARG APP_PACKAGE
ARG UI_PACKAGE

RUN --mount=type=cache,id=vivd-pnpm-store,target=/root/.local/share/pnpm/store \
  dependencies=$(dependency-filters "${APP_PACKAGE}" "${UI_PACKAGE}") \
  && pnpm --filter "${APP_PACKAGE}" --filter "${UI_PACKAGE}" ${dependencies} \
    install --offline --frozen-lockfile

FROM deps AS server-build

ARG APP_PACKAGE
ARG ARTIFACT_PREVIEW_WORKER_ENTRY=""

# As in release.yml, client-assembly's type declarations need a 6 GiB heap, with one package
# built at a time. Keep these settings on the build command, out of the runtime image.
RUN dependencies=$(dependency-filters "${APP_PACKAGE}") \
  && npm_config_workspace_concurrency=1 NODE_OPTIONS=--max-old-space-size=6144 \
    pnpm --fail-if-no-match ${dependencies} build \
  && pnpm --filter "${APP_PACKAGE}" build:server \
  && if [ -n "${ARTIFACT_PREVIEW_WORKER_ENTRY}" ]; then \
    test -f "${ARTIFACT_PREVIEW_WORKER_ENTRY}" \
    && pnpm --filter "${APP_PACKAGE}" exec node --input-type=module -e "const module = await import('@work-shape/catalyst-client-assembly'); if (typeof module.runClientInstanceArtifactPreviewWorker !== 'function') throw new Error('artifact preview worker runtime export is missing');"; \
  fi

FROM deps AS api-dev

COPY --from=workspace-runner-runtime /usr/local/share/catalyst/runner-packages.json /usr/local/share/catalyst/runner-packages.json

ENV NODE_ENV=development

EXPOSE 4100

FROM deps AS ui-build

ARG UI_PACKAGE
ARG VITE_CHAT_API_URL
ARG VITE_CHAT_API_PORT

ENV VITE_CHAT_API_URL=${VITE_CHAT_API_URL}
ENV VITE_CHAT_API_PORT=${VITE_CHAT_API_PORT}

RUN dependencies=$(dependency-filters "${UI_PACKAGE}") \
  && npm_config_workspace_concurrency=1 NODE_OPTIONS=--max-old-space-size=6144 \
    pnpm --fail-if-no-match ${dependencies} build \
  && pnpm --filter "${UI_PACKAGE}" build:ui

FROM node:24-bookworm-slim AS api

WORKDIR /app
ENV NODE_ENV=production
ARG SERVER_ENTRY
ENV SERVER_ENTRY=${SERVER_ENTRY}

COPY --from=server-build /app ./
COPY --from=workspace-runner-runtime /usr/local/share/catalyst/runner-packages.json /usr/local/share/catalyst/runner-packages.json

EXPOSE 4100
CMD ["sh", "-c", "node ${SERVER_ENTRY}"]

FROM docker:29-cli AS docker-cli

FROM api AS workspace-command-worker

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
RUN docker --version

FROM api-dev AS workspace-command-worker-dev

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
RUN docker --version

FROM workspace-artifact-runtime AS artifact-preview-runtime

WORKDIR /app
ENV NODE_ENV=production

FROM artifact-preview-runtime AS artifact-preview-worker

ARG ARTIFACT_PREVIEW_WORKER_ENTRY
ENV ARTIFACT_PREVIEW_WORKER_ENTRY=${ARTIFACT_PREVIEW_WORKER_ENTRY}

COPY --from=server-build /app ./
COPY --from=workspace-runner-runtime /usr/local/share/catalyst/runner-packages.json /usr/local/share/catalyst/runner-packages.json
RUN test -n "${ARTIFACT_PREVIEW_WORKER_ENTRY}" \
  && test -f "${ARTIFACT_PREVIEW_WORKER_ENTRY}"

CMD ["sh", "-c", "node ${ARTIFACT_PREVIEW_WORKER_ENTRY}"]

FROM artifact-preview-runtime AS artifact-preview-worker-dev

COPY --from=workspace-runner-runtime /usr/local/share/catalyst/runner-packages.json /usr/local/share/catalyst/runner-packages.json

ENV NODE_ENV=development

COPY --from=deps /app ./

FROM nginx:1.27-alpine AS ui

ARG UI_DIST_DIR
ARG NGINX_CONFIG_PATH=platform/docker/nginx-spa.conf

COPY --from=ui-build /app/${UI_DIST_DIR} /usr/share/nginx/html
COPY ${NGINX_CONFIG_PATH} /etc/nginx/conf.d/default.conf

EXPOSE 80

FROM deps AS ui-dev

ARG UI_PACKAGE
ARG UI_DEV_PORT=5173
ARG VITE_CHAT_API_URL
ARG VITE_CHAT_API_PORT

ENV UI_PACKAGE=${UI_PACKAGE}
ENV UI_DEV_PORT=${UI_DEV_PORT}
ENV VITE_CHAT_API_URL=${VITE_CHAT_API_URL}
ENV VITE_CHAT_API_PORT=${VITE_CHAT_API_PORT}
ENV NODE_ENV=development

# The Vite plugin of chat-ui runs in Node and imports these three from their built output, and
# they import the packages they depend on the same way, so those are built with them. The last
# line loads the plugin as Vite does at start: the image fails to build when a package it needs
# has no built output, instead of the container stopping when it starts.
RUN pnpm \
    --filter "@work-shape/catalyst-core..." \
    --filter "@work-shape/catalyst-config-schema..." \
    --filter "@work-shape/catalyst-ui..." \
    build \
  && pnpm --filter "${UI_PACKAGE}" exec node --input-type=module -e "await import('@work-shape/catalyst-chat-ui/vite');"

EXPOSE 5173
CMD ["sh", "-c", "pnpm --filter \"${UI_PACKAGE}\" exec vite --host 0.0.0.0 --port ${UI_DEV_PORT}"]
