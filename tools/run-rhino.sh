#!/usr/bin/env bash
#
# Run a script or open the interactive Rhino shell from the repository root.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
RHINO_VERSION="${RHINO_VERSION:-1.9.2}"

bash "${SCRIPT_DIR}/setup-rhino.sh" >/dev/null
JAR_PATH="${REPO_ROOT}/.runtime/rhino/rhino-all-${RHINO_VERSION}.jar"

cd "${REPO_ROOT}"
exec java -jar "${JAR_PATH}" "$@"
