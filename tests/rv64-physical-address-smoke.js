/*
 * RV64 physical RAM address-width tests.
 * Run with GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var W = RV64Word;
function eq(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
function throws(fn, label) {
    var failed = false;
    try { fn(); } catch (e) { failed = true; }
    eq(failed, true, label);
}

/* RAM can be placed above the 4-GiB boundary using an exact 64-bit pair. */
var base = W.create(1, 0x20000000);
var vm = new RV64VM({ ramBase: base, ramSize: 0x5000 });
eq(W.toHex(vm.pc), W.toHex(base), "reset PC uses 64-bit RAM base");
vm.store8(W.add(base, W.fromUnsigned32(0x10)), 0xa5);
eq(vm.load8(W.add(base, W.fromUnsigned32(0x10))), 0xa5, "byte access above 4 GiB");
vm.store16(W.add(base, W.fromUnsigned32(0x20)), 0x9876);
eq(vm.load16(W.add(base, W.fromUnsigned32(0x20))), 0x9876, "halfword access above 4 GiB");
vm.store32(W.add(base, W.fromUnsigned32(0x30)), 0x89abcdef | 0);
eq(vm.load32(W.add(base, W.fromUnsigned32(0x30))) >>> 0, 0x89abcdef, "word access above 4 GiB");
vm.store64(W.add(base, W.fromUnsigned32(0x40)), W.create(0x11223344, 0x55667788));
eq(W.toHex(vm.load64(W.add(base, W.fromUnsigned32(0x40)))),
    "0x1122334455667788", "doubleword access above 4 GiB");

/* Address arithmetic across the low-word boundary remains correct. */
var crossing = W.add(base, W.fromUnsigned32(0x2000));
vm.store32(crossing, 0x13579bdf);
eq(vm.load32(crossing) >>> 0, 0x13579bdf, "RAM offset with high-word carry");

/* Bounds are checked against the 64-bit base without truncating addresses. */
throws(function () { vm.load8(W.subtract(base, W.fromUnsigned32(1))); }, "address below RAM base rejected");
throws(function () { vm.load8(W.add(base, W.fromUnsigned32(0x5000))); }, "address at RAM end rejected");
throws(function () { vm.load32(W.add(base, W.fromUnsigned32(0x4ffe))); }, "access crossing RAM end rejected");

/* A fault on the second halfword of a 32-bit instruction reports PC+2 in mtval. */
var fetchBoundary = new RV64VM({ ramBase: 0x1000, ramSize: 0x2000 });
fetchBoundary.store16(W.fromUnsigned32(0x2ffe), 0x0003); // 32-bit instruction prefix
fetchBoundary.pc = W.fromUnsigned32(0x2ffe);
fetchBoundary.step();
eq(fetchBoundary.readCSR(0x342).lo, 1, "second-halfword fetch raises instruction access fault");
eq(W.toHex(fetchBoundary.readCSR(0x343)), "0x0000000000003000",
    "second-halfword instruction access fault mtval is exact fault address");

/* Existing numeric 32-bit RAM base remains compatible. */
var legacy = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
legacy.store32(W.fromUnsigned32(0x1100), 0x2468ace0);
eq(legacy.load32(W.fromUnsigned32(0x1100)) >>> 0, 0x2468ace0, "legacy 32-bit RAM base compatibility");

/* RAM sizes must be exact positive JavaScript integers. */
throws(function () { return new RV64VM({ ramSize: 0 }); }, "zero RAM size rejected");
throws(function () { return new RV64VM({ ramSize: 1.5 }); }, "fractional RAM size rejected");
throws(function () { return new RV64VM({ ramSize: 9007199254740992 }); }, "unsafe RAM size rejected");

print("PASS: RV64 64-bit physical RAM base, cross-boundary addressing, bounds checks, and RV32-range compatibility");
