# RISC-V VM for Rhino

Pure JavaScript RV32 virtual machine. The emulator core is runtime-neutral ES5
JavaScript and can be executed by the retained Rhino reference runtime or the
GraalJS runtime.

## Module load order

Load these scripts in the listed order from either JavaScript host:

1. \`src/rv32.js\`
2. \`src/rv32-privileged.js\`
3. \`src/platform.js\`
4. \`src/sv32.js\`
5. \`src/fdt.js\`
6. \`src/sbi.js\`
7. \`src/linux-machine.js\`

The emulator modules do not require Node.js, Java interop, CommonJS, or
third-party libraries. Host-specific services are kept in the launchers.

## Build a matching Linux image

A Linux-host build script is provided at \`tools/build-rv32-linux.sh\`. It
downloads Linux 6.12.1 and BusyBox 1.36.1, builds an RV32 kernel and static
BusyBox, and creates an initramfs with \`/init\`.

The build host needs Bash, curl, tar, make, a C/C++ build environment, bc,
bison, flex, perl, Python 3, mknod, openssl development headers, libelf
development headers, cpio, gzip, xz-utils, and permission to create the
\`/dev/console\` and \`/dev/null\` device nodes inside the initramfs staging
directory.

A Linux-targeting RISC-V cross toolchain is required. It must support
\`-march=rv32ima_zicsr_zifencei -mabi=ilp32\` and provide a static C library
for BusyBox. For example, a matching riscv-gnu-toolchain build can be
configured for RV32IMA/ILP32. The script's default prefix is
\`riscv64-unknown-linux-gnu-\`; override it when your toolchain uses another
prefix.

Example:

\`\`\`sh
CROSS_COMPILE=riscv64-unknown-linux-gnu- \\
  ./tools/build-rv32-linux.sh
\`\`\`

The output files are written to \`dist/rv32-linux/\`:

- \`Image\` — uncompressed Linux kernel image
- \`initramfs.cpio.gz\` — BusyBox-based initial filesystem
- \`build-info.txt\` — versions and expected VM load addresses

The build workspace is \`.build-rv32-linux/\`. Set \`WORK_DIR\`, \`OUTPUT_DIR\`,
\`JOBS\`, \`CROSS_COMPILE\`, \`MARCH\`, \`ABI\`, \`LINUX_VERSION\`, or
\`BUSYBOX_VERSION\` to override defaults. The script builds artifacts only;
it does not run or validate the guest Linux image.

## Create a Linux machine

\`\`\`javascript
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
\`\`\`

The default layout is:

| Region | Address |
|---|---:|
| RAM | \`0x80000000\` - \`0x87ffffff\` (128 MiB) |
| Kernel load/entry | \`0x80400000\` |
| Initrd | \`0x84000000\` |
| DTB | \`0x87fe0000\` |
| CLINT | \`0x02000000\` |
| PLIC | \`0x0c000000\` |
| 16550 UART | \`0x10000000\` |

RAM is allocated in 4 KiB pages on demand, so constructing a 128 MiB address
space does not eagerly allocate 128 MiB of JavaScript array entries.

## GraalJS runtime environment

GraalJS is the selected runtime migration. The JavaScript VM modules remain
unchanged; the Java host is limited to script loading, command-line arguments,
terminal output, monotonic timing, and binary file reads.

The pinned runtime is GraalJS Community 23.1.2 with Polyglot API 23.1.2.
This version line is selected for compatibility with the project's Java 21
baseline. The host launcher uses the Polyglot \`Context\` API and restricts
Java host access: guest scripts cannot look up arbitrary Java classes or
perform unrestricted host I/O.

Requirements:

- JDK 21 or newer
- Maven 3.8 or newer
- Internet access for the first dependency resolution

The Maven build downloads runtime dependencies into the ignored
\`target/graaljs/lib/\` directory and compiles \`tools/GraalJsRunner.java\`.
No GraalJS binaries are committed to the repository.

Linux:

\`\`\`sh
bash tools/run-graaljs.sh
bash tools/run-graaljs.sh tests/rv32-smoke.js
bash tools/run-graaljs.sh tools/boot-linux.js
\`\`\`

Windows:

\`\`\`bat
tools\\run-graaljs.bat
tools\\run-graaljs.bat tests\\rv32-smoke.js
tools\\run-graaljs.bat tools\\boot-linux.js
\`\`\`

With no script argument, the Java host opens a basic interactive GraalJS
prompt. With a script argument, it runs that script from the repository root.
The GraalJS launcher exposes \`load()\`, \`print()\`, and the top-level
\`arguments\` array for compatibility with the existing scripts. The
\`boot-linux.js\` host boundary uses the restricted \`host\` bridge under
GraalJS and retains its Rhino Java-interop fallback.

## Smoke and integration tests

Run the existing smoke/integration suite on both runtimes with one command.

Linux:

\`\`\`sh
bash tools/test-runtimes.sh
\`\`\`

Windows:

\`\`\`bat
tools\\test-runtimes.bat
\`\`\`

The suite runs:

- \`tests/rv32-smoke.js\`
- \`tests/linux-boot-prepare-smoke.js\`
- \`tests/linux-machine-init-smoke.js\`

The tests use identical inputs under Rhino and GraalJS. A successful smoke
suite checks instruction execution, privileged state, Sv32 behavior, Linux
image placement, S-mode handoff, machine assembly, and DTB generation. It does
not boot the full Linux kernel; that remains a separate validation step.

## Load and start a Linux guest

After building the matching RV32 Linux artifacts, either host launcher can
read the binary files and pass them to the machine. The filesystem bridge is
kept in the host-side script; the emulator modules remain JavaScript.

To load the actual build output and execute a bounded number of guest
instructions (default: 100,000):

GraalJS:

\`\`\`sh
bash tools/run-graaljs.sh tools/boot-linux.js
\`\`\`

Rhino reference runtime:

\`\`\`sh
bash tools/run-rhino.sh tools/boot-linux.js
\`\`\`

Optional arguments override the kernel path, initramfs path, and instruction
budget, in that order:

\`\`\`sh
bash tools/run-graaljs.sh tools/boot-linux.js \\
  dist/rv32-linux/Image dist/rv32-linux/initramfs.cpio.gz 1000000
\`\`\`

The launcher reports the loaded ranges, DTB address, initial S-mode handoff
registers, serial output, and final VM status. The instruction budget is a
limit, not a boot-success criterion. Linux is only confirmed to have booted
when its serial output demonstrates successful kernel initialization and
userspace startup (for example, the init process reaches its shell prompt).

## Rhino reference runtime

The original Rhino launcher is retained as a reference implementation for
compatibility and performance comparisons. Java 17 or newer and an internet
connection are required on first launch. It downloads the official
\`org.mozilla:rhino-all\` distribution from Maven Central into
\`.runtime/rhino/\`; the downloaded JAR is not committed.

The default runtime is Rhino 1.9.2. Override it by setting \`RHINO_VERSION\`
before running the Linux launcher, or by setting the same variable in the
Windows environment.

Linux:

\`\`\`sh
bash tools/run-rhino.sh
bash tools/run-rhino.sh tests/rv32-smoke.js
\`\`\`

Windows:

\`\`\`bat
tools\\run-rhino.bat
tools\\run-rhino.bat tests\\rv32-smoke.js
\`\`\`

The Rhino runtime directory is ignored by Git and can be safely recreated by
deleting \`.runtime/rhino/\`.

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

This is an implementation target, not a claim that all guest operating systems
or devices are fully compatible. The current target is single-hart RV32IMA and
has no virtio block device, FPU, or PMP enforcement. Use an initramfs with an
\`/init\` program for the initial Linux boot target. Supply an uncompressed
RISC-V Linux \`Image\` and initramfs bytes from the host runtime; this project
deliberately does not implement filesystem access or kernel decompression.
ELF32 fixed-address loading is available separately.
