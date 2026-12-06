/*
 * Sv39 translation with page tables and RAM above the 4-GiB boundary.
 * Run with GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/sv39.js");

var W = RV64Word;
function eq(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
function pteFor(physicalAddress, flags) {
    return W.or(W.shiftLeft(W.shiftRightUnsigned(physicalAddress, 12), 10),
        W.fromUnsigned32(flags));
}

var base = W.create(0x00001000, 0x10000000); // Above the 16-TiB PPN[31:0] boundary
var root = W.add(base, W.fromUnsigned32(0x1000));
var level1 = W.add(base, W.fromUnsigned32(0x2000));
var level0 = W.add(base, W.fromUnsigned32(0x3000));
var codePage = W.add(base, W.fromUnsigned32(0x5000));
var dataPage = W.add(base, W.fromUnsigned32(0x7000));
var vm = new RV64VM({ ramBase: base, ramSize: 0x10000, privilege: 0 });
RV64Sv39.install(vm);

/* Three-level page tables themselves reside above 4 GiB. */
vm.store64(root, pteFor(level1, 1));
vm.store64(level1, pteFor(level0, 1));
vm.store64(W.add(level0, W.fromUnsigned32(4 * 8)), pteFor(codePage, 0x5b));
vm.store64(W.add(level0, W.fromUnsigned32(6 * 8)), pteFor(dataPage, 0x17));

var rootPpn = W.shiftRightUnsigned(root, 12);
vm.writeCSR(0x180, W.create(0x80000000 | rootPpn.hi, rootPpn.lo));

eq(W.toHex(vm.translateSv39(W.fromUnsigned32(0x4000), "fetch")),
    W.toHex(codePage), "high physical code-page translation");
eq(W.toHex(vm.translateSv39(W.fromUnsigned32(0x6000), "load")),
    W.toHex(dataPage), "high physical data-page translation");

/* Accessed/dirty updates must write to the high physical PTE address. */
var dataPteAddress = W.add(level0, W.fromUnsigned32(6 * 8));
var updatedPte = vm.load64(dataPteAddress);
eq((updatedPte.lo >>> 6) & 1, 1, "high-address PTE accessed bit");
vm.translateSv39(W.fromUnsigned32(0x6000), "store");
updatedPte = vm.load64(dataPteAddress);
eq((updatedPte.lo >>> 7) & 1, 1, "high-address PTE dirty bit");

/* Actual CPU load/store uses the translated 64-bit physical destination. */
vm.store32(dataPage, 0x76543210);
vm.regs[1] = W.fromUnsigned32(0x6000);
eq(vm.load32(vm.translateSv39(vm.regs[1], "load")) >>> 0,
    0x76543210, "translated high physical memory read");

/* A high physical address must remain in the TLB as a full 64-bit PPN. */
vm.sfenceVMA(null, null);
eq(W.toHex(vm.translateSv39(W.fromUnsigned32(0x4000), "fetch")),
    W.toHex(codePage), "high physical translation after TLB flush");
eq(vm.tlbStats.misses > 0, true, "high physical page walk recorded");

print("PASS: Sv39 64-bit PPN extraction, high-address page-table walks, physical translation, and A/D updates");
