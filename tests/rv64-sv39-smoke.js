/*
 * Initial Sv39 page-table walker tests.
 * Run with the GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/sv39.js");
function assertEqual(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
function assertThrows(action, cause, label) {
    var error = null;
    try { action(); } catch (caught) { error = caught; }
    if (!error) throw new Error("FAIL " + label + ": expected exception");
    assertEqual(error.rv64TrapCause, cause, label + " trap cause");
}
var W = RV64Word;
var vm = new RV64VM({ ramBase: 0x1000, ramSize: 0x20000, privilege: 0 });
RV64Sv39.install(vm);

/* Three-level walk: root 0x2000 -> 0x3000 -> 0x4000 -> guest page 0x5000. */
vm.store64(W.fromUnsigned32(0x2000), W.fromUnsigned32((3 << 10) | 1));
vm.store64(W.fromUnsigned32(0x3000), W.fromUnsigned32((4 << 10) | 1));
vm.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32((5 << 10) | 0x1f)); // V,R,W,X,U
vm.writeCSR(0x180, W.create(0x80000000, 2));

var va = W.fromUnsigned32(0x4000);
var pa = vm.translateSv39(va, "fetch");
assertEqual(W.toHex(pa), "0x0000000000005000", "three-level virtual-to-physical translation");
assertEqual((vm.load64(W.fromUnsigned32(0x4020)).lo >>> 6) & 1, 1, "accessed bit set on fetch");
vm.translateSv39(va, "store");
assertEqual((vm.load64(W.fromUnsigned32(0x4020)).lo >>> 7) & 1, 1, "dirty bit set on store");

/* U-mode cannot access a supervisor-only leaf. */
vm.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32((5 << 10) | 0x0c7)); // V,R,W,X,A,D; U=0
assertThrows(function () { vm.translateSv39(va, "load"); }, 13, "U-mode supervisor-page protection");

/* Invalid PTE produces a load page fault. */
vm.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32(0));
assertThrows(function () { vm.translateSv39(va, "load"); }, 13, "invalid leaf PTE");

/* Non-canonical virtual addresses are rejected in Sv39 mode. */
assertThrows(function () {
    vm.translateSv39(W.create(0, 0x0000000040000000), "fetch");
}, 12, "non-canonical virtual address");

/* Bare mode bypasses translation. */
vm.writeCSR(0x180, W.create(0, 0));
assertEqual(W.toHex(vm.translateSv39(W.fromUnsigned32(0x12345000), "load")),
    "0x0000000012345000", "SATP Bare bypass");
print("PASS: RV64 Sv39 three-level walk, permissions, A/D bits, page faults, and Bare mode");
