#!/usr/bin/env bash
#
# Build a small RV32IMA Linux kernel and BusyBox initramfs for RISC-V-VM-for-Rhino.
#
# Requirements:
#   - Linux build host
#   - RV32-capable Linux cross toolchain (GCC/binutils and static libc)
#   - Standard build tools listed in README.md
#
# This script downloads source archives; it does not execute the guest image.

set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

WORK_DIR="${WORK_DIR:-${REPO_ROOT}/.build-rv32-linux}"
OUTPUT_DIR="${OUTPUT_DIR:-${REPO_ROOT}/dist/rv32-linux}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || printf '2')}"
CROSS_COMPILE="${CROSS_COMPILE:-riscv64-unknown-linux-gnu-}"
ARCH="riscv"
ABI="${ABI:-ilp32}"
MARCH="${MARCH:-rv32imac_zicsr_zifencei}"
LINUX_VERSION="${LINUX_VERSION:-6.12.1}"
BUSYBOX_VERSION="${BUSYBOX_VERSION:-1.36.1}"

LINUX_ARCHIVE="linux-${LINUX_VERSION}.tar.xz"
BUSYBOX_ARCHIVE="busybox-${BUSYBOX_VERSION}.tar.bz2"
LINUX_URL="https://cdn.kernel.org/pub/linux/kernel/v6.x/${LINUX_ARCHIVE}"
BUSYBOX_URL="https://busybox.net/downloads/${BUSYBOX_ARCHIVE}"

LINUX_DIR="${WORK_DIR}/linux-${LINUX_VERSION}"
BUSYBOX_DIR="${WORK_DIR}/busybox-${BUSYBOX_VERSION}"
ROOTFS_DIR="${WORK_DIR}/rootfs"

log() {
    printf '[rv32-linux] %s\n' "$*"
}

die() {
    printf '[rv32-linux] ERROR: %s\n' "$*" >&2
    exit 1
}

need_command() {
    command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"
}

download_and_extract() {
    local url="$1"
    local archive="$2"
    local destination="$3"
    local strip_components="$4"

    if [[ -d "$destination" ]]; then
        log "Using existing source tree: $destination"
        return
    fi

    mkdir -p "$(dirname -- "$destination")"
    if [[ ! -f "${WORK_DIR}/downloads/${archive}" ]]; then
        log "Downloading $archive"
        curl --fail --location --retry 3 --output "${WORK_DIR}/downloads/${archive}.part" "$url"
        mv "${WORK_DIR}/downloads/${archive}.part" "${WORK_DIR}/downloads/${archive}"
    fi

    mkdir -p "$destination"
    tar -xf "${WORK_DIR}/downloads/${archive}" \
        --strip-components="$strip_components" -C "$destination"
}

check_toolchain() {
    local gcc="${CROSS_COMPILE}gcc"
    local objcopy="${CROSS_COMPILE}objcopy"

    command -v "$gcc" >/dev/null 2>&1 ||
        die "Cross compiler not found: $gcc (set CROSS_COMPILE to the toolchain prefix)"
    command -v "$objcopy" >/dev/null 2>&1 ||
        die "Cross objcopy not found: $objcopy"

    local probe
    probe="$(mktemp "${TMPDIR:-/tmp}/rv32-toolchain-check.XXXXXX.c")"
    local object="${probe%.c}.o"
    printf 'int rv32_toolchain_probe(void) { return 0; }\n' > "$probe"

    if ! "$gcc" -march="$MARCH" -mabi="$ABI" -c "$probe" -o "$object"; then
        rm -f "$probe" "$object"
        die "The selected toolchain cannot compile -march=$MARCH -mabi=$ABI"
    fi
    rm -f "$probe" "$object"
    log "Cross compiler accepted $MARCH / $ABI"
}

configure_kernel() {
    log "Configuring Linux kernel"
    make -C "$LINUX_DIR" ARCH="$ARCH" CROSS_COMPILE="$CROSS_COMPILE" rv32_defconfig

    "$LINUX_DIR/scripts/config" --file "$LINUX_DIR/.config" \
        --enable NONPORTABLE \
        --enable ARCH_RV32I \
        --disable 64BIT \
        --enable MMU \
        --disable SMP \
        --enable BLK_DEV_INITRD \
        --enable RD_GZIP \
        --enable PRINTK \
        --enable SERIAL_8250 \
        --enable SERIAL_8250_CONSOLE \
        --set-val SERIAL_8250_NR_UARTS 1 \
        --set-val SERIAL_8250_RUNTIME_UARTS 1 \
        --enable PROC_FS \
        --enable SYSFS \
        --enable DEVTMPFS \
        --enable DEVTMPFS_MOUNT \
        --enable BINFMT_ELF \
        --enable SERIAL_EARLYCON \
        --disable EFI_STUB \
        --disable EFI

    make -C "$LINUX_DIR" ARCH="$ARCH" CROSS_COMPILE="$CROSS_COMPILE" olddefconfig
}

build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH="$ARCH" CROSS_COMPILE="$CROSS_COMPILE" Image

    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] ||
        die "Kernel build did not produce arch/riscv/boot/Image"
}

configure_and_build_busybox() {
    log "Configuring BusyBox"
    make -C "$BUSYBOX_DIR" ARCH="$ARCH" CROSS_COMPILE="$CROSS_COMPILE" defconfig

    if grep -q '^# CONFIG_STATIC is not set$' "$BUSYBOX_DIR/.config"; then
        sed -i 's/^# CONFIG_STATIC is not set$/CONFIG_STATIC=y/' "$BUSYBOX_DIR/.config"
    elif grep -q '^CONFIG_STATIC=n$' "$BUSYBOX_DIR/.config"; then
        sed -i 's/^CONFIG_STATIC=n$/CONFIG_STATIC=y/' "$BUSYBOX_DIR/.config"
    elif ! grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config"; then
        printf '\nCONFIG_STATIC=y\n' >> "$BUSYBOX_DIR/.config"
    fi

    make -C "$BUSYBOX_DIR" ARCH="$ARCH" CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
    log "Building static BusyBox"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH="$ARCH" CROSS_COMPILE="$CROSS_COMPILE"
}

create_initramfs() {
    log "Creating initramfs"
    rm -rf "$ROOTFS_DIR"
    mkdir -p "$ROOTFS_DIR"/{bin,sbin,etc,proc,sys,dev,root,tmp}
    chmod 1777 "$ROOTFS_DIR/tmp"

    make -C "$BUSYBOX_DIR" ARCH="$ARCH" CROSS_COMPILE="$CROSS_COMPILE" \
        CONFIG_PREFIX="$ROOTFS_DIR" install

    [[ -x "$ROOTFS_DIR/bin/busybox" ]] ||
        die "BusyBox install did not produce bin/busybox"

    cat > "$ROOTFS_DIR/init" <<'INIT_EOF'
#!/bin/sh
# Minimal init for the Rhino RV32 Linux machine.
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mount -t proc proc /proc 2>/dev/null || true
mount -t sysfs sysfs /sys 2>/dev/null || true

echo
echo "RV32 Linux initramfs is running."
echo "Type 'help' for available BusyBox commands."
echo

exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"

    # Linux expects a console node in a minimal initramfs.
    if [[ ! -e "$ROOTFS_DIR/dev/console" ]]; then
        mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1 ||
            die "Could not create /dev/console; run the build with permission to create device nodes"
    fi
    if [[ ! -e "$ROOTFS_DIR/dev/null" ]]; then
        mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3 ||
            die "Could not create /dev/null; run the build with permission to create device nodes"
    fi

    mkdir -p "$OUTPUT_DIR"
    (
        cd "$ROOTFS_DIR"
        find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0
    ) | gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"

    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] ||
        die "initramfs archive was not created"
}

write_manifest() {
    cat > "$OUTPUT_DIR/build-info.txt" <<INFO_EOF
Linux version: ${LINUX_VERSION}
BusyBox version: ${BUSYBOX_VERSION}
Architecture: RV32IMA
-march: ${MARCH}
-mabi: ${ABI}
Kernel image: Image
Initramfs: initramfs.cpio.gz
Kernel load address expected by VM: 0x80400000
Initramfs load address expected by VM: 0x84000000
INFO_EOF
}

main() {
    [[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || die "JOBS must be a positive integer"

    for cmd in curl tar make gcc sed grep find sort cpio gzip mknod cp chmod rm mkdir bc bison flex perl python3; do
        need_command "$cmd"
    done
    need_command "${CROSS_COMPILE}gcc"
    need_command "${CROSS_COMPILE}objcopy"

    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    check_toolchain

    download_and_extract "$LINUX_URL" "$LINUX_ARCHIVE" "$LINUX_DIR" 1
    download_and_extract "$BUSYBOX_URL" "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" 1

    configure_kernel
    build_kernel
    configure_and_build_busybox
    create_initramfs

    cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    write_manifest

    log "Build completed"
    log "Kernel:    $OUTPUT_DIR/Image"
    log "Initramfs: $OUTPUT_DIR/initramfs.cpio.gz"
    log "Manifest:  $OUTPUT_DIR/build-info.txt"
}

main "$@"
