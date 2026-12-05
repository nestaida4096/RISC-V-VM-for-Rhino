#!/usr/bin/env bash
#
# Build the Java host and provision the pinned GraalJS runtime and compiler.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
COMPILER_CLASSPATH_FILE="${REPO_ROOT}/target/graaljs/compiler-classpath.txt"

command -v java >/dev/null 2>&1 || {
    printf '[graaljs] ERROR: Java 21 or newer is required.\n' >&2
    exit 1
}
command -v mvn >/dev/null 2>&1 || {
    printf '[graaljs] ERROR: Maven 3.8 or newer is required to resolve the pinned runtime dependencies.\n' >&2
    exit 1
}

JAVA_SPEC_VERSION="$(java -XshowSettings:properties -version 2>&1 \
    | awk -F'= ' '/java.specification.version/ { print $2; exit }')"
if [[ ! "${JAVA_SPEC_VERSION}" =~ ^[0-9]+$ ]] || (( JAVA_SPEC_VERSION < 21 )); then
    printf '[graaljs] ERROR: Java 21 or newer is required (detected: %s).\n' \
        "${JAVA_SPEC_VERSION:-unknown}" >&2
    exit 1
fi

printf '[graaljs] Java: '
java -version 2>&1 | sed -n '1p'
printf '[graaljs] Maven: '
mvn -version 2>&1 | sed -n '1p'

cd "${REPO_ROOT}"
mvn --batch-mode --no-transfer-progress -q \
    -DskipTests \
    package

mvn --batch-mode --no-transfer-progress -q \
    dependency:build-classpath \
    -DincludeScope=runtime \
    -DincludeTypes=jar \
    -DincludeGroupIds=org.graalvm.compiler,org.graalvm.truffle,org.graalvm.sdk,org.graalvm.polyglot \
    -Dmdep.outputFile="${COMPILER_CLASSPATH_FILE}"

[[ -f "${REPO_ROOT}/target/classes/GraalJsRunner.class" ]] || {
    printf '[graaljs] ERROR: GraalJsRunner.class was not generated.\n' >&2
    exit 1
}
[[ -d "${REPO_ROOT}/target/graaljs/lib" ]] || {
    printf '[graaljs] ERROR: GraalJS runtime dependencies were not copied.\n' >&2
    exit 1
}
[[ -s "${COMPILER_CLASSPATH_FILE}" ]] || {
    printf '[graaljs] ERROR: Graal compiler module path was not generated.\n' >&2
    exit 1
}

if grep -q '\.pom\([: ]\|$\)' "${COMPILER_CLASSPATH_FILE}"; then
    printf '[graaljs] ERROR: Non-JAR artifact found in compiler module path.\n' >&2
    exit 1
fi

printf '[graaljs] Runtime ready: %s\n' "${REPO_ROOT}/target/graaljs/lib"
printf '[graaljs] Compiler module path ready: %s\n' "${COMPILER_CLASSPATH_FILE}"
