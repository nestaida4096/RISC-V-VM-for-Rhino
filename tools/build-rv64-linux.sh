#!/usr/bin/env bash
#
# Build a reproducible RV64IMAC Linux Image and static BusyBox initramfs.
# Output wrappers are consumed directly by tests/rv64-linux-real-boot-diagnostic.js.
#
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
WORK_DIR="${WORK_DIR:-${REPO_ROOT}/.build-rv64-linux}"
OUTPUT_DIR="${OUTPUT_DIR:-${REPO_ROOT}/dist/rv64-linux}"
JOBS="${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || printf '2')}"
CROSS_COMPILE="${CROSS_COMPILE:-riscv64-linux-gnu-}"
MARCH="${MARCH:-rv64imac_zicsr_zifencei}"
ABI="${ABI:-lp64}"
LINUX_VERSION="${LINUX_VERSION:-6.12.1}"
BUSYBOX_VERSION="${BUSYBOX_VERSION:-1.36.1}"

LINUX_ARCHIVE="linux-${LINUX_VERSION}.tar.xz"
BUSYBOX_ARCHIVE="busybox-${BUSYBOX_VERSION}.tar.bz2"
LINUX_URL="https://cdn.kernel.org/pub/linux/kernel/v6.x/${LINUX_ARCHIVE}"
BUSYBOX_URL="https://busybox.net/downloads/${BUSYBOX_ARCHIVE}"
LINUX_DIR="${WORK_DIR}/linux-${LINUX_VERSION}"
BUSYBOX_DIR="${WORK_DIR}/busybox-${BUSYBOX_VERSION}"
ROOTFS_DIR="${WORK_DIR}/rootfs"

log() { printf '[rv64-linux] %s\n' "$*"; }
die() { printf '[rv64-linux] ERROR: %s\n' "$*" >&2; exit 1; }
need_command() { command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"; }

download_and_extract() {
    local url="$1" archive="$2" destination="$3"
    if [[ -d "$destination" ]]; then
        log "Using existing source tree: $destination"
        return
    fi
    mkdir -p "${WORK_DIR}/downloads" "$destination"
    if [[ ! -s "${WORK_DIR}/downloads/$archive" ]]; then
        log "Downloading $archive"
        curl --fail --location --retry 3 --output "${WORK_DIR}/downloads/${archive}.part" "$url"
        mv "${WORK_DIR}/downloads/${archive}.part" "${WORK_DIR}/downloads/$archive"
    fi
    tar -xf "${WORK_DIR}/downloads/$archive" --strip-components=1 -C "$destination"
}

check_toolchain() {
    local gcc="${CROSS_COMPILE}gcc" objcopy="${CROSS_COMPILE}objcopy"
    need_command "$gcc"
    need_command "$objcopy"
    local probe object
    probe="$(mktemp "${TMPDIR:-/tmp}/rv64-toolchain-check.XXXXXX.c")"
    object="${probe%.c}.o"
    printf 'int rv64_toolchain_probe(void) { return 0; }\n' > "$probe"
    if ! "$gcc" -march="$MARCH" -mabi="$ABI" -c "$probe" -o "$object"; then
        rm -f "$probe" "$object"
        die "Toolchain rejected -march=$MARCH -mabi=$ABI"
    fi
    rm -f "$probe" "$object"
    log "Cross compiler accepted $MARCH / $ABI"
}

configure_kernel() {
    log "Configuring Linux ${LINUX_VERSION} for RV64"
    make -C "$LINUX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
    "$LINUX_DIR/scripts/config" --file "$LINUX_DIR/.config" \
        --enable 64BIT \
        --enable ARCH_RV64I \
        --disable ARCH_RV32I \
        --enable NONPORTABLE \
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
        --enable SERIAL_EARLYCON
    make -C "$LINUX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" olddefconfig
    grep -q '^CONFIG_64BIT=y$' "$LINUX_DIR/.config" || die "Kernel config did not enable CONFIG_64BIT"
    grep -q '^CONFIG_ARCH_RV64I=y$' "$LINUX_DIR/.config" || die "Kernel config did not enable CONFIG_ARCH_RV64I"
    grep -q '^CONFIG_BLK_DEV_INITRD=y$' "$LINUX_DIR/.config" || die "Kernel config did not enable initrd support"
    grep -q '^CONFIG_SERIAL_8250_CONSOLE=y$' "$LINUX_DIR/.config" || die "Kernel config did not enable 8250 console"
}

build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}

build_busybox() {
    log "Configuring static BusyBox ${BUSYBOX_VERSION}"
    make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
    if grep -q '^# CONFIG_STATIC is not set
    log "Building BusyBox"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}

create_initramfs() {
    log "Creating initramfs"
    rm -rf "$ROOTFS_DIR"
    mkdir -p "$ROOTFS_DIR"/{bin,sbin,etc,proc,sys,dev,root,tmp}
    chmod 1777 "$ROOTFS_DIR/tmp"
    make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" CONFIG_PREFIX="$ROOTFS_DIR" install
    [[ -x "$ROOTFS_DIR/bin/busybox" ]] || die "BusyBox install did not produce bin/busybox"

    cat > "$ROOTFS_DIR/init" <<'INIT_EOF'
#!/bin/sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mount -t proc proc /proc 2>/dev/null || true
mount -t sysfs sysfs /sys 2>/dev/null || true
echo
echo "RV64 Linux initramfs is running."
echo "Type 'help' for available BusyBox commands."
echo
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"

    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    {
        printf '%s' 'var RV64LinuxKernelBase64 = "'
        base64 "$OUTPUT_DIR/Image" | tr -d '\n'
        printf '%s\n' '";'
        printf '%s' 'var RV64LinuxInitrdBase64 = "'
        base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
        printf '%s\n' '";'
    } > "$OUTPUT_DIR/images-base64.js"
    cat > "$OUTPUT_DIR/build-info.txt" <<INFO_EOF
Linux version: ${LINUX_VERSION}
BusyBox version: ${BUSYBOX_VERSION}
Architecture: RV64IMAC
-march: ${MARCH}
-mabi: ${ABI}
Kernel image: Image
Initramfs: initramfs.cpio.gz
Kernel load address: 0x80200000
Initramfs placement: selected by RV64LinuxImage within 128 MiB RAM
INFO_EOF
}

main() {
    [[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || die "JOBS must be a positive integer"
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp chmod rm mkdir bc bison flex perl python3 base64; do need_command "$cmd"; done
    check_toolchain
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_URL" "$LINUX_ARCHIVE" "$LINUX_DIR"
    download_and_extract "$BUSYBOX_URL" "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR"
    configure_kernel
    build_kernel
    build_busybox
    create_initramfs
    write_wrappers
    log "Build completed"
    log "Kernel: $OUTPUT_DIR/Image"
    log "Initramfs: $OUTPUT_DIR/initramfs.cpio.gz"
    log "GraalJS wrapper: $OUTPUT_DIR/images-base64.js"
}
main "$@"
 "$BUSYBOX_DIR/.config"; then
        sed -i 's/^# CONFIG_STATIC is not set$/CONFIG_STATIC=y/' "$BUSYBOX_DIR/.config"
    elif grep -q '^CONFIG_STATIC=n
    log "Building BusyBox"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}

create_initramfs() {
    log "Creating initramfs"
    rm -rf "$ROOTFS_DIR"
    mkdir -p "$ROOTFS_DIR"/{bin,sbin,etc,proc,sys,dev,root,tmp}
    chmod 1777 "$ROOTFS_DIR/tmp"
    make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" CONFIG_PREFIX="$ROOTFS_DIR" install
    [[ -x "$ROOTFS_DIR/bin/busybox" ]] || die "BusyBox install did not produce bin/busybox"

    cat > "$ROOTFS_DIR/init" <<'INIT_EOF'
#!/bin/sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mount -t proc proc /proc 2>/dev/null || true
mount -t sysfs sysfs /sys 2>/dev/null || true
echo
echo "RV64 Linux initramfs is running."
echo "Type 'help' for available BusyBox commands."
echo
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"

    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    {
        printf '%s' 'var RV64LinuxKernelBase64 = "'
        base64 "$OUTPUT_DIR/Image" | tr -d '\n'
        printf '%s\n' '";'
        printf '%s' 'var RV64LinuxInitrdBase64 = "'
        base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
        printf '%s\n' '";'
    } > "$OUTPUT_DIR/images-base64.js"
    cat > "$OUTPUT_DIR/build-info.txt" <<INFO_EOF
Linux version: ${LINUX_VERSION}
BusyBox version: ${BUSYBOX_VERSION}
Architecture: RV64IMAC
-march: ${MARCH}
-mabi: ${ABI}
Kernel image: Image
Initramfs: initramfs.cpio.gz
Kernel load address: 0x80200000
Initramfs placement: selected by RV64LinuxImage within 128 MiB RAM
INFO_EOF
}

main() {
    [[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || die "JOBS must be a positive integer"
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp chmod rm mkdir bc bison flex perl python3 base64; do need_command "$cmd"; done
    check_toolchain
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_URL" "$LINUX_ARCHIVE" "$LINUX_DIR"
    download_and_extract "$BUSYBOX_URL" "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR"
    configure_kernel
    build_kernel
    build_busybox
    create_initramfs
    write_wrappers
    log "Build completed"
    log "Kernel: $OUTPUT_DIR/Image"
    log "Initramfs: $OUTPUT_DIR/initramfs.cpio.gz"
    log "GraalJS wrapper: $OUTPUT_DIR/images-base64.js"
}
main "$@"
 "$BUSYBOX_DIR/.config"; then
        sed -i 's/^CONFIG_STATIC=n$/CONFIG_STATIC=y/' "$BUSYBOX_DIR/.config"
    elif ! grep -q '^CONFIG_STATIC=y
    log "Building BusyBox"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}

create_initramfs() {
    log "Creating initramfs"
    rm -rf "$ROOTFS_DIR"
    mkdir -p "$ROOTFS_DIR"/{bin,sbin,etc,proc,sys,dev,root,tmp}
    chmod 1777 "$ROOTFS_DIR/tmp"
    make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" CONFIG_PREFIX="$ROOTFS_DIR" install
    [[ -x "$ROOTFS_DIR/bin/busybox" ]] || die "BusyBox install did not produce bin/busybox"

    cat > "$ROOTFS_DIR/init" <<'INIT_EOF'
#!/bin/sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mount -t proc proc /proc 2>/dev/null || true
mount -t sysfs sysfs /sys 2>/dev/null || true
echo
echo "RV64 Linux initramfs is running."
echo "Type 'help' for available BusyBox commands."
echo
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"

    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    {
        printf '%s' 'var RV64LinuxKernelBase64 = "'
        base64 "$OUTPUT_DIR/Image" | tr -d '\n'
        printf '%s\n' '";'
        printf '%s' 'var RV64LinuxInitrdBase64 = "'
        base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
        printf '%s\n' '";'
    } > "$OUTPUT_DIR/images-base64.js"
    cat > "$OUTPUT_DIR/build-info.txt" <<INFO_EOF
Linux version: ${LINUX_VERSION}
BusyBox version: ${BUSYBOX_VERSION}
Architecture: RV64IMAC
-march: ${MARCH}
-mabi: ${ABI}
Kernel image: Image
Initramfs: initramfs.cpio.gz
Kernel load address: 0x80200000
Initramfs placement: selected by RV64LinuxImage within 128 MiB RAM
INFO_EOF
}

main() {
    [[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || die "JOBS must be a positive integer"
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp chmod rm mkdir bc bison flex perl python3 base64; do need_command "$cmd"; done
    check_toolchain
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_URL" "$LINUX_ARCHIVE" "$LINUX_DIR"
    download_and_extract "$BUSYBOX_URL" "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR"
    configure_kernel
    build_kernel
    build_busybox
    create_initramfs
    write_wrappers
    log "Build completed"
    log "Kernel: $OUTPUT_DIR/Image"
    log "Initramfs: $OUTPUT_DIR/initramfs.cpio.gz"
    log "GraalJS wrapper: $OUTPUT_DIR/images-base64.js"
}
main "$@"
 "$BUSYBOX_DIR/.config"; then
        printf '\\nCONFIG_STATIC=y\\n' >> "$BUSYBOX_DIR/.config"
    fi
    make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
    grep -q '^CONFIG_STATIC=y
    log "Building BusyBox"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}

create_initramfs() {
    log "Creating initramfs"
    rm -rf "$ROOTFS_DIR"
    mkdir -p "$ROOTFS_DIR"/{bin,sbin,etc,proc,sys,dev,root,tmp}
    chmod 1777 "$ROOTFS_DIR/tmp"
    make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" CONFIG_PREFIX="$ROOTFS_DIR" install
    [[ -x "$ROOTFS_DIR/bin/busybox" ]] || die "BusyBox install did not produce bin/busybox"

    cat > "$ROOTFS_DIR/init" <<'INIT_EOF'
#!/bin/sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mount -t proc proc /proc 2>/dev/null || true
mount -t sysfs sysfs /sys 2>/dev/null || true
echo
echo "RV64 Linux initramfs is running."
echo "Type 'help' for available BusyBox commands."
echo
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"

    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    {
        printf '%s' 'var RV64LinuxKernelBase64 = "'
        base64 "$OUTPUT_DIR/Image" | tr -d '\n'
        printf '%s\n' '";'
        printf '%s' 'var RV64LinuxInitrdBase64 = "'
        base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
        printf '%s\n' '";'
    } > "$OUTPUT_DIR/images-base64.js"
    cat > "$OUTPUT_DIR/build-info.txt" <<INFO_EOF
Linux version: ${LINUX_VERSION}
BusyBox version: ${BUSYBOX_VERSION}
Architecture: RV64IMAC
-march: ${MARCH}
-mabi: ${ABI}
Kernel image: Image
Initramfs: initramfs.cpio.gz
Kernel load address: 0x80200000
Initramfs placement: selected by RV64LinuxImage within 128 MiB RAM
INFO_EOF
}

main() {
    [[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || die "JOBS must be a positive integer"
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp chmod rm mkdir bc bison flex perl python3 base64; do need_command "$cmd"; done
    check_toolchain
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_URL" "$LINUX_ARCHIVE" "$LINUX_DIR"
    download_and_extract "$BUSYBOX_URL" "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR"
    configure_kernel
    build_kernel
    build_busybox
    create_initramfs
    write_wrappers
    log "Build completed"
    log "Kernel: $OUTPUT_DIR/Image"
    log "Initramfs: $OUTPUT_DIR/initramfs.cpio.gz"
    log "GraalJS wrapper: $OUTPUT_DIR/images-base64.js"
}
main "$@"
 "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
    log "Building BusyBox"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}

create_initramfs() {
    log "Creating initramfs"
    rm -rf "$ROOTFS_DIR"
    mkdir -p "$ROOTFS_DIR"/{bin,sbin,etc,proc,sys,dev,root,tmp}
    chmod 1777 "$ROOTFS_DIR/tmp"
    make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" CONFIG_PREFIX="$ROOTFS_DIR" install
    [[ -x "$ROOTFS_DIR/bin/busybox" ]] || die "BusyBox install did not produce bin/busybox"

    cat > "$ROOTFS_DIR/init" <<'INIT_EOF'
#!/bin/sh
export PATH=/bin:/sbin:/usr/bin:/usr/sbin
mount -t devtmpfs devtmpfs /dev 2>/dev/null || true
mount -t proc proc /proc 2>/dev/null || true
mount -t sysfs sysfs /sys 2>/dev/null || true
echo
echo "RV64 Linux initramfs is running."
echo "Type 'help' for available BusyBox commands."
echo
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"

    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    {
        printf '%s' 'var RV64LinuxKernelBase64 = "'
        base64 "$OUTPUT_DIR/Image" | tr -d '\n'
        printf '%s\n' '";'
        printf '%s' 'var RV64LinuxInitrdBase64 = "'
        base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
        printf '%s\n' '";'
    } > "$OUTPUT_DIR/images-base64.js"
    cat > "$OUTPUT_DIR/build-info.txt" <<INFO_EOF
Linux version: ${LINUX_VERSION}
BusyBox version: ${BUSYBOX_VERSION}
Architecture: RV64IMAC
-march: ${MARCH}
-mabi: ${ABI}
Kernel image: Image
Initramfs: initramfs.cpio.gz
Kernel load address: 0x80200000
Initramfs placement: selected by RV64LinuxImage within 128 MiB RAM
INFO_EOF
}

main() {
    [[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || die "JOBS must be a positive integer"
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp chmod rm mkdir bc bison flex perl python3 base64; do need_command "$cmd"; done
    check_toolchain
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_URL" "$LINUX_ARCHIVE" "$LINUX_DIR"
    download_and_extract "$BUSYBOX_URL" "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR"
    configure_kernel
    build_kernel
    build_busybox
    create_initramfs
    write_wrappers
    log "Build completed"
    log "Kernel: $OUTPUT_DIR/Image"
    log "Initramfs: $OUTPUT_DIR/initramfs.cpio.gz"
    log "GraalJS wrapper: $OUTPUT_DIR/images-base64.js"
}
main "$@"
