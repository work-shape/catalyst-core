# syntax=docker/dockerfile:1.7
#
# The Postgres server of an instance: the official image the live hosts ran, unchanged, plus
# pgvector (ADR-0023) and pgBackRest from the PGDG apt repository for the same Debian release.
# glibc, the ICU library and Postgres itself stay those of the base, so collations do not change
# and switching to this image is a container restart. pgBackRest does nothing until the
# deployment kit's host/continuous-backup.sh turns archiving on for an instance.
#
# Every input is pinned. The base by the digest of its index, which `postgres:17.11-trixie` and
# the floating `postgres:17` named on 2026-10-14 and which both Musterbau hosts ran. The
# extension and pgBackRest by package version and the SHA-256 of the package for each platform,
# the figures of the PGDG index. They come from PGDG's archive, because the index itself keeps
# only the newest builds. The built image is pinned by its own digest in `pinned-image`
# beside this file; the workflow "Postgres image" builds it, tests it and pushes it.
#
# Not pgvector/pgvector: its base and its Debian release are its maintainer's.

ARG POSTGRES_BASE=postgres:17.11-trixie@sha256:2d2b8998d31037bf721cfdf764d76ba74171b4fab3431b7f72c27c56ddbdf9e3
ARG PGVECTOR_VERSION=0.8.7-1.pgdg13+1
ARG PGBACKREST_VERSION=2.60.2-1.pgdg13+1
ARG PGDG_ARCHIVE=https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p

FROM scratch AS packages-amd64
ARG PGDG_ARCHIVE PGVECTOR_VERSION PGBACKREST_VERSION
ADD --checksum=sha256:60420d97c25f1ca907d2d428167e3e3d2a596b183d0d6658099636245f2b98e2 \
  ${PGDG_ARCHIVE}/pgvector/postgresql-17-pgvector_${PGVECTOR_VERSION}_amd64.deb /pgvector.deb
ADD --checksum=sha256:d970dfff4f7a2860c13e953b3c8f1fd9ae9d486328b980f8389d28f0d2714ef9 \
  ${PGDG_ARCHIVE}/pgbackrest/pgbackrest_${PGBACKREST_VERSION}_amd64.deb /pgbackrest.deb

FROM scratch AS packages-arm64
ARG PGDG_ARCHIVE PGVECTOR_VERSION PGBACKREST_VERSION
ADD --checksum=sha256:4c20eaf2490a0c28def3a557ca19f955b24c19d9799f1f8c416faf9f94941c3c \
  ${PGDG_ARCHIVE}/pgvector/postgresql-17-pgvector_${PGVECTOR_VERSION}_arm64.deb /pgvector.deb
ADD --checksum=sha256:241a6df5141c3c521567143321d34dbced69638df6c12faeb998d6591d1c101b \
  ${PGDG_ARCHIVE}/pgbackrest/pgbackrest_${PGBACKREST_VERSION}_arm64.deb /pgbackrest.deb

FROM packages-${TARGETARCH} AS packages

FROM ${POSTGRES_BASE}

ARG POSTGRES_BASE PGVECTOR_VERSION PGBACKREST_VERSION
# The SHA-256 of this file, which the workflow passes: an image pinned for another revision of
# this file is told apart from one built from this revision.
ARG DOCKERFILE_SHA256=unset

# pgvector is installed with dpkg alone, so apt changes no other package of the base. Its
# dependencies, postgresql-17 and libc6, are already there.
RUN --mount=type=bind,from=packages,target=/packages set -eux; \
  before="$(dpkg-query -W -f '${Package}=${Version}\n' | sort)"; \
  dpkg --install /packages/pgvector.deb; \
  after="$(dpkg-query -W -f '${Package}=${Version}\n' | sort)"; \
  test "$(printf '%s\n' "$after" | grep -vxF "$before")" = "postgresql-17-pgvector=$PGVECTOR_VERSION"; \
  test -f /usr/share/postgresql/17/extension/vector.control

# pgBackRest runs inside this container, because Postgres itself hands it every WAL segment. apt
# installs it for its one missing library, libssh2, and adds the CA bundle it checks the object
# store's certificate with. Nothing else may be added, and nothing of the base may change.
RUN --mount=type=bind,from=packages,target=/packages set -eux; \
  dpkg-query -W -f '${Package}=${Version}\n' | sort > /tmp/before; \
  apt-get update; \
  apt-get install --yes --no-install-recommends /packages/pgbackrest.deb ca-certificates; \
  rm -rf /var/lib/apt/lists/*; \
  dpkg-query -W -f '${Package}=${Version}\n' | sort > /tmp/after; \
  test -z "$(comm -23 /tmp/before /tmp/after)"; \
  test "$(comm -13 /tmp/before /tmp/after | cut -d= -f1 | paste -sd ' ')" = "ca-certificates libssh2-1t64 pgbackrest"; \
  rm /tmp/before /tmp/after; \
  pgbackrest version

LABEL org.opencontainers.image.source="https://github.com/work-shape/catalyst-core" \
  org.opencontainers.image.description="Postgres 17 of a Catalyst instance: the official image plus pgvector and pgBackRest from PGDG" \
  org.opencontainers.image.base.name="${POSTGRES_BASE}" \
  dev.workshape.catalyst.postgres.pgvector="${PGVECTOR_VERSION}" \
  dev.workshape.catalyst.postgres.pgbackrest="${PGBACKREST_VERSION}" \
  dev.workshape.catalyst.postgres.dockerfile-sha256="${DOCKERFILE_SHA256}"
