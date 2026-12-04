/*
 * Integration smoke test for the complete RV32 Linux machine assembly.
 *
 * Run from the repository root:
 *   tools\\run-rhino.bat tests\\linux-machine-init-smoke.js
 *   bash tools/run-rhino.sh tests/linux-machine-init-smoke.js
 *
 * This validates module loading and machine initialization only.
 * It does not load or boot a Linux kernel.
 */
load("src/rv32.js");
load("src/rv32-privileged.js");
load("src/platform.js");
load("src/sv32.js");
load("src/fdt.js");
load("src/sbi.js");
load("src/linux-machine.js");

function assertEqual(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}

function assertTrue(value, label) {
    if (!value) throw new Error("FAIL " + label);
}

var machine = RV32LinuxMachine.create({
    ramBase: 0x80000000,
    ramSize: 128 * 1024 * 1024,
    clockHz: 10000000
});

assertTrue(machine.vm instanceof RV32VM, "RV32VM instance");
assertEqual(machine.vm.privilege, 3, "initial M-mode privilege");
assertEqual(machine.getStatus().pc, 0x80000000, "initial program counter");
assertEqual(machine.platform.uartBase, 0x10000000, "UART base");
assertEqual(machine.platform.clintBase, 0x02000000, "CLINT base");
assertEqual(machine.platform.plicBase, 0x0c000000, "PLIC base");

machine.vm.store32(0x80001000, 0x12345678);
assertEqual(machine.vm.load32(0x80001000), 0x12345678, "integrated RAM access");

var dtb = RV32FDT.createLinuxDTB({
    memoryBase: 0x80000000,
    memorySize: 128 * 1024 * 1024,
    clockHz: 10000000
});
assertTrue(dtb.length > 40, "DTB generated");
assertEqual(dtb[0], 0xd0, "DTB magic byte 0");
assertEqual(dtb[1], 0x0d, "DTB magic byte 1");
assertEqual(dtb[2], 0xfe, "DTB magic byte 2");
assertEqual(dtb[3], 0xed, "DTB magic byte 3");

print("PASS: all RV32 Linux modules loaded and machine initialized");
print("INFO: Linux kernel boot was not attempted");
