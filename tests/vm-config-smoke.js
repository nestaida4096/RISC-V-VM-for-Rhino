/*
 * Smoke tests for the shared VM configuration model.
 * Run from the repository root with the configured GraalJS host runner:
 *   java -cp ".\target\classes;.\target\graaljs\lib\*" GraalJsRunner tests/vm-config-smoke.js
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
    firmware: { mode: "uefi", code: "firmware.fd", variables: "vars.fd" },
    storage: [{ type: "cdrom", path: "guest.iso", readOnly: false, bootable: true }],
    display: { adapter: "virtio-gpu", width: 1920, height: 1080 },
    audio: { adapter: "virtio-snd" },
    network: { adapter: "virtio-net" },
    bootOrder: ["cdrom", "disk", "network"]
};

var normalized = RVVMConfig.normalize(original);
assertEqual(normalized.architecture, "riscv64", "RV64 architecture retained");
assertEqual(normalized.cpu.cores, 4, "CPU core count retained");
assertEqual(normalized.memory.sizeMiB, 2048, "RAM size retained");
assertEqual(normalized.firmware.mode, "uefi", "UEFI mode retained");
assertEqual(normalized.storage[0].readOnly, true, "CD-ROM is forced read-only");
assertEqual(normalized.display.width, 1920, "display width retained");
assertEqual(normalized.audio.enabled, true, "audio defaults enabled for selected adapter");
assertEqual(normalized.network.adapter, "virtio-net", "network adapter retained");
assertEqual(normalized.bootOrder.length, 3, "boot order retained");
assertEqual(original.storage[0].readOnly, false, "input storage object is not mutated");
assertEqual(original.bootOrder.length, 3, "input boot order is not mutated");

var defaults = RVVMConfig.normalize({});
assertEqual(defaults.architecture, "rv32", "default architecture");
assertEqual(defaults.machine, "virt", "default machine profile");
assertEqual(defaults.memory.sizeMiB, 128, "default RAM");
assertEqual(defaults.firmware.mode, "opensbi", "default firmware");
assertEqual(defaults.display.adapter, "none", "display defaults disabled");
assertEqual(defaults.network.adapter, "none", "network defaults disabled");

assertThrows(function () {
    RVVMConfig.normalize(false);
}, "root must be an object", "reject primitive root");
assertThrows(function () {
    RVVMConfig.normalize({ architecture: "x86_64" });
}, "architecture must be rv32 or riscv64", "reject unsupported architecture");
assertThrows(function () {
    RVVMConfig.normalize({ cpu: "generic" });
}, "cpu must be an object", "reject invalid CPU section");
assertThrows(function () {
    RVVMConfig.normalize({ memory: { sizeMiB: 0 } });
}, "memory.sizeMiB", "reject invalid RAM size");
assertThrows(function () {
    RVVMConfig.normalize({ firmware: { mode: "uefi" } });
}, "UEFI firmware.code is required", "require UEFI firmware image");
assertThrows(function () {
    RVVMConfig.normalize({ firmware: { mode: "uefi", code: "code.fd", variables: 12 } });
}, "UEFI firmware.variables", "reject invalid UEFI variable path");
assertThrows(function () {
    RVVMConfig.normalize({ storage: ["disk.img"] });
}, "storage[0] must be an object", "reject invalid storage entry");
assertThrows(function () {
    RVVMConfig.normalize({
        storage: [
            { type: "disk", path: "disk.img", bootable: true },
            { type: "cdrom", path: "boot.iso", bootable: true }
        ]
    });
}, "only one storage device", "reject ambiguous boot device");
assertThrows(function () {
    RVVMConfig.normalize({ bootOrder: ["cdrom", "cdrom"] });
}, "bootOrder entries must not contain duplicates", "reject duplicate boot priority");
assertThrows(function () {
    RVVMConfig.normalize({ bootOrder: ["floppy"] });
}, "bootOrder entries must be cdrom, disk, or network", "reject unsupported boot priority");
assertThrows(function () {
    RVVMConfig.normalize({ bootOrder: null });
}, "bootOrder must be an array", "reject null boot order");

print("PASS: shared VM configuration defaults, normalization, cloning, and validation");
