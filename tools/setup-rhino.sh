#!/usr/bin/env bash
#
# Provision the pinned Rhino all-in-one runtime for this repository.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
RHINO_VERSION="${RHINO_VERSION:-1.9.2}"
RUNTIME_DIR="${REPO_ROOT}/.runtime/rhino"
JAR_PATH="${RUNTIME_DIR}/rhino-all-${RHINO_VERSION}.jar"
BASE_URL="https://repo.maven.apache.org/maven2/org/mozilla/rhino-all/${RHINO_VERSION}/rhino-all-${RHINO_VERSION}.jar"

command -v java >/dev/null 2>&1 || {
    printf '[rhino] ERROR: Java 17 or newer is required.\n' >&2
    exit 1
}
command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1 || {
    printf '[rhino] ERROR: curl or wget is required.\n' >&2
    exit 1
}

JAVA_VERSION="$(java -version 2>&1 | head -n 1)"
printf '[rhino] Java: %s\n' "${JAVA_VERSION}"

if [[ ! -s "${JAR_PATH}" ]]; then
    mkdir -p "${RUNTIME_DIR}"
    TEMP_PATH="${JAR_PATH}.part"
    rm -f "${TEMP_PATH}"
    printf '[rhino] Downloading Rhino %s...\n' "${RHINO_VERSION}"

    if command -v curl >/dev/null 2>&1; then
        curl --fail --location --retry 3 --output "${TEMP_PATH}" "${BASE_URL}"
    else
        wget --output-document="${TEMP_PATH}" "${BASE_URL}"
    fi

    [[ -s "${TEMP_PATH}" ]] || {
        rm -f "${TEMP_PATH}"
        printf '[rhino] ERROR: Downloaded JAR is empty.\n' >&2
        exit 1
    }
    mv "${TEMP_PATH}" "${JAR_PATH}"
fi

printf '%s\n' "${JAR_PATH}"
