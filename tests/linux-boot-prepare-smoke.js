/*
 * Tests Linux image placement and the architectural handoff state.
 * Uses synthetic bytes; it does not execute a kernel.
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
var kernel = [0x13, 0x00, 0x00, 0x00];
var initrd = [0x1f, 0x8b, 0x08, 0x00];
var boot = machine.prepare(kernel, initrd);

assertEqual(machine.vm.load8(0x80400000), 0x13, "kernel first byte loaded");
assertEqual(machine.vm.load8(0x80400003), 0x00, "kernel last byte loaded");
assertEqual(machine.vm.load8(0x84000000), 0x1f, "initrd first byte loaded");
assertEqual(machine.vm.load8(0x84000003), 0x00, "initrd last byte loaded");

/* Bulk-copy regression: signed source bytes and a RAM page boundary. */
var bulkAddress = 0x80000ffe;
var bulkBytes = [0x80, 0xff, 0x7f, 0x00, 0x55];
machine.vm.loadBytes(bulkAddress, bulkBytes);
assertEqual(machine.vm.load8(bulkAddress), 0x80, "bulk copy masks signed byte");
assertEqual(machine.vm.load8(bulkAddress + 1), 0xff, "bulk copy preserves 0xff");
assertEqual(machine.vm.load8(bulkAddress + 2), 0x7f, "bulk copy crosses page boundary");
assertEqual(machine.vm.load8(bulkAddress + 4), 0x55, "bulk copy final byte");
assertEqual(boot.entry, 0x80400000, "kernel entry");
assertEqual(machine.vm.pc, 0x80400000, "program counter handoff");
assertEqual(machine.vm.privilege, 1, "supervisor privilege handoff");
assertEqual(machine.vm.regs[10], 0, "a0 hart ID");
assertEqual(machine.vm.regs[11], boot.dtbAddress, "a1 DTB pointer");
assertEqual(machine.vm.csrs.satp, 0, "paging disabled at entry");
assertEqual(machine.vm.bootInfo.requiredPrivilege, "S", "boot privilege metadata");
assertTrue(boot.dtbSize > 40, "DTB generated and placed");
assertEqual(machine.vm.load8(boot.dtbAddress), 0xd0, "DTB magic byte 0");
assertEqual(machine.vm.load8(boot.dtbAddress + 1), 0x0d, "DTB magic byte 1");
assertEqual(machine.vm.load8(boot.dtbAddress + 2), 0xfe, "DTB magic byte 2");
assertEqual(machine.vm.load8(boot.dtbAddress + 3), 0xed, "DTB magic byte 3");

print("PASS: Linux Image/initrd placement and S-mode kernel handoff state");
print("INFO: synthetic kernel was not executed");
