#!/usr/bin/env bash
# Install the Postgres client tools of one major version on a Debian/Ubuntu
# machine and put them first on PATH for the steps that follow.
#
#   install-pg-client.sh 16
#
# From the PostgreSQL project's own apt repository, because a distribution
# ships exactly one version and it is rarely the one the server is on.
set -euo pipefail

major="${1:?usage: install-pg-client.sh <major version>}"
case "$major" in (*[!0-9]*|'') echo "not a version number: $major" >&2; exit 2;; esac

bin="/usr/lib/postgresql/${major}/bin"
if [ ! -x "${bin}/pg_dump" ]; then
  sudo install -d /usr/share/postgresql-common/pgdg
  sudo curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc
  codename="$(. /etc/os-release && echo "$VERSION_CODENAME")"
  echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${codename}-pgdg main" \
    | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq "postgresql-client-${major}"
fi

"${bin}/pg_dump" --version
if [ -n "${GITHUB_PATH:-}" ]; then echo "${bin}" >> "$GITHUB_PATH"; fi
