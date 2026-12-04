# RISC-V VM for Rhino

Pure JavaScript RISC-V machine intended to run in Rhino. The host runtime is
provided separately; this repository contains the emulator and boot support,
not a filesystem or process launcher.

## Module load order

Load these scripts in the listed order from the Rhino host:

1. `src/rv32.js`
2. `src/rv32-privileged.js`
3. `src/platform.js`
4. `src/sv32.js`
5. `src/fdt.js`
6. `src/sbi.js`
7. `src/linux-machine.js`

The emulator modules use ES5 syntax and do not require Node.js, Java interop,
CommonJS, or third-party libraries. The optional Rhino host launcher uses
Java interop only to read the guest binary files from the host filesystem.

## Build a matching Linux image

A Linux-host build script is provided at `tools/build-rv32-linux.sh`. It
downloads Linux 6.12.1 and BusyBox 1.36.1, builds an RV32 kernel and static
BusyBox, and creates an initramfs with `/init`.

The build host needs Bash, curl, tar, make, a C/C++ build environment, bc,
bison, flex, perl, Python 3, mknod, openssl development headers, libelf
development headers, cpio, gzip, xz-utils, and permission to create the `/dev/console` and `/dev/null`
device nodes inside the initramfs staging directory.

A Linux-targeting RISC-V cross toolchain is required. It must support
`-march=rv32ima_zicsr_zifencei -mabi=ilp32` and provide a static C library
for BusyBox. For example, a matching riscv-gnu-toolchain build can be
configured for RV32IMA/ILP32. The script's default prefix is
`riscv64-unknown-linux-gnu-`; override it when your toolchain uses another
prefix.

Example:

```sh
CROSS_COMPILE=riscv64-unknown-linux-gnu- \
  ./tools/build-rv32-linux.sh
```

The output files are written to `dist/rv32-linux/`:

- `Image` — uncompressed Linux kernel image
- `initramfs.cpio.gz` — BusyBox-based initial filesystem
- `build-info.txt` — versions and expected VM load addresses

The build workspace is `.build-rv32-linux/`. Set `WORK_DIR`, `OUTPUT_DIR`,
`JOBS`, `CROSS_COMPILE`, `MARCH`, `ABI`, `LINUX_VERSION`, or
`BUSYBOX_VERSION` to override defaults. The script builds artifacts only;
it does not run or validate the guest Linux image. Linux boot compatibility
with this VM remains unverified until the generated images are supplied to
the Rhino host runtime and booted there.

## Create a Linux machine

```javascript
var machine = RV32LinuxMachine.create({
    ramBase: 0x80000000,
    ramSize: 128 * 1024 * 1024,
    clockHz: 10000000,
    onOutput: function (character) {
        // Forward guest serial output to the host terminal.
    }
});

// kernelBytes and initrdBytes are byte arrays supplied by the host runtime.
var boot = machine.prepare(kernelBytes, initrdBytes, {
    bootargs: "console=ttyS0 earlycon=sbi rdinit=/init"
});

// Start the interpreter. Choose a sufficiently large instruction budget.
// Optional: feed characters into the guest 16550 UART.
machine.pushConsoleInput("help\n");

var result = machine.run(100000000);
```

The default layout is:

| Region | Address |
|---|---:|
| RAM | `0x80000000` - `0x87ffffff` (128 MiB) |
| Kernel load/entry | `0x80400000` |
| Initrd | `0x84000000` |
| DTB | `0x87fe0000` |
| CLINT | `0x02000000` |
| PLIC | `0x0c000000` |
| 16550 UART | `0x10000000` |

RAM is allocated in 4 KiB pages on demand, so constructing a 128 MiB address
space does not eagerly allocate 128 MiB of JavaScript array entries.


## Load and start a Linux guest

After building the matching RV32 Linux artifacts, the Rhino host launcher can
read the binary files and pass them to the machine. The filesystem bridge is
kept in the host-side script; the emulator modules remain JavaScript.

First verify the image placement and S-mode handoff using synthetic data:

Windows:

```bat
tools\\run-rhino.bat tests\\linux-boot-prepare-smoke.js
```

Linux:

```sh
bash tools/run-rhino.sh tests/linux-boot-prepare-smoke.js
```

To load the actual build output and execute a bounded number of guest
instructions (default: 100,000):

Windows:

```bat
tools\\run-rhino.bat tools\\boot-linux.js
```

Linux:

```sh
bash tools/run-rhino.sh tools/boot-linux.js
```

Optional arguments override the kernel path, initramfs path, and instruction
budget, in that order:

```bat
tools\\run-rhino.bat tools\\boot-linux.js dist\\rv32-linux\\Image dist\\rv32-linux\\initramfs.cpio.gz 1000000
```

The launcher reports the loaded ranges, DTB address, initial S-mode handoff
registers, serial output, and final VM status. The instruction budget is a
limit, not a boot-success criterion. Linux is only confirmed to have booted
when its serial output demonstrates successful kernel initialization and
userspace startup (for example, the init process reaches its shell or
configured /init output). A bounded run that ends without this evidence is
inconclusive and may simply need more instructions or further VM/device fixes.

## Current architecture coverage

- RV32I integer, branch, jump, load/store and fence instructions
- RV32M multiply/divide/remainder instructions
- RV32A LR/SC and AMO word operations for the single-hart machine
- Machine and supervisor CSR state, counter access controls, ECALL, MRET, SRET, WFI and SFENCE.VMA
- Sv32 two-level page tables, superpages, access permissions, MPRV/SUM/MXR and A/D updates
- CLINT timer/software interrupt registers
- PLIC M-mode and S-mode contexts
- 16550-compatible transmit/receive path, FIFO controls, line-status/RX/TX interrupt signaling and SBI console output
- RISC-V ELF32 PT_LOAD loader for auxiliary bare-metal/firmware images
- SBI BASE, TIME, IPI, RFENCE and SRST calls, legacy timer/console/shutdown compatibility, and supervisor timer delivery through the M-mode firmware shim
- FDT/DTB generation, kernel/initrd placement and S-mode entry setup

## Important limitations

This is an implementation target, not a claim of verified Linux compatibility. The boot path expects a little-endian, uncompressed RV32 Linux `Image` built for RV32IMA + Zicntr + Zicsr + Zifencei (without compressed instructions or floating point), plus an initramfs containing `/init`.
The interpreter still needs end-to-end validation against a matching RV32 Linux
kernel and initramfs. In particular, instruction/CSR corner cases, interrupt timing, UART receive
behavior, PLIC source behavior, SBI conformance, and platform-specific Linux
driver expectations still require end-to-end validation.

The current target is single-hart RV32IMA and has no virtio block device, FPU,
or PMP enforcement. Use an initramfs with an `/init` program for the initial
Linux boot target. Supply an uncompressed RISC-V Linux `Image` and initramfs
bytes from the host runtime; this project deliberately does not implement
filesystem access or kernel decompression. ELF32 fixed-address loading is
available separately for firmware and bare-metal images.


## Rhino runtime environment

The repository includes launchers that provision a pinned Rhino runtime locally.
Java 17 or newer and an internet connection are required on first launch.
The launcher downloads the official `org.mozilla:rhino-all` distribution from
Maven Central into `.runtime/rhino/`; the downloaded JAR is not committed.

The default runtime is Rhino 1.9.2. Override it by setting `RHINO_VERSION`
before running the Linux launcher, or by setting the same variable in the
Windows environment.

Linux:

```sh
bash tools/run-rhino.sh
bash tools/run-rhino.sh tests/rv32-smoke.js
```

Windows:

```bat
tools\\run-rhino.bat
tools\\run-rhino.bat tests\\rv32-smoke.js
```

With no script argument, the launcher opens the interactive Rhino shell.
With a script argument, it executes that script from the repository root.
The runtime directory is ignored by Git and can be safely recreated by
deleting `.runtime/rhino/`.

## Verify the Linux machine assembly

After the runtime smoke test, run the integration smoke test:

Linux:

```sh
bash tools/run-rhino.sh tests/linux-machine-init-smoke.js
```

Windows:

```bat
tools\\run-rhino.bat tests\\linux-machine-init-smoke.js
```

This test loads all seven VM modules, creates the integrated Linux machine,
checks its initial CPU/platform state, verifies RAM access, and checks the
generated device-tree blob (DTB) header. It does not load or execute a Linux
kernel; guest boot validation remains a separate step.

