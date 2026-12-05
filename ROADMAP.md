# Roadmap

This document records the project's implementation direction, migration scope, and longer-term alternatives.

## Runtime and implementation strategy evaluation

The current implementation is a JavaScript RISC-V VM executed by Rhino. Option 2 is the selected runtime migration. Options 1, 3, and 4 remain alternatives or possible future directions; they are not part of the current migration.

### Option 1: Optimize the existing Rhino implementation

- Keep the VM implementation in JavaScript and continue using Rhino.
- Profile and optimize instruction execution, memory access, decoding, initialization, and diagnostic overhead.
- Measure end-to-end command latency as well as guest instructions per second.

**Trade-off:** Lowest rewrite cost and maximum reuse of the current implementation, but performance may remain constrained by the Rhino execution model.

### Option 2: Migrate the JavaScript runtime from Rhino to GraalJS — selected

- Keep the VM implementation in JavaScript.
- Replace the Rhino execution environment with GraalJS.
- Preserve the RV32 CPU, privileged architecture, Sv32, platform devices, FDT, SBI, and Linux-machine behavior unless a runtime incompatibility requires a narrowly scoped adaptation.
- Verify script compatibility, host interoperability, startup time, memory use, and sustained execution performance.

**Trade-off:** This is substantially smaller than rewriting the VM in Java. GraalJS JIT compilation may improve long-running workloads, but a speedup is not assumed and must be demonstrated by controlled benchmarks.

#### Migration scope

The initial repository audit found that the seven VM modules under `src/` use ES5 JavaScript and do not directly reference Rhino APIs, `java.*`, Node.js APIs, or third-party libraries. The VM core is therefore intended to remain unchanged during the initial runtime migration.

The runtime-specific boundary is concentrated in the host tooling:

- `tools/run-rhino.sh` and `tools/run-rhino.bat` launch the Rhino shell.
- `tools/setup-rhino.sh` and `tools/setup-rhino.bat` provision `rhino-all`.
- `tools/boot-linux.js` uses Rhino shell globals (`load`, `print`, and command-line `arguments`) and Java interop for file reads and monotonic timing.

Replace this boundary with a GraalJS host launcher and a narrow host bridge for script loading, arguments, output, binary file access, and monotonic timing. Avoid granting unrestricted host access to guest JavaScript when a limited bridge is sufficient. Keep Linux and Windows launch paths equivalent. The exact GraalJS artifact/version and launcher packaging are implementation decisions to verify before pinning dependencies.

#### Migration sequence and acceptance criteria

1. Preserve the existing Rhino launcher and scripts as the reference implementation until GraalJS parity is demonstrated.
2. Add the GraalJS runtime and host launcher without changing VM instruction or device semantics.
3. Run the existing smoke and integration tests under both runtimes, using identical test inputs.
4. Compare the same RV32 Linux kernel and initramfs, confirming the serial output reaches the BusyBox shell prompt under GraalJS.
5. Benchmark equal instruction budgets and guest workloads. Record runtime startup, image loading/preparation, instruction execution time, peak/steady memory use, and warm-up behavior separately.
6. Keep the migration only if compatibility is preserved; report measured performance rather than assuming JIT guarantees a speedup.

Do not combine this migration with the Java VM rewrite, RV64 support, new devices, or unrelated emulator changes.

### Option 3: Rewrite the VM in Java

- Replace the JavaScript VM implementation with a Java implementation.
- Reimplement CPU execution, memory, privileged architecture, MMU, platform devices, and SBI behavior in Java.
- Remove the JavaScript engine as a runtime dependency for the VM.

**Trade-off:** A substantial rewrite, with potential benefits from Java primitive types, arrays/buffers, JVM profiling, and JIT compilation. Performance must still be benchmarked rather than assumed.

### Option 4: Java VM with additional guest architectures and live display

Extend Option 3 into a more general-purpose virtual machine.

Potential guest CPU architecture targets:

- **RISC-V 64-bit (RV64):** A natural expansion from the current RV32 target, requiring 64-bit registers, address handling, instruction decoding, privileged behavior, and platform support.
- **x86-64:** A widely used PC architecture with a substantial instruction set and platform compatibility surface.
- **ARM64 (AArch64):** Another widely used 64-bit architecture with its own instruction, exception, and platform models.

The architecture list is exploratory. Do not implement all targets at once. Design shared VM infrastructure where appropriate, while keeping architecture-specific CPU and platform behavior separate. Select an initial target only after comparing scope, compatibility goals, and implementation cost.

#### Real-time host display

The confirmed display requirement for this option is **live display in a host-side window (B)**.

Expected capability:

- Provide a virtual display device to the guest OS.
- Expose a framebuffer or equivalent guest-visible display memory/interface.
- Detect or receive display updates and transfer changed image data to the host.
- Render the guest screen in real time in a host-side window.
- Handle display resolution and pixel-format changes.

This is a live viewing requirement. Screenshot export and video recording are not part of the confirmed requirement at this stage.

The display device/interface and host rendering technology remain design decisions. CPU architecture support alone does not provide display output; guest drivers, a virtual display device, data transport, and host rendering must be implemented and validated together.

## Comparison criteria

Evaluate the four options using the same guest image and workload where possible.

- End-to-end command execution time, including host runtime startup and image loading.
- Guest instruction throughput after setup.
- Memory use and allocation behavior.
- Runtime startup and warm-up costs.
- Implementation and maintenance effort.
- Compatibility with the existing RV32 Linux boot path.
- Debugging, profiling, and testability.
- For Option 4, architecture coverage and real-time display latency, update efficiency, and correctness.

Option 2 (GraalJS) is the selected runtime migration. Options 1, 3, and 4 remain documented alternatives; selecting Option 2 does not authorize a Java VM rewrite or the broader capabilities described in Option 4. Preserve the Rhino implementation as a reference until GraalJS compatibility and benchmark results are established.
