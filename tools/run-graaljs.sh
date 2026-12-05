#!/usr/bin/env bash
#
# Run a JavaScript file with the embedded GraalJS runtime.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

bash "${SCRIPT_DIR}/setup-graaljs.sh" >/dev/null
cd "${REPO_ROOT}"
exec java \
    -cp "${REPO_ROOT}/target/classes:${REPO_ROOT}/target/graaljs/lib/*" \
    GraalJsRunner "$@"
