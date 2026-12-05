#!/usr/bin/env bash
#
# Run a JavaScript file with GraalJS and the Graal Community JIT compiler.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
COMPILER_CLASSPATH_FILE="${REPO_ROOT}/target/graaljs/compiler-classpath.txt"

bash "${SCRIPT_DIR}/setup-graaljs.sh" >/dev/null
[[ -s "${COMPILER_CLASSPATH_FILE}" ]] || {
    printf '[graaljs] ERROR: Graal compiler module path is missing.\n' >&2
    exit 1
}
IFS= read -r COMPILER_MODULE_PATH < "${COMPILER_CLASSPATH_FILE}"
[[ -n "${COMPILER_MODULE_PATH}" ]] || {
    printf '[graaljs] ERROR: Graal compiler module path is empty.\n' >&2
    exit 1
}

cd "${REPO_ROOT}"
exec java \
    -XX:+UnlockExperimentalVMOptions \
    -XX:+EnableJVMCI \
    -XX:+UseJVMCICompiler \
    --upgrade-module-path="${COMPILER_MODULE_PATH}" \
    -Dgraal.ShowConfiguration=info \
    -cp "${REPO_ROOT}/target/classes:${REPO_ROOT}/target/graaljs/lib/*" \
    GraalJsRunner "$@"
