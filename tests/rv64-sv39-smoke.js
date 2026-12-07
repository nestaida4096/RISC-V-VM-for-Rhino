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
/* VPN[2] must include all nine bits: test low and sign-extended high regions. */
vm.store64(W.fromUnsigned32(0x2010), W.fromUnsigned32((3 << 10) | 1)); // root VPN[2]=2
vm.store64(W.fromUnsigned32(0x2ff0), W.fromUnsigned32((3 << 10) | 1)); // root VPN[2]=510
vm.store64(W.fromUnsigned32(0x3008), W.fromUnsigned32((4 << 10) | 1)); // level-1 VPN[1]=1
vm.store64(W.fromUnsigned32(0x4008), W.fromUnsigned32((5 << 10) | 0x1f)); // leaf VPN[0]=1
vm.writeCSR(0x180, W.create(0x80000000, 2));

var va = W.fromUnsigned32(0x4000);
var pa = vm.translateSv39(va, "fetch");
assertEqual(W.toHex(pa), "0x0000000000005000", "three-level virtual-to-physical translation");
assertEqual(vm.lastSv39Walk.outcome, "translated", "walk diagnostic records successful translation");
assertEqual(vm.lastSv39Walk.steps.length, 3, "walk diagnostic records all three levels");
assertEqual(vm.lastSv39Walk.leafLevel, 0, "walk diagnostic identifies level-zero leaf");
assertEqual(W.toHex(vm.lastSv39Walk.physicalAddress), "0x0000000000005000",
    "walk diagnostic records final physical address");
/* 0x80201048 has VPN[2]=2, VPN[1]=1, VPN[0]=1. */
var lowHighRegion = vm.translateSv39(W.fromUnsigned32(0x80201048), "fetch");
assertEqual(W.toHex(lowHighRegion), "0x0000000000005048",
    "VPN[2] includes low-address bits 31..30");
/* 0xffffffff80001048 is the canonical high-half alias with VPN[2]=510. */
var highHalf = vm.translateSv39(W.create(-1, 0x80001048), "fetch");
assertEqual(W.toHex(highHalf), "0x0000000000005048",
    "VPN[2] includes high-half bits and sign extension");
assertEqual(vm.lastSv39Walk.steps[0].level, 2, "high-half walk starts at level two");
assertEqual((vm.load64(W.fromUnsigned32(0x4020)).lo >>> 6) & 1, 1, "accessed bit set on fetch");
vm.translateSv39(va, "store");
assertEqual(vm.lastSv39Walk.outcome, "tlb-hit", "walk diagnostic identifies TLB hit");
assertEqual(vm.lastSv39Walk.tlb, "hit", "walk diagnostic records TLB path");
assertEqual((vm.load64(W.fromUnsigned32(0x4020)).lo >>> 7) & 1, 1, "dirty bit set on store");

/* PTE changes require an address-specific SFENCE.VMA before reuse. */
/* U-mode cannot access a supervisor-only leaf. */
vm.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32((5 << 10) | 0x0c7)); // V,R,W,X,A,D; U=0
vm.sfenceVMA(va, null);
assertThrows(function () { vm.translateSv39(va, "load"); }, 13, "U-mode supervisor-page protection");

/* Non-leaf PTE U, A and D bits are reserved and must be zero. */
var nonLeafReserved = [0x10, 0x40, 0x80];
var nonLeafNames = ["U", "A", "D"];
var nonLeafIndex;
for (nonLeafIndex = 0; nonLeafIndex < nonLeafReserved.length; nonLeafIndex++) {
    vm.store64(W.fromUnsigned32(0x2000),
        W.fromUnsigned32((3 << 10) | 1 | nonLeafReserved[nonLeafIndex]));
    vm.sfenceVMA(null, null);
    assertThrows(function () {
        vm.translateSv39(W.fromUnsigned32(0x4000), "load");
    }, 13, "non-leaf PTE reserved " + nonLeafNames[nonLeafIndex] + " bit");
}
vm.store64(W.fromUnsigned32(0x2000), W.fromUnsigned32((3 << 10) | 1));
vm.sfenceVMA(null, null);

/* Invalid PTE produces a load page fault. */
vm.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32(0));
vm.sfenceVMA(va, null);
assertThrows(function () { vm.translateSv39(va, "load"); }, 13, "invalid leaf PTE");
assertEqual(vm.lastSv39Walk.outcome, "invalid-pte", "walk diagnostic identifies invalid PTE");
assertEqual(vm.lastSv39Walk.failedLevel, 0, "walk diagnostic identifies failing page-table level");
assertEqual(vm.lastSv39Walk.steps.length, 3, "failed walk retains traversed PTEs");

/* Non-canonical virtual addresses are rejected in Sv39 mode. */
assertThrows(function () {
    vm.translateSv39(W.create(0x80, 0), "fetch");
}, 12, "non-canonical virtual address");


/* Level-1 2 MiB superpage maps VPN[0] into the low PPN bits. */
vm.store64(W.fromUnsigned32(0x3008), W.fromUnsigned32((0x200 << 10) | 0x17));
var superpage2m = vm.translateSv39(W.fromUnsigned32(0x00201345), "load");
assertEqual(W.toHex(superpage2m), "0x0000000000201345", "2 MiB superpage translation");

/* Level-2 1 GiB superpage maps VPN[1:0] into the low PPN bits. */
vm.store64(W.fromUnsigned32(0x2008), W.fromUnsigned32((0x40000 << 10) | 0x1f));
var superpage1g = vm.translateSv39(W.fromUnsigned32(0x0000000040201345), "load");
assertEqual(W.toHex(superpage1g), "0x0000000040201345", "1 GiB superpage translation");

/* A misaligned superpage PPN must fault rather than silently alias. */
vm.store64(W.fromUnsigned32(0x2008), W.fromUnsigned32((0x40001 << 10) | 0x1f));
vm.sfenceVMA(W.fromUnsigned32(0x0000000040201345), null);
assertThrows(function () {
    vm.translateSv39(W.fromUnsigned32(0x0000000040201345), "load");
}, 13, "misaligned 1 GiB superpage");

/* Unsupported SATP.MODE writes are WARL and must leave the current mode unchanged.
 * Linux probes higher translation modes (for example Sv57) before falling back to Sv39.
 */
var sv39Satp = vm.readCSR(0x180);
vm.writeCSR(0x180, W.create(0xa0000000, 0x00080e05)); // Sv57 candidate
assertEqual(W.toHex(vm.readCSR(0x180)), W.toHex(sv39Satp),
    "unsupported Sv57 SATP mode write is ignored");

/* Bare mode bypasses translation. */
vm.writeCSR(0x180, W.create(0, 0));
assertEqual(W.toHex(vm.translateSv39(W.fromUnsigned32(0x12345000), "load")),
    "0x0000000012345000", "SATP Bare bypass");
print("PASS: RV64 Sv39 three-level walk, permissions, A/D bits, page faults, and Bare mode");
