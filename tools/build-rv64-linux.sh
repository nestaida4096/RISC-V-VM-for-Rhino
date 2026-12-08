#!/usr/bin/env bash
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
BUSYBOX_URLS=(
    "https://busybox.net/downloads/${BUSYBOX_ARCHIVE}"
    "https://sources.buildroot.net/busybox/${BUSYBOX_ARCHIVE}"
)
BUSYBOX_SHA256="b8cc24c9574d809e7279c3be349795c5d5ceb6fdf19ca709f80cde50e47de314"
KERNEL_CONFIG_REVISION="rv64-linux-minimal-initramfs-v2"
BUSYBOX_CONFIG_REVISION="rv64-busybox-config-v1"
LINUX_DIR="${WORK_DIR}/linux-${LINUX_VERSION}"
BUSYBOX_DIR="${WORK_DIR}/busybox-${BUSYBOX_VERSION}"
ROOTFS_DIR="${WORK_DIR}/rootfs"

log() { printf '[rv64-linux] %s\n' "$*"; }
die() { printf '[rv64-linux] ERROR: %s\n' "$*" >&2; exit 1; }
need_command() { command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"; }


download_and_extract() {
    local archive="$1" destination="$2" expected_sha256="$3"
    shift 3
    local archive_path="${WORK_DIR}/downloads/$archive"
    if [[ -f "$destination/Makefile" ]]; then
        log "Using existing source tree: $destination"
        return
    fi
    rm -rf "$destination"
    mkdir -p "${WORK_DIR}/downloads" "$destination"

    if [[ -s "$archive_path" && -n "$expected_sha256" ]]; then
        local cached_sha
        cached_sha="$(sha256sum "$archive_path" | cut -d ' ' -f 1)"
        if [[ "$cached_sha" != "$expected_sha256" ]]; then
            log "Cached archive checksum mismatch; discarding $archive"
            rm -f "$archive_path"
        fi
    fi

    if [[ ! -s "$archive_path" ]]; then
        local url downloaded=0
        for url in "$@"; do
            log "Downloading $archive from $url"
            rm -f "${archive_path}.part"
            if curl --fail --location --retry 2 --retry-all-errors \
                --connect-timeout 20 --max-time 300 \
                --output "${archive_path}.part" "$url"; then
                if [[ -n "$expected_sha256" ]]; then
                    local actual_sha
                    actual_sha="$(sha256sum "${archive_path}.part" | cut -d ' ' -f 1)"
                    if [[ "$actual_sha" != "$expected_sha256" ]]; then
                        log "Checksum mismatch from $url"
                        rm -f "${archive_path}.part"
                        continue
                    fi
                fi
                mv "${archive_path}.part" "$archive_path"
                downloaded=1
                break
            fi
            log "Download failed from $url"
        done
        rm -f "${archive_path}.part"
        [[ "$downloaded" -eq 1 ]] || die "Unable to download a verified copy of $archive"
    fi

    if [[ -n "$expected_sha256" ]]; then
        local actual_sha
        actual_sha="$(sha256sum "$archive_path" | cut -d ' ' -f 1)"
        [[ "$actual_sha" == "$expected_sha256" ]] || die "SHA-256 verification failed for $archive"
    fi
    tar -xf "$archive_path" --strip-components=1 -C "$destination"
    [[ -f "$destination/Makefile" ]] || die "Source archive did not produce a Makefile: $archive"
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
    local gcc_version fingerprint stamp="${WORK_DIR}/.kernel-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${LINUX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${KERNEL_CONFIG_REVISION}"
    if [[ -s "$LINUX_DIR/.config" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Kernel configuration unchanged; reusing .config"
        return
    fi
    if [[ -s "$LINUX_DIR/.config" ]]; then
        log "Kernel build configuration/toolchain changed; cleaning generated objects"
        make -C "$LINUX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
    fi
    log "Configuring Linux ${LINUX_VERSION} for RV64"
    make -C "$LINUX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
    "$LINUX_DIR/scripts/config" --file "$LINUX_DIR/.config" \
        --enable 64BIT --enable ARCH_RV64I --disable ARCH_RV32I \
        --enable NONPORTABLE --enable MMU --disable SMP \
        --enable BLK_DEV_INITRD --enable RD_GZIP --enable PRINTK \
        --enable SERIAL_8250 --enable SERIAL_8250_CONSOLE \
        --set-val SERIAL_8250_NR_UARTS 1 --set-val SERIAL_8250_RUNTIME_UARTS 1 \
        --enable PROC_FS --enable SYSFS --enable DEVTMPFS --enable DEVTMPFS_MOUNT \
        --enable BINFMT_ELF --enable SERIAL_EARLYCON \
        --disable ACPI --disable IOMMU_SUPPORT \
        --disable INPUT --disable HID --disable USB \
        --disable SOUND --disable MEDIA_SUPPORT --disable DRM --disable FB \
        --disable NET --disable WIRELESS --disable BT \
        --disable MMC --disable ATA --disable SCSI --disable MD \
        --enable BLOCK --enable VIRTIO --enable VIRTIO_PCI --enable VIRTIO_MMIO \
        --enable VIRTIO_BLK --enable ISO9660_FS
    make -C "$LINUX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" olddefconfig
    grep -q '^CONFIG_64BIT=y$' "$LINUX_DIR/.config" || die "CONFIG_64BIT was not enabled"
    grep -q '^CONFIG_ARCH_RV64I=y$' "$LINUX_DIR/.config" || die "CONFIG_ARCH_RV64I was not enabled"
    grep -q '^CONFIG_BLK_DEV_INITRD=y$' "$LINUX_DIR/.config" || die "Initrd support was not enabled"
    grep -q '^CONFIG_SERIAL_8250_CONSOLE=y    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "8250 console was not enabled"
    grep -q '^CONFIG_BLK_DEV_INITRD=y
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "Initrd support was not enabled"
    grep -q '^CONFIG_VIRTIO_BLK=y
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "VirtIO block support was not enabled"
    grep -q '^CONFIG_ISO9660_FS=y
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "ISO9660 support was not enabled"
    for disabled_option in ACPI IOMMU_SUPPORT INPUT HID USB SOUND MEDIA_SUPPORT DRM FB NET WIRELESS BT MMC ATA SCSI MD; do
        if grep -q "^CONFIG_${disabled_option}=y$" "$LINUX_DIR/.config"; then
            die "Unneeded device stack remained enabled: CONFIG_${disabled_option}"
        fi
    done
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "8250 console was not enabled"
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "8250 console was not enabled"
    grep -q '^CONFIG_BLK_DEV_INITRD=y
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "Initrd support was not enabled"
    grep -q '^CONFIG_VIRTIO_BLK=y
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "VirtIO block support was not enabled"
    grep -q '^CONFIG_ISO9660_FS=y
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
 "$LINUX_DIR/.config" || die "ISO9660 support was not enabled"
    for disabled_option in ACPI IOMMU_SUPPORT INPUT HID USB SOUND MEDIA_SUPPORT DRM FB NET WIRELESS BT MMC ATA SCSI MD; do
        if grep -q "^CONFIG_${disabled_option}=y$" "$LINUX_DIR/.config"; then
            die "Unneeded device stack remained enabled: CONFIG_${disabled_option}"
        fi
    done
    printf '%s' "$fingerprint" > "$stamp"
}
build_kernel() {
    log "Building Linux ${LINUX_VERSION}"
    make -C "$LINUX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" Image
    [[ -s "$LINUX_DIR/arch/riscv/boot/Image" ]] || die "Kernel Image was not produced"
}



build_busybox() {
    local gcc_version fingerprint stamp="${WORK_DIR}/.busybox-config-fingerprint"
    gcc_version="$("${CROSS_COMPILE}gcc" -dumpfullversion -dumpversion)"
    fingerprint="${BUSYBOX_VERSION}|${MARCH}|${ABI}|${gcc_version}|${BUSYBOX_CONFIG_REVISION}"
    if [[ ! -s "$BUSYBOX_DIR/.config" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        if [[ -s "$BUSYBOX_DIR/.config" ]]; then
            log "BusyBox build configuration/toolchain changed; cleaning generated objects"
            make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" clean
        fi
        log "Configuring static BusyBox ${BUSYBOX_VERSION}"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" defconfig
        # The minimal initramfs does not need the optional traffic-control applet.
        # BusyBox 1.36.1 tc.c is incompatible with the current cross libc kernel UAPI
        # headers (legacy CBQ definitions are no longer exposed).
        sed -i '/^# CONFIG_STATIC is not set$/d; /^CONFIG_STATIC=/d; /^# CONFIG_TC is not set$/d; /^CONFIG_TC=/d' "$BUSYBOX_DIR/.config"
        printf '%s\n' 'CONFIG_STATIC=y' '# CONFIG_TC is not set' >> "$BUSYBOX_DIR/.config"
        make -C "$BUSYBOX_DIR" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE" oldconfig </dev/null
        grep -q '^CONFIG_STATIC=y$' "$BUSYBOX_DIR/.config" || die "BusyBox static linking is unavailable"
        grep -q '^# CONFIG_TC is not set$' "$BUSYBOX_DIR/.config" || die "BusyBox tc applet was not disabled"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "BusyBox configuration unchanged; reusing .config"
    fi
    log "Building BusyBox (incremental)"
    make -C "$BUSYBOX_DIR" -j"$JOBS" ARCH=riscv CROSS_COMPILE="$CROSS_COMPILE"
}
create_initramfs() {
    local fingerprint stamp="${WORK_DIR}/.initramfs-fingerprint"
    [[ -x "$BUSYBOX_DIR/busybox" ]] || die "BusyBox binary is missing"
    fingerprint="$(sha256sum "$BUSYBOX_DIR/busybox" | cut -d ' ' -f 1)|rv64-initramfs-v2"
    if [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" && -f "$ROOTFS_DIR/init" && -f "$stamp" && "$(cat "$stamp")" == "$fingerprint" ]]; then
        log "Initramfs unchanged; reusing cached archive"
        return
    fi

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
# Give the diagnostic a unique indication that ash is waiting for guest input.
export PS1='RV64-INITRAMFS# '
exec /bin/sh
INIT_EOF
    chmod 0755 "$ROOTFS_DIR/init"
    [[ -e "$ROOTFS_DIR/dev/console" ]] || mknod -m 600 "$ROOTFS_DIR/dev/console" c 5 1
    [[ -e "$ROOTFS_DIR/dev/null" ]] || mknod -m 666 "$ROOTFS_DIR/dev/null" c 1 3
    mkdir -p "$OUTPUT_DIR"
    (cd "$ROOTFS_DIR" && find . -print0 | sort -z | cpio --null -o --format=newc --owner=0:0) |
        gzip -9 > "$OUTPUT_DIR/initramfs.cpio.gz"
    [[ -s "$OUTPUT_DIR/initramfs.cpio.gz" ]] || die "initramfs archive was not created"
    printf '%s' "$fingerprint" > "$stamp"
}

write_wrappers() {
    mkdir -p "$OUTPUT_DIR"
    if [[ ! -s "$OUTPUT_DIR/Image" ]] || ! cmp -s "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"; then
        cp "$LINUX_DIR/arch/riscv/boot/Image" "$OUTPUT_DIR/Image"
    fi

    local fingerprint stamp="${WORK_DIR}/.wrapper-fingerprint"
    fingerprint="$(sha256sum "$OUTPUT_DIR/Image" "$OUTPUT_DIR/initramfs.cpio.gz" | sha256sum | cut -d ' ' -f 1)"
    if [[ ! -s "$OUTPUT_DIR/images-base64.js" || ! -f "$stamp" || "$(cat "$stamp")" != "$fingerprint" ]]; then
        {
            printf '%s' 'var RV64LinuxKernelBase64 = "'
            base64 "$OUTPUT_DIR/Image" | tr -d '\n'
            printf '%s\n' '";'
            printf '%s' 'var RV64LinuxInitrdBase64 = "'
            base64 "$OUTPUT_DIR/initramfs.cpio.gz" | tr -d '\n'
            printf '%s\n' '";'
        } > "$OUTPUT_DIR/images-base64.js"
        printf '%s' "$fingerprint" > "$stamp"
    else
        log "Base64 image wrapper unchanged; reusing cached file"
    fi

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
    for cmd in curl tar make sed grep find sort cpio gzip mknod cp cmp chmod rm mkdir bc bison flex perl python3 base64 cut tr; do
        need_command "$cmd"
    done
    check_toolchain
    need_command sha256sum
    mkdir -p "$WORK_DIR/downloads" "$OUTPUT_DIR"
    download_and_extract "$LINUX_ARCHIVE" "$LINUX_DIR" "" "$LINUX_URL"
    download_and_extract "$BUSYBOX_ARCHIVE" "$BUSYBOX_DIR" "$BUSYBOX_SHA256" "${BUSYBOX_URLS[@]}"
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
