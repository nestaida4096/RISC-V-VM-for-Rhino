/*
 * Smoke tests for the shared VM configuration model.
 * Run from the repository root with Rhino:
 *   rhino src/vm-config.js tests/vm-config-smoke.js
 */
load("src/vm-config.js");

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

var original = {
    architecture: "riscv64",
    cpu: { cores: 4, extensions: ["i", "m", "a", "zicsr", "zifencei"] },
    memory: { sizeMiB: 2048 },
    firmware: { mode: "uefi", code: "firmware.fd" },
    storage: [{ type: "cdrom", path: "guest.iso", readOnly: false, bootable: true }],
    display: { adapter: "virtio-gpu", width: 1920, height: 1080 },
    audio: { adapter: "virtio-snd" }
};

var normalized = RVVMConfig.normalize(original);
assertEqual(normalized.architecture, "riscv64", "RV64 architecture retained");
assertEqual(normalized.cpu.cores, 4, "CPU core count retained");
assertEqual(normalized.memory.sizeMiB, 2048, "RAM size retained");
assertEqual(normalized.firmware.mode, "uefi", "UEFI mode retained");
assertEqual(normalized.storage[0].readOnly, true, "CD-ROM is forced read-only");
assertEqual(normalized.display.width, 1920, "display width retained");
assertEqual(normalized.audio.enabled, true, "audio defaults enabled for selected adapter");
assertEqual(original.storage[0].readOnly, false, "input object is not mutated");

var defaults = RVVMConfig.normalize({});
assertEqual(defaults.architecture, "rv32", "default architecture");
assertEqual(defaults.machine, "virt", "default machine profile");
assertEqual(defaults.memory.sizeMiB, 128, "default RAM");
assertEqual(defaults.firmware.mode, "opensbi", "default firmware");
assertEqual(defaults.display.adapter, "none", "display defaults disabled");

assertThrows(function () {
    RVVMConfig.normalize({ architecture: "x86_64" });
}, "architecture must be rv32 or riscv64", "reject unsupported architecture");

assertThrows(function () {
    RVVMConfig.normalize({ memory: { sizeMiB: 0 } });
}, "memory.sizeMiB", "reject invalid RAM size");

assertThrows(function () {
    RVVMConfig.normalize({ firmware: { mode: "uefi" } });
}, "UEFI firmware.code is required", "require UEFI firmware image");

assertThrows(function () {
    RVVMConfig.normalize({
        storage: [
            { type: "disk", path: "disk.img", bootable: true },
            { type: "cdrom", path: "boot.iso", bootable: true }
        ]
    });
}, "only one storage device", "reject ambiguous boot device");

print("PASS: shared VM configuration defaults, normalization, cloning, and validation");
