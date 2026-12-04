#!/usr/bin/env bash
#
# Run a script or open the interactive Rhino shell from the repository root.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

JAR_PATH="$( "${SCRIPT_DIR}/setup-rhino.sh" )"
cd "${REPO_ROOT}"
exec java -jar "${JAR_PATH}" "$@"
