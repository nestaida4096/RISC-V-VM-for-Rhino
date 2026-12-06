# RISC-V VM for Rhino

Pure JavaScript RISC-V machine with an ES5-compatible core. The host runtime is
provided separately; this repository contains the emulator and boot support,
not a filesystem or process launcher. Current Linux boot and smoke-test
verification uses the GraalJS host runner; Rhino compatibility is a source-level
goal, not the test command used by this project workflow.

For a guided explanation of the project structure, Linux guest operation,
interactive serial I/O, measured performance, and current verification status,
see the [Japanese project overview](docs/PROJECT_OVERVIEW.ja.md).

The RV64 / ISO / firmware expansion is tracked in the
[RV64・UEFI implementation roadmap](docs/RV64-UEFI-ROADMAP.ja.md). The shared configuration model and RV32 adapter are implemented and Stage 1
smoke tests have passed. Stage 2 is in progress: an ES5 64-bit arithmetic layer
and an initial standalone RV64I interpreter are present, but privileged
execution, Sv39, ELF64, and RV64 Linux boot are not yet implemented. Stage 3–4
storage, ISO, and firmware backends are not yet implemented.

## Shared VM configuration model

Load `src/vm-config.js` independently to normalize and validate a common
configuration object for the planned RV32 / RV64 VM manager:

```javascript
load("src/vm-config.js");

var config = RVVMConfig.normalize({
    name: "Linux RV64",
    architecture: "riscv64",
    machine: "virt",
    cpu: { cores: 1, extensions: ["i", "m", "a", "zicsr", "zifencei"] },
    memory: { sizeMiB: 2048 },
    firmware: { mode: "opensbi" },
    storage: [{ type: "cdrom", path: "linux-rv64.iso", bootable: true }]
});
```

This model validates configuration data only. It does not instantiate an RV64
CPU, open ISO files, or provide the selected firmware/device backends.

Run its focused smoke test from the repository root with the configured GraalJS
host runner (the runner class and GraalJS JARs are supplied by the host setup,
not tracked in this repository):

```powershell
java -cp ".\target\classes;.\target\graaljs\lib\*" GraalJsRunner tests/vm-config-smoke.js
```

The runner registers the ES5 `load()` and `print()` host functions used by the
test. This command is for the Windows PowerShell classpath layout; adapt the
classpath separator and paths for other hosts.

## Module load order

Load these scripts in the listed order from the JavaScript host runtime:

1. `src/rv32.js`
2. `src/rv32-privileged.js`
3. `src/platform.js`
4. `src/sv32.js`
5. `src/fdt.js`
6. `src/sbi.js`
7. `src/linux-machine.js`

The code uses ES5 syntax and does not require Node.js, Java interop, CommonJS,
or third-party libraries.

## Initial RV64I interpreter

The initial RV64 core is separate from the RV32 core. Load `src/rv64-word.js`
then `src/rv64.js`:

```javascript
load("src/rv64-word.js");
load("src/rv64.js");
var vm = new RV64VM({ ramBase: 0x80000000, ramSize: 128 * 1024 * 1024 });
```

RV64 registers and PC use `{ hi, lo }` signed 32-bit pairs. The current core
implements a subset of RV64I integer operations, branches, loads/stores through
64 bits, and EBREAK for smoke tests. Its physical RAM bus is currently limited
to 32-bit addresses. Privileged CSR/trap/interrupt execution, Sv39, A/M
extensions, compressed instructions, ELF64 loading, and Linux boot are not
implemented yet.

Run the focused tests:

```powershell
java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/rv64-word-smoke.js
java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/rv64-smoke.js
```


## Instantiate the existing RV32 machine from shared configuration

Load the shared configuration model, then the RV32 Linux machine modules in
the order below, and finally the adapter:

1. `src/vm-config.js`
2. `src/rv32.js`
3. `src/rv32-privileged.js`
4. `src/platform.js`
5. `src/sv32.js`
6. `src/fdt.js`
7. `src/sbi.js`
8. `src/linux-machine.js`
9. `src/vm-config-rv32.js`

```javascript
var machine = RV32VMAdapter.createLinuxMachine({
    architecture: "rv32",
    memory: { sizeMiB: 128 },
    firmware: { mode: "opensbi" }
}, {
    clockHz: 10000000,
    onOutput: function (character) {
        // Forward guest serial output to the host.
    }
});
```

The adapter maps the configured RAM size to the existing RV32 machine and
preserves host platform options. It rejects RV64, multiple harts, storage,
display, audio, and network configurations until those backends exist.
For compatibility with the current RV32 code, `firmware.mode: "opensbi"`
selects the existing in-process SBI shim; it does **not** load the OpenSBI
firmware binary described in Stage 4.

Run the adapter integration smoke test with the configured GraalJS runner:

```powershell
java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/vm-config-rv32-adapter-smoke.js
```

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
it does not boot or validate the guest Linux image as part of the build.
Separately, Linux 6.12.1 and a BusyBox shell have been booted and exercised
in the interactive GraalJS host workflow; see the
[project overview](docs/PROJECT_OVERVIEW.ja.md) for the verified scope and
the distinction between boot testing and the bounded performance test.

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
| Kernel entry | `0x80200000` |
| Initrd | `0x84000000` |
| DTB | `0x87fe0000` |
| CLINT | `0x02000000` |
| PLIC | `0x0c000000` |
| 16550 UART | `0x10000000` |

RAM is allocated in 4 KiB pages on demand, so constructing a 128 MiB address
space does not eagerly allocate 128 MiB of JavaScript array entries.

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

The current execution target is single-hart RV32IMA and has no virtio block
device, FPU, or PMP enforcement. The demonstrated Linux workflow uses an
uncompressed, little-endian RV32 Linux `Image` and an initramfs containing
`/init`; the host supplies these bytes, and this project does not implement
filesystem access or kernel decompression. An interactive Linux 6.12.1 /
BusyBox shell boot has been verified, but this does not imply complete Linux
compatibility. Instruction/CSR corner cases, interrupt timing, UART receive
behavior, PLIC source behavior, SBI conformance, and platform-specific Linux
driver expectations still require broader end-to-end validation. Reboot and
poweroff coordination are also still under verification.

ELF32 fixed-address loading is available separately for firmware and
bare-metal images.


## Build and execute upstream OpenSBI FW_JUMP

The real-firmware integration test uses the upstream OpenSBI v1.5.1 generic
platform and builds an RV64IMAC image compatible with the currently implemented
integer CPU extensions. On a Linux build host, provide an RV64 cross compiler
(for example, `riscv64-linux-gnu-gcc`) and run:

```sh
bash tools/build-opensbi-fw-jump.sh
```

The script creates `dist/opensbi/fw_jump.elf`, a Base64 JavaScript wrapper at
`dist/opensbi/fw_jump-base64.js` for the restricted GraalJS runner, and records
the build settings in `dist/opensbi/build-info.txt`. The firmware is linked at `0x80000000`, with
the next-stage entry at `0x80200000`. Its FDT address is taken from incoming
register `a1`, matching the VM handoff API.

Run the upstream-binary integration test from the repository root using the
configured GraalJS runner:

```sh
java -cp "target/classes:target/graaljs/lib/*" GraalJsRunner tests/rv64-opensbi-upstream-smoke.js
```

The test loads the generated JavaScript wrapper using the runner's existing
`load()` function, decodes the ELF bytes without Java host interop, validates
and loads its PT_LOAD segments, builds the VM DTB, then executes firmware instructions
until OpenSBI hands off to the S-mode next-stage address. It is an integration
test, not a claim of complete RISC-V or OpenSBI compatibility. Any unsupported
instruction/CSR encountered before handoff is reported for targeted follow-up.
