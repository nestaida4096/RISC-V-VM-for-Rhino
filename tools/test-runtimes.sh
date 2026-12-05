#!/usr/bin/env bash
#
# Run the existing smoke/integration suite on both Rhino and GraalJS.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
TESTS=(
    tests/rv32-smoke.js
    tests/linux-boot-prepare-smoke.js
    tests/linux-machine-init-smoke.js
)

cd "${REPO_ROOT}"
for test_script in "${TESTS[@]}"; do
    printf '\n===== Rhino: %s =====\n' "${test_script}"
    bash tools/run-rhino.sh "${test_script}"
done

for test_script in "${TESTS[@]}"; do
    printf '\n===== GraalJS: %s =====\n' "${test_script}"
    bash tools/run-graaljs.sh "${test_script}"
done

printf '\nPASS: all smoke/integration tests completed on Rhino and GraalJS.\n'
