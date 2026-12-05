# Roadmap

This document records planned directions and alternatives for the RISC-V VM project.
Items in the evaluation section are proposals, not implementation commitments.

## Runtime and implementation strategy evaluation

The current implementation is a JavaScript RISC-V VM executed by Rhino. The following four directions are retained as alternatives for a future performance and capability evaluation.

### Option 1: Optimize the existing Rhino implementation

- Keep the VM implementation in JavaScript and continue using Rhino.
- Profile and optimize instruction execution, memory access, decoding, initialization, and diagnostic overhead.
- Measure end-to-end command latency as well as guest instructions per second.

**Trade-off:** Lowest rewrite cost and maximum reuse of the current implementation, but performance may remain constrained by the Rhino execution model.

### Option 2: Migrate the JavaScript runtime from Rhino to GraalJS

- Keep the VM implementation in JavaScript.
- Replace the Rhino execution environment with GraalJS.
- Verify Java interoperability, script compatibility, startup time, and sustained execution performance.

**Trade-off:** Smaller migration than a language rewrite. JIT compilation may improve long-running workloads, but a speedup is not assumed and must be demonstrated by controlled benchmarks.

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

No option has been selected as the replacement direction yet. Preserve the current working implementation until measurements and a migration plan justify a change.
