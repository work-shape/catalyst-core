---
title: Operated Instances
description: Set up, release and back up an instance operated with the deployment kit on one Hetzner VM per environment.
---

An operated instance runs on one Hetzner Cloud VM per environment, usually `staging` and
`production`. Each VM runs Docker Compose: Caddy with TLS, the API, the interface, the workers,
the command containers and Postgres. Two Hetzner Object Storage buckets per environment hold the
files and the database backups, and Cloudflare holds the DNS records. The images are on GHCR. A
release is a manifest of image digests that staging runs first and production runs unchanged.

This page holds what every such instance needs. The commands of the release and deploy tooling
are in `packages/deployment-kit/README.md`. What belongs to one instance, such as its hostnames,
buckets, model providers and approvals, stays in the README and `docs/` of its deployment repo.

## Repositories

Local source development uses three repositories, checked out next to each other.
Release CI checks out only the deployment and installs its published dependencies:

| Checkout                 | Repository                         | Visibility |
| ------------------------ | ---------------------------------- | ---------- |
| `platform/`              | `work-shape/catalyst-core`         | private    |
| `capabilities/`          | `work-shape/catalyst-capabilities` | private    |
| `deployment.<instance>/` | `work-shape/deployment.<instance>` | private    |

The deployment repo builds the images, because it owns the combination of platform,
capabilities, client assembly, registry names and deploy rights. Its layout is the same in every
instance:

| Path                                                        | What it is                                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `src/client.ts`                                             | The client assembly: capabilities, tools and hooks of this instance.                                    |
| the rest of `src/`, `index.html`, `vite.config.ts`          | One entry point per process (`server.ts`, the workers, `migrate.ts`, `seed-auth.ts`) and the interface. |
| `config/`                                                   | Release config, one base file and an overlay per environment.                                           |
| `config-assets/`                                            | CLI working copies of agents and skills, one folder per environment.                                    |
| `docker-compose.yml`                                        | The local development stack.                                                                            |
| `docker-compose.prod.yml`, `deploy/Caddyfile`               | What runs on a VM.                                                                                      |
| `deploy/docker-bake.hcl`, `.github/workflows/`              | The image builds, the deploy workflow and a manual build workflow.                                      |
| `deploy/deployment.env`                                     | The kit's one input.                                                                                    |
| `package.json`, `pnpm-lock.yaml`                            | One exact published Catalyst version for every Catalyst package, and the standalone frozen lockfile.    |
| `deploy/scripts/check-release-policy.sh`                    | The instance's own release assertions.                                                                  |
| `infra/terraform/`                                          | The module `compose-host` and one root per environment.                                                 |
| `.env.example`, `.env.staging.example`, `.env.prod.example` | The local env file, and the templates of the env files on the VMs.                                      |
| `docs/`                                                     | Runbooks and decisions of this instance.                                                                |

The Compose files, the Caddyfile, the bake file, the workflows and the Terraform module are
copied from one deployment repo to the next. The kit does not ship them.

## Accounts and tokens

Provider tokens stay out of Git. On the workstation they live in an untracked `.env.deploy` at the
workspace root, the directory that holds `platform/` and the deployment checkouts:

```sh
CLOUDFLARE_API_TOKEN=replace-with-token
CLOUDFLARE_ZONE_ID=replace-with-zone-id
HETZNER_API_TOKEN=replace-with-hetzner-project-token
HETZNER_OBJECT_STORAGE_ACCESS_KEY=replace-with-object-storage-access-key
HETZNER_OBJECT_STORAGE_SECRET_KEY=replace-with-object-storage-secret-key
GITHUB_TOKEN=replace-with-bootstrap-token
GHCR_USERNAME=replace-with-github-username-or-bot
GHCR_PULL_TOKEN=replace-with-read-packages-token
```

Load it in the shell that runs Terraform, from the deployment repo:

```sh
source node_modules/@work-shape/catalyst-deployment-kit/lib/load-deploy-env.sh
```

The script exports `HCLOUD_TOKEN`, which the Hetzner provider reads, from `HETZNER_API_TOKEN`, and
the zone id and the Object Storage key pair as `TF_VAR_` variables. It stops when one of them is
empty. Without an argument it reads `.env.deploy` at the workspace root, from any directory; an
argument names another file.

- **Cloudflare.** Use an account token when one token should manage several zones. It needs
  `Zone` → `Zone` → `Read` and `Zone` → `DNS` → `Edit`. Give it all zones only when it is meant
  to be reused, otherwise the one zone of the instance. The zone id is on the zone's Overview
  page, in the API section of the right sidebar.
- **Hetzner Cloud.** A project API token. `HETZNER_API_TOKEN` is only the local name for it.
- **Hetzner Object Storage.** Files and backups go through its S3-compatible API. Hetzner
  documents bucket creation with Terraform through the `aminueza/minio` provider, with S3
  credentials generated in the Hetzner Console. Create one key pair for the Terraform bootstrap;
  Terraform creates the buckets of both environments with it. The env files on the VMs may use the same pair
  during bootstrap; split it into narrower keys per bucket once the console's restrictions are
  set up. The backup script reads a pair of its own, `BACKUP_AWS_ACCESS_KEY_ID` and
  `BACKUP_AWS_SECRET_ACCESS_KEY`.
- **GitHub.** `GITHUB_TOKEN` is for bootstrapping on the workstation only. The deployment's
  workflow token reads its own repository and publishes its images and release manifest.
- **GHCR.** A token with `read:packages` lets a VM pull the images. It goes into the VM's env
  file as `GHCR_USERNAME` and `GHCR_PULL_TOKEN`, and a deploy logs in with them.

## GitHub

The deployment repo has `NPM_READ_TOKEN`, a granular read-only token for the private
`@work-shape` packages. CI writes it into a temporary npmrc for the standalone install and
mounts that file as a BuildKit secret. Keep the earlier source-checkout token until two
package-built production releases exist, so pre-switch release tags can still recover;
removing that token is a separate owner action.

It has two GitHub Environments, `staging` and `production`. `production` requires a reviewer
before its deploy job runs; `staging` needs none once the first deploy works. Each Environment
holds two secrets:

- `DEPLOY_HOST`: the SSH host of that environment's VM.
- `DEPLOY_SSH_PRIVATE_KEY`: the private half of the deploy key whose public half Terraform
  installs for the user `deploy`.

The workflow token pushes the images and the build cache to GHCR
and creates the GitHub release with the manifest. Model provider keys and object store keys stay
in the env file on the VM, because the deploy workflow ships only images and Compose wiring.

Make a deploy key for the instance instead of using a personal key. One key for both
environments works, and so does one per environment:

```sh
ssh-keygen -t ed25519 -N "" -C "github-actions-<instance>-deploy" -f ~/.ssh/<instance>-deploy
```

Terraform reads the public half from the path in `ssh_public_key_path`.

## Terraform

The module `infra/terraform/modules/compose-host` creates, per environment:

- one Hetzner Cloud server for Docker Compose;
- a Hetzner firewall that opens SSH, HTTP and HTTPS;
- the Cloudflare DNS records of the environment's hostnames;
- the files bucket and the backup bucket, with the rules under [Bucket retention](#bucket-retention).

Apply staging first, then production:

```sh
cd infra/terraform/environments/staging
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
terraform apply
```

Git ignores `terraform.tfvars`, the state and the provider lock. The state is local during
bootstrap. Before production changes depend on it, move it to a remote backend, such as a bucket
in Hetzner Object Storage or Terraform Cloud, and write the backend down in the deployment repo.

The server type is a variable of each root. Check the prices in the Hetzner API or console before
changing the server family; a newer generation is not always cheaper. On 2026-06-20 the API
listed lower monthly gross prices for the `cx` line than for `cpx22`.

## The host

Compose on a VM reads `/etc/vivd-catalyst/<instance>/app.env`. Start the file from
`.env.staging.example` or `.env.prod.example`, replace every placeholder, and keep it readable by
root and the group `deploy` only:

```sh
sudo install -d -o root -g deploy -m 0750 /etc/vivd-catalyst/<instance>
sudo install -o root -g deploy -m 0640 app.env /etc/vivd-catalyst/<instance>/app.env
```

- `CLIENT_CONFIG_PATH` selects the release config, for example
  `/app/deployment.<instance>/config/app.production.yaml`.
- `PUBLIC_HOSTNAMES` lists every hostname Caddy serves, separated by commas.
- A deploy writes `IMAGE_REPOSITORY`, `IMAGE_TAG` and the image digests into the file. Leave them
  to it.

A host can keep a small zram swap device for short memory peaks, without writing process memory
to disk. It is a safety buffer, not capacity: sustained use means the host or the runner limits
need changing. Before raising the number of commands a worker runs at once, watch sustained swap
use, host memory pressure and the working sets of concurrent runners. The kit's script sets up a
2 GB device with swappiness 20:

```sh
rsync -az ../platform/packages/deployment-kit/host/configure-zram.sh deploy@<host>:/tmp/configure-zram.sh
ssh deploy@<host> 'chmod +x /tmp/configure-zram.sh && sudo /tmp/configure-zram.sh'
```

The script can run again without harm. It installs the optional Ubuntu kernel module that zram
needs and keeps that module installed across generic kernel updates. Change `ZRAM_SIZE` or
`ZRAM_SWAPPINESS` only after looking at the host's workload and memory pressure.

## Releases

A release is a list of image digests. CI builds it once, for staging, and production runs the
same images. Nothing is rebuilt on the way to production.

```text
pnpm publish:staging      tags staging-<date>-<n> on main
  -> CI: release checks and image builds in parallel
  -> CI: release-manifest.json on the GitHub release of the tag
  -> CI: deploys the manifest to staging

pnpm publish:prod         tags v<date>-<n> on the commit of the staging release
  -> copies the manifest to the GitHub release of the v* tag
  -> CI: fetches the manifest, requires a successful staging deployment,
         deploys the same digests to production
```

`.github/workflows/deploy.yml` is the only deploy path.

- `pnpm publish:staging` runs the release gate locally, then creates and pushes the next annotated
  `staging-*` tag. The tag starts the build and the deploy.
- `pnpm publish:prod` promotes the staging release of `origin/main`, and
  `pnpm publish:prod --release staging-<...>` promotes another one. It refuses a release without a
  manifest or without a successful staging deployment, and the workflow checks both again.
- The `:watch` variants, such as `pnpm publish:staging:watch`, follow the deploy run until it ends.
- A manual run of the workflow never builds. It deploys the manifest of the tag it was started
  from, so every production release was a staging release first.

To roll back, run the workflow from an earlier release tag. It deploys the digests, the Compose
file and the Caddyfile of that tag:

```sh
gh workflow run deploy.yml --ref v2026.10.01-1 -f environment=production
```

Staging works the same with `-f environment=staging` and a `staging-*` tag. A rollback changes
the application only. Migrations only move forward, so a release keeps working on the schema of
the release after it; read the rollback notes of the platform changelog for the releases in
between before rolling back. To go back to an earlier database, restore a backup.

With the [continuous backup](#continuous-backup) on, compare the Postgres image of the earlier
release first. If it has no pgBackRest, run `sudo ./continuous-backup.sh disable` on the host before
the rollback and `sudo ./continuous-backup.sh enable` after the next deploy that has it. Until then
the instance has the nightly backup only. Forgotten, it does no harm to the instance: the backup's
unit fails, Postgres keeps up to 4.5 GiB of WAL and drops the rest, and once pgBackRest is back the
next check takes a new base backup.

### The release gate

`pnpm release:check` runs the installed `catalyst-deploy check`. It checks exact, equal package
pins and tarball integrity, then the deploy policy of the Compose file, bake file and workflow.
The full gate requires a frozen standalone install of those published packages, checks the env
examples, builds the deployment assembly and starts every built entry point once per release
config with `--resolve-only`. It renders production Compose against the example env files,
validates Caddy and ends with `deploy/scripts/check-release-policy.sh` when present. Platform
and capabilities passed their own release checks. `pnpm publish:staging` runs `check --static`
locally; CI runs the full gate beside the image builds and publishes the manifest only after it
passes. The kit README has the policy it enforces.

### The manifest

The manifest is the asset `release-manifest.json` on the GitHub release of the tag. GitHub
releases hold it because the repository has them already, and both CI and a workstation read them
with `gh`, without another registry or tool. Staging releases are marked as pre-releases.

```json
{
  "schema": 2,
  "release": "staging-2026.10.16-1",
  "catalystVersion": "0.8.0",
  "commits": {
    "deployment": "<deployment commit sha>"
  },
  "images": {
    "api": "ghcr.io/work-shape/catalyst-acme-api@sha256:...",
    "ui": "...-ui@sha256:...",
    "doc-worker": "...-doc-worker@sha256:...",
    "workspace-command-worker": "...-workspace-command-worker@sha256:...",
    "artifact-preview-worker": "...-artifact-preview-worker@sha256:...",
    "runner": "...-catalyst-runner-base@sha256:..."
  }
}
```

`catalyst-deploy manifest` writes, fetches and validates manifests (`fetch TAG FILE`,
`check FILE`) and checks the staging deployment (`staging-deployed FILE`). A successful staging
deployment means that the GitHub Environment `staging` has a successful deployment for the
release tag and its commit; the deploy job records it. The deploy job also requires that the kit
it runs has the Catalyst version the manifest names.

### Pinned package version

The deployment's `package.json` pins every `@work-shape/catalyst-*` dependency to one exact
published version, including the deployment kit and CLI. Commit its own `pnpm-lock.yaml`;
CI installs it frozen and builds from the deployment folder alone. Private npm read auth is
mounted as a BuildKit secret and stays outside the images.

From the deployment repo, bump with the installed kit:

```sh
pnpm exec catalyst-deploy bump 0.8.0
```

The kit refuses a version missing from npm, updates every Catalyst dependency together,
regenerates `pnpm-lock.yaml` with `--ignore-workspace` and prints the intervening release notes.
Read those notes for config or migration changes, then commit `package.json` and `pnpm-lock.yaml`
together. `catalyst-deploy check` refuses ranges, unequal versions and local package specs.
The manifest records `catalystVersion` and the deployment commit.

Local development from the workspace root keeps source links through the root overrides.
Use `catalyst-deploy pack-local` for images built from unpublished local packages.

## Images

A release has six images, built from `deploy/docker-bake.hcl`:

| Manifest key               | Image                                          | Used by                                 |
| -------------------------- | ---------------------------------------------- | --------------------------------------- |
| `api`                      | `${IMAGE_REPOSITORY}-api`                      | `api`, `agent-run-worker`, `migrate`    |
| `ui`                       | `${IMAGE_REPOSITORY}-ui`                       | `ui`                                    |
| `doc-worker`               | `${IMAGE_REPOSITORY}-doc-worker`               | `doc-worker`                            |
| `workspace-command-worker` | `${IMAGE_REPOSITORY}-workspace-command-worker` | `workspace-command-worker`              |
| `artifact-preview-worker`  | `${IMAGE_REPOSITORY}-artifact-preview-worker`  | `artifact-preview-worker`               |
| `runner`                   | `${IMAGE_REPOSITORY}-catalyst-runner-base`     | started by the workspace command worker |

`IMAGE_REPOSITORY` comes from `deploy/deployment.env`, for example
`ghcr.io/work-shape/catalyst-acme`. Production Compose names each image as
`${IMAGE_REPOSITORY}-<suffix>:${IMAGE_TAG}@${<NAME>_IMAGE_DIGEST}`. Docker resolves the digest;
the tag only names the release in `docker ps`. Every deploy writes `IMAGE_REPOSITORY`, `IMAGE_TAG`
(the staging release tag) and the six digests into the env file.

The release images come from the kit's `docker/deployment.Dockerfile`.
The images `api`, `ui`, `workspace-command-worker` and `artifact-preview-worker` build in one `docker buildx bake` run, so the dependency install and the server
build run once. The document worker and the runner build in jobs of their own. Images with a slow
system layer keep a registry build cache under the tag `buildcache`.

To build locally, run from the deployment repo:

```sh
docker buildx bake -f deploy/docker-bake.hcl client
```

The manual workflow `.github/workflows/build-images.yml` runs the same builds from any ref,
without a release and without a deploy. Its input `push_images` defaults to `false`.

## Deploy

The kit README lists what `catalyst-deploy deploy` does on the VM: it pulls the images of the
manifest by digest, backs up the database, migrates, starts the services, rolls the agent-run
worker and runs the upload check. It also checks the API's health, and it fails unless every
service runs the image of the release. Agent-run workers of the previous release that still drain
are the one exception.

The workflow calls it. For the first setup or a break-glass deploy, check out the release tag
and install its frozen dependencies in the deployment repo, so the Compose file and kit match
the release. Then run:

```sh
pnpm install --frozen-lockfile --ignore-workspace
pnpm exec catalyst-deploy manifest fetch staging-2026.10.07-1 /tmp/release-manifest.json
pnpm exec catalyst-deploy deploy --host staging.chat.example.com --manifest /tmp/release-manifest.json
```

Earlier schema 1 digest manifests remain readable for rollback. For a release from before the
package switch, use the kit and recovery instructions committed with that release tag.

A deploy is done when every container on the host runs and one signed-in action worked, not when
the script ends.

## Backups

Every deploy puts the kit's `backup-postgres.sh` and `restore-postgres.sh` into the app directory,
`/opt/vivd-catalyst/<instance>`. The kit README says what a backup holds and how `list`, `verify`
and `recover` work. The scripts find the backup bucket in the env file:

- `BACKUP_OBJECT_STORE_ENDPOINT`
- `BACKUP_OBJECT_STORE_BUCKET`
- `BACKUP_OBJECT_STORE_REGION`
- `BACKUP_AWS_ACCESS_KEY_ID`
- `BACKUP_AWS_SECRET_ACCESS_KEY`

Every deploy also writes the systemd unit and timer to `deploy/systemd/` in the app directory.
Install them once, after the first deploy:

```sh
cd /opt/vivd-catalyst/<instance>
sudo cp deploy/systemd/vivd-catalyst-<instance>-backup.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now vivd-catalyst-<instance>-backup.timer
```

The timer runs at 02:15 UTC and writes under the key prefix `postgres/`. A deploy writes under
`pre-deploy/`, with the release tag in the name, before it migrates. Test a restore on staging
before production holds real data: take a backup, verify it in a scratch database and recover from
it.

## Continuous backup

The nightly backup can lose a day of work. The continuous backup loses minutes, and also covers
the files. It is off until you turn it on for an instance, and the nightly backup goes on beside
it. The kit README says how it works.

It needs:

- The platform's Postgres image with pgBackRest, pinned in the instance's `docker-compose.prod.yml`.
- About 5 GiB of free disk on the server, for the WAL that waits while a storage is down. `enable`
  warns when there is less.
- A bucket of its own at any S3-compatible provider. Put it in another location than the server.
  Keep the bucket versioned, with a rule that removes noncurrent versions, leftover delete markers
  and unfinished uploads. The days it keeps noncurrent versions are the time you have to notice that
  someone destroyed the backup: take at least 14. They add to how long deleted data stays, see
  [what stays in the storage](#what-stays-in-the-storage).
- An access key for the server that can read, write and delete objects in that bucket, but cannot
  delete object versions or change the bucket. Versioning alone does not help: with a key that has
  every right, which many providers issue by default, someone who takes over the server can delete
  the versions too, and the backup is gone for good. See
  [the server's access key](#the-servers-access-key).
- A key: `openssl rand -hex 32`. Store it in the password manager before you turn the backup on.
  Without it nobody can restore anything, and with it anybody who reads the bucket can. The
  server needs it too, in the env file and in the Postgres data volume. The storage provider
  never gets it.
- For a second copy, another bucket at another place or provider.

Add the settings to the env file on the VM:

```sh
CONTINUOUS_BACKUP_KEY=<64 hex characters>
CONTINUOUS_BACKUP_ENDPOINT=https://s3.example.com
CONTINUOUS_BACKUP_BUCKET=<bucket>
CONTINUOUS_BACKUP_REGION=<region>
CONTINUOUS_BACKUP_ACCESS_KEY_ID=<access key>
CONTINUOUS_BACKUP_SECRET_ACCESS_KEY=<secret key>
# Every place the instance keeps files, as in infrastructure.objectStorage of its config.
CONTINUOUS_BACKUP_FILES="documents=s3:<files bucket> workspaces=/var/lib/vivd-catalyst/<instance>/execution-workspaces/objects"
# Optional: a second storage, with the same five settings, all of them or none.
CONTINUOUS_BACKUP_COPY_ENDPOINT=https://s3.elsewhere.example.com
CONTINUOUS_BACKUP_COPY_BUCKET=<bucket>
CONTINUOUS_BACKUP_COPY_REGION=<region>
CONTINUOUS_BACKUP_COPY_ACCESS_KEY_ID=<access key>
CONTINUOUS_BACKUP_COPY_SECRET_ACCESS_KEY=<secret key>
# Optional, with their defaults.
CONTINUOUS_BACKUP_RETENTION_DAYS=14
CONTINUOUS_BACKUP_MAX_AGE_MINUTES=10
```

Buckets in `CONTINUOUS_BACKUP_FILES` are read with the instance's own `DOCUMENT_OBJECT_STORE_ENDPOINT`,
`DOCUMENT_OBJECT_STORE_REGION` and `AWS_*` keys. The word before `=` names the place in the backup:
keep it when a bucket or a directory changes. Then turn the backup on:

```sh
cd /opt/vivd-catalyst/<instance>
sudo ./continuous-backup.sh enable
sudo ./continuous-backup.sh status
```

`enable` restarts Postgres once, takes a full backup, copies all files and installs two timers. It
refuses a storage that holds the backup of another server or was written with another key: a new
key or a newly created database server needs an empty bucket. Run it again after changing a setting:
until then the check reports that the backup does not use the storage or the key in the env file.
`sudo ./continuous-backup.sh disable` turns it off without a restart; what is in the storage stays
until you delete it.

### The server's access key

Set up the bucket with another key, which stays off the server. Then deny the server's key what
would make a deletion final or open the bucket to others. First find out what the provider's policies name: a key, a user
or a group of keys. All keys of that user or group get the same rights, so your own key must not be
in it. The policy would bind your key as well, and only the provider could lift it again. Where
policies name a user, as Ceph does, create one for the server and let your own keep the bucket.

In the notation of a bucket policy (how a provider names the key, user or group in `Principal`
differs, and some attach the policy to the key instead):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Deny",
      "Principal": { "AWS": ["<the server>"] },
      "Action": [
        "s3:DeleteObjectVersion",
        "s3:PutObjectAcl",
        "s3:PutObjectVersionAcl",
        "s3:PutObjectRetention",
        "s3:PutObjectLegalHold",
        "s3:BypassGovernanceRetention"
      ],
      "Resource": ["arn:aws:s3:::<bucket>/*"]
    },
    {
      "Effect": "Deny",
      "Principal": { "AWS": ["<the server>"] },
      "Action": [
        "s3:PutBucketVersioning",
        "s3:PutLifecycleConfiguration",
        "s3:PutBucketPolicy",
        "s3:DeleteBucketPolicy",
        "s3:DeleteBucket",
        "s3:PutBucketAcl",
        "s3:PutBucketObjectLockConfiguration",
        "s3:PutBucketOwnershipControls",
        "s3:PutBucketPublicAccessBlock",
        "s3:PutReplicationConfiguration"
      ],
      "Resource": ["arn:aws:s3:::<bucket>"]
    },
    {
      "Effect": "Allow",
      "Principal": { "AWS": ["<the server>"] },
      "Action": ["s3:ListBucket", "s3:GetBucketLocation", "s3:ListBucketMultipartUploads"],
      "Resource": ["arn:aws:s3:::<bucket>"]
    },
    {
      "Effect": "Allow",
      "Principal": { "AWS": ["<the server>"] },
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": ["arn:aws:s3:::<bucket>/*"]
    }
  ]
}
```

The backup needs nothing beyond what the policy allows, also not to remove what is older than the
retention. Leave out a name that the provider refuses. Do not replace the denied list with
`NotAction`: Ceph and Hetzner accept it and then ignore it. The rights on ACLs belong in the list,
because a key that may change the bucket's ACL can open the bucket to everyone, and then anyone
deletes the versions. What the server writes may belong to its user: your own key can delete it, but
reads it only when the policy grants it `s3:GetObject` and `s3:GetObjectVersion`.

A provider may also accept a policy with a name it does not know, and then it binds nobody. So try
it before you rely on it, with a test object. With the server's key, delete one version, suspend
versioning and set the bucket's ACL to `public-read-write`: the provider must refuse all three. If
it accepted one, correct the policy, set the ACL back to `private` and turn versioning on again with
your own key, and repeat all three: a corrected policy does not undo what was accepted. Then change
the policy once with your own key: that must still work.

Do the same for the second storage. The server holds other keys as well, such as the one for the
instance's files: where a provider's keys reach every bucket of a project, keep the backup's bucket
in a project of its own, or deny those keys the bucket altogether.

Some providers keep only so many versions of one object, for example 1000. The backup itself stays
far below that: none of its own objects gathers more than a few dozen. Only a file that the
instance keeps replacing under the same name gets a version with each copy, at most every two
minutes. Look up the limit and what happens at it. Where the provider then drops the oldest version
instead of refusing the write, versioning does not protect you: whoever has the server's key can
overwrite an object until the good version is gone. Use another provider then.

### When someone destroyed the backup

The checks run on the server, so whoever took it over can silence them. Look at the bucket from
elsewhere with your own key, more often than the rule for noncurrent versions deletes. Is there a
backup from today, and has nothing happened to the older ones since they were made?

- WAL: every file has one version and no delete marker.
- Base backups: the time counts, not the number. While it runs, a base backup replaces some of its
  own files, always `backup.manifest.copy`, and more of them when it resumes an interrupted one.
  It writes `backup.manifest` once, at its end. No file of that base backup may have a version or a
  delete marker that is younger.
- Interrupted base backups: one that never finished has no version of `backup.manifest` at all, not
  even below a delete marker. The next base backup deletes its files, or resumes it when both are
  full ones. Delete markers there are no attack, but it does not count as a backup of that day.

The backup itself deletes finished base backups and their WAL only when they are older than
`CONTINUOUS_BACKUP_RETENTION_DAYS`. Anything else means that someone overwrote or deleted them. A
plain list of names does not show it.

If someone overwrote or deleted the backup, act before that rule does:

1. Switch the rule off with your own key, and withdraw the server's key. On AWS, deny its user
   everything for 36 hours as well, because sessions it opened outlive the key.
2. Find the first overwrite or deletion that the backup did not make itself. That is the moment to
   go back to, not the takeover: the backup went on replacing its own files in between, and what it
   replaced then may be gone.
3. List what would be current without the versions and delete markers since that moment. It must
   hold `backup.info` and everything the last good backup needs. Names alone do not prove it: none
   of these versions may be from the attack. If in doubt, take the later moment. You can go further
   back afterwards, but a deleted version is gone.
4. Only then delete those versions and delete markers. `restore` reads what is current again, with
   a new key of the server's user, or on AWS with a new user that the policy names in the same way.
5. Switch the rule on again when the restored instance runs.

### When it fails

Every two minutes `vivd-catalyst-<instance>-continuous-backup.service` copies the files and checks
every storage: that Postgres archives, that no WAL is waiting or missing, and how old the base
backup and the files are. It does not read back what is stored: only a restore proves that. When
WAL is missing, it takes a base backup at once. When the last good check is more than 10 minutes
old, the unit fails, and it is well again with the next good check. The daily base backup is
`vivd-catalyst-<instance>-base-backup.service`. The host's monitoring has to watch both: alert on
failed units, and on the first timer not having run for 15 minutes. The reasons are in
`journalctl -u vivd-catalyst-<instance>-continuous-backup`.

### Rebuild on an empty server

1. Make sure that the old server is off and stays off. Two running copies of an instance would
   both run its schedules and send its mail. Prepare the new one as for a new instance: Docker,
   the user `deploy`, the DNS records.
2. Put the env file from the password manager in place, with the old `CONTINUOUS_BACKUP_KEY`,
   `POSTGRES_USER`, `POSTGRES_PASSWORD` and `CATALYST_SECRET_STORE_KEY`. If the files bucket is
   gone too, name a new empty one, in the config and in `CONTINUOUS_BACKUP_FILES`.
3. Deploy the release that ran last:

   ```sh
   pnpm exec catalyst-deploy deploy --host <host> --manifest <manifest> --restore
   ```

   It restores the files and the database before the instance starts, and prints up to when.
   Repeat a deploy that fails after the restore without `--restore`. When the restore itself is
   cut off, remove the Postgres volume and start again.

4. Install the timer of the nightly backup, and let the new server write the continuous one:
   `sudo ./continuous-backup.sh enable --take-over`. It writes to every storage in the env
   file, and refuses when one does not answer. If one of two is gone for good, remove the five
   `CONTINUOUS_BACKUP_COPY_*` lines first. If that is the first one, move the values of the copy to
   its five settings. Name a new second storage later, and run `enable` again.

A restore stops before it changes anything when the first storage is gone, the key does not fit or
WAL is missing. The deploy has put the script on the host by then. Run it there with
`./continuous-backup.sh restore --from-copy` to read the second storage, or with `--accept-gap` to
restore up to the missing WAL, and then deploy without `--restore`.

Rehearse this before the instance holds real data, and about once a quarter, on a server and with a
files bucket of its own. Copy the app directory and the env file there, name the other bucket in
`CONTINUOUS_BACKUP_FILES`, and run only `./continuous-backup.sh restore`. Do not start the
application, for the reason in step 1, and never run `enable --take-over`.

### What stays in the storage

A base backup and its WAL stay until a full backup at least 14 days old replaces them, which
is after 14 to 21 days. Files the instance deleted or replaced stay 14 days. Data deleted in the
application is therefore in the backup for up to 21 days, and longer by what the bucket's own rule
for noncurrent versions adds.

## Bucket retention

The module `compose-host` sets the same lifecycle rules on both environments. Its defaults:

| Bucket  | Keys                                         | Rule                                                                        |
| ------- | -------------------------------------------- | --------------------------------------------------------------------------- |
| backups | `postgres/`, the nightly backups             | deleted 35 days after upload                                                |
| backups | `pre-deploy/`, backups taken before a deploy | deleted 90 days after upload                                                |
| files   | the prefixes the application writes          | versioned; a deleted or overwritten object is removed for good 7 days later |

Hetzner runs lifecycle rules on its own schedule, so an object disappears some time after it
passes its window, not at an exact moment.

Backups:

- The backup bucket is not versioned. An expired backup cannot be recovered.
- A rule matches by key prefix only. A backup gets the 90-day window only when it is uploaded under
  `pre-deploy/` (`BACKUP_PREFIX=pre-deploy`). One under `postgres/` expires after 35 days, whatever
  its file name says.
- Keys outside both prefixes never expire. Upload backups nowhere else.
- A backup holds every conversation and audit row that existed when it was taken. Data the
  application has deleted stays in backups for up to 35 days, or 90 days in a pre-deploy backup.

Files:

- The application deletes an object without naming a version. With versioning that hides the
  object and keeps its bytes as a noncurrent version. The lifecycle rule removes that version 7
  days later, then the delete marker left behind.
- A file the application has deleted, by a user, by the retention job or with an account, is gone
  from the application at once and from storage up to 7 days later. When someone asks how long
  files are kept, quote `retention.conversationDays` plus these 7 days, counted as
  [Governance](/operate/governance/#retention) describes, not the application's window alone.
- The rule never expires current objects. Only the application removes those.
- A prefix without a rule keeps its deleted objects in the versioned bucket for good. The
  application writes uploaded documents under `documents/`, and with the module `apps` on also
  Pages under `pages/` and asset files under `assets/`, so the rules have to name all three there.
- To erase a file before the window ends, delete its versions by id, as Hetzner's
  [versioning guide](https://docs.hetzner.com/storage/object-storage/howto-protect-objects/protect-versioning/)
  describes. To recover a deleted file inside the window, remove its delete marker, or copy the
  noncurrent version back onto the same key.

Hetzner specifics, checked against its documentation on 2026-10-06:

- Lifecycle rules support `Expiration` by days, `NoncurrentVersionExpiration` with
  `NoncurrentDays` only, `ExpiredObjectDeleteMarker` and `AbortIncompleteMultipartUpload`.
- Every rule needs a non-empty key prefix. For a rule without a prefix the `aminueza/minio`
  provider sends an `ObjectSizeGreaterThan` filter, which Hetzner does not document.
- The provider (3.38) does not send `abort_incomplete_multipart_upload`, so these rules leave the
  parts of a failed backup upload behind.

## Model providers

Before a model provider serves staging or production, run a smoke test against it with synthetic
prompts only, and keep to synthetic data until its residency, processing agreement and retention
controls are approved. An EU endpoint alone proves no residency: the provider account or project
has to be confirmed as EU-resident as well. Provider keys live in the env file of each VM, never
in Git or GitHub. Which providers an instance may use, and the record of each approval, belong to
that instance.

Personal Connections, such as a person's own mailbox, send their results only to model routes
in the regions of `modules.connections.personalModelRegions`, `[eu]` by default. A customer who
accepts other regions says so in writing. File that instruction in the deployment repository's
`docs/`, and in the same commit add the provider entry with its `region` and the region to the
list ([release config](/configure/release-config/#personal-connections-and-model-regions)).
Declare a route's region only for a provider route that is excluded from training.

## Local development

A deployment repo starts its local stack with:

```sh
cp .env.example .env
pnpm dev
```

The development Compose stack runs Postgres, S3Mock, the API, the workers and the interface. Each
deployment repo uses ports of its own, so the stacks of several instances can run at once.

`pnpm dev` fingerprints the dependency manifests, the lockfiles, the Dockerfiles and the Compose
build configuration, and builds images only when one of them changed or an image is missing.
Otherwise it starts the existing images and attaches Compose watch with an initial source sync.
Compose watch copies TypeScript and config changes into the containers, where the API and the
workers run from TypeScript in watch mode and Vite reloads the interface. A source edit therefore
rebuilds no image, also in the document worker.

- `pnpm dev:rebuild` discards the saved fingerprint and rebuilds every development image.
- `pnpm dev:runner` rebuilds the runner image. `pnpm dev` builds it only when its local tag is
  missing, so run this after changing the runner Dockerfile or the artifact helpers, then restart
  the stack.
- `pnpm dev:db` starts only Postgres and S3Mock.
