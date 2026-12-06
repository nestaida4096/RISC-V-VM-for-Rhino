/*
 * Integration smoke tests for the shared VM configuration and RV32 adapter.
 * Run from the repository root with the configured GraalJS host runner:
 *   java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/vm-config-rv32-adapter-smoke.js
 */
load("src/vm-config.js");
load("src/rv32.js");
load("src/rv32-privileged.js");
load("src/platform.js");
load("src/sv32.js");
load("src/fdt.js");
load("src/sbi.js");
load("src/linux-machine.js");
load("src/vm-config-rv32.js");

function assertEqual(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}

function assertThrows(action, fragment, label) {
    var thrown = false;
    try {
        action();
    } catch (error) {
        thrown = true;
        if (String(error).indexOf(fragment) < 0) {
            throw new Error("FAIL " + label + ": unexpected error " + error);
        }
    }
    if (!thrown) throw new Error("FAIL " + label + ": expected an exception");
}

var hostOptions = { clockHz: 5000000 };
var machine = RV32VMAdapter.createLinuxMachine({
    architecture: "rv32",
    memory: { sizeMiB: 32 }
}, hostOptions);

assertEqual(machine.architecture, "rv32", "adapter architecture");
assertEqual(machine.vm.ramSize, 32 * 1024 * 1024, "configured RAM reaches RV32 machine");
assertEqual(machine.platform.clockHz, 5000000, "host platform option is retained");
assertEqual(machine.configuration.memory.sizeMiB, 32, "normalized configuration is exposed");
assertEqual(machine.firmwareImplementation, "existing-rv32-sbi-shim",
    "firmware implementation is identified honestly");
assertEqual(hostOptions.ramSize, undefined, "host options are not mutated");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({ architecture: "riscv64" });
}, "only architecture rv32", "reject RV64 until RV64 backend exists");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({ name: "   " });
}, "name must not be empty", "reject whitespace-only VM name");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({ cpu: { cores: 2 } });
}, "exactly one hart", "reject multiple harts");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({
        firmware: { mode: "uefi", code: "edk2.fd" }
    });
}, "UEFI firmware is not implemented", "reject UEFI until firmware backend exists");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({
        storage: [{ type: "cdrom", path: "guest.iso" }]
    });
}, "storage devices are not implemented", "reject storage until block backend exists");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({
        display: { adapter: "virtio-gpu" }
    });
}, "display adapters are not implemented", "reject display until GPU backend exists");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({
        audio: { adapter: "virtio-snd" }
    });
}, "audio devices are not implemented", "reject audio until sound backend exists");

assertThrows(function () {
    RV32VMAdapter.createLinuxMachine({
        network: { adapter: "virtio-net" }
    });
}, "network devices are not implemented", "reject network until network backend exists");

print("PASS: shared VM configuration to RV32 machine adapter and capability guards");
