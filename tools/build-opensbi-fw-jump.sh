#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK_DIR="${WORK_DIR:-$ROOT_DIR/.build-opensbi}"
SOURCE_DIR="$WORK_DIR/opensbi"
BUILD_DIR="$WORK_DIR/build"
OUTPUT_DIR="${OUTPUT_DIR:-$ROOT_DIR/dist/opensbi}"
OPEN_SBI_TAG="${OPEN_SBI_TAG:-v1.5.1}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)}"

if ! command -v git >/dev/null 2>&1 || ! command -v make >/dev/null 2>&1; then
    echo "ERROR: git and make are required" >&2
    exit 1
fi

if [ -z "${CROSS_COMPILE:-}" ]; then
    for prefix in riscv64-unknown-linux-gnu- riscv64-linux-gnu- riscv64-unknown-elf-; do
        if command -v "${prefix}gcc" >/dev/null 2>&1; then
            CROSS_COMPILE="$prefix"
            break
        fi
    done
fi
if [ -z "${CROSS_COMPILE:-}" ] || ! command -v "${CROSS_COMPILE}gcc" >/dev/null 2>&1; then
    echo "ERROR: no RV64 cross compiler found." >&2
    echo "Set CROSS_COMPILE to an RV64 toolchain prefix, for example:" >&2
    echo "  CROSS_COMPILE=riscv64-linux-gnu- ./tools/build-opensbi-fw-jump.sh" >&2
    exit 1
fi

mkdir -p "$WORK_DIR" "$OUTPUT_DIR"
if [ ! -d "$SOURCE_DIR/.git" ]; then
    git clone --depth 1 --branch "$OPEN_SBI_TAG" https://github.com/riscv-software-src/opensbi.git "$SOURCE_DIR"
else
    current_tag="$(git -C "$SOURCE_DIR" describe --tags --exact-match 2>/dev/null || true)"
    if [ "$current_tag" != "$OPEN_SBI_TAG" ]; then
        echo "ERROR: $SOURCE_DIR is not checked out at $OPEN_SBI_TAG" >&2
        echo "Remove that build checkout or set WORK_DIR to a fresh directory." >&2
        exit 1
    fi
fi

# OpenSBI v1.5.1 predates GCC's C23 default. Its bool typedef is invalid in
# C23, so explicitly compile its C sources as GNU C11 on newer toolchains.
if ! grep -qE '^CFLAGS[[:space:]]*\+=[[:space:]]*-std=gnu11([[:space:]]|$)' "$SOURCE_DIR/Makefile"; then
    if ! grep -qE '^CFLAGS[[:space:]]*=' "$SOURCE_DIR/Makefile"; then
        echo "ERROR: could not locate the OpenSBI CFLAGS definition for the GNU C11 compatibility setting." >&2
        exit 1
    fi
    sed -i -E '/^CFLAGS[[:space:]]*=/a CFLAGS += -std=gnu11' "$SOURCE_DIR/Makefile"
fi

echo "Building OpenSBI $OPEN_SBI_TAG for RV64IMAC (no F/D extensions)"
make -C "$SOURCE_DIR" \
    O="$BUILD_DIR" \
    PLATFORM=generic \
    PLATFORM_RISCV_XLEN=64 \
    PLATFORM_RISCV_ABI=lp64 \
    PLATFORM_RISCV_ISA=rv64imac_zicsr_zifencei \
    PLATFORM_RISCV_CODE_MODEL=medany \
    CROSS_COMPILE="$CROSS_COMPILE" \
    FW_DYNAMIC= \
    FW_JUMP=y \
    FW_PAYLOAD= \
    FW_TEXT_START=0x80000000 \
    FW_JUMP_OFFSET=0x200000 \
    FW_JUMP_FDT_OFFSET= \
    -j"$JOBS"

ELF="$BUILD_DIR/platform/generic/firmware/fw_jump.elf"
if [ ! -s "$ELF" ]; then
    echo "ERROR: expected firmware was not produced: $ELF" >&2
    exit 1
fi
cp "$ELF" "$OUTPUT_DIR/fw_jump.elf"
if ! command -v base64 >/dev/null 2>&1; then
    echo "ERROR: base64 is required to generate the GraalJS-compatible image wrapper." >&2
    exit 1
fi
{
    printf '%s' 'var RV64OpenSBIBase64 = "'
    base64 "$ELF" | tr -d '\n'
    printf '%s\n' '";'
} > "$OUTPUT_DIR/fw_jump-base64.js"
if [ -s "$BUILD_DIR/platform/generic/firmware/fw_jump.bin" ]; then
    cp "$BUILD_DIR/platform/generic/firmware/fw_jump.bin" "$OUTPUT_DIR/fw_jump.bin"
fi
printf '%s\n' \
    "OpenSBI tag: $OPEN_SBI_TAG" \
    "Platform: generic" \
    "XLEN: 64" \
    "ISA: rv64imac_zicsr_zifencei" \
    "ABI: lp64" \
    "FW_TEXT_START: 0x80000000" \
    "FW_JUMP_OFFSET: 0x200000" \
    "FW_JUMP_FDT_OFFSET: unset (uses incoming a1)" \
    "Cross compiler: ${CROSS_COMPILE}gcc" \
    > "$OUTPUT_DIR/build-info.txt"

echo "OpenSBI firmware ready: $OUTPUT_DIR/fw_jump.elf"
echo "GraalJS image wrapper ready: $OUTPUT_DIR/fw_jump-base64.js"
