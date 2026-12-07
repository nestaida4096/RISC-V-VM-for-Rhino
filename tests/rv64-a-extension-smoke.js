/*
 * RV64 A-extension LR/SC and AMO smoke tests.
 * Run with GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/sv39.js");

function eq(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}
function atomic(funct5, width, rd, rs1, rs2, aq, rl) {
    return (((funct5 & 31) << 27) |
        ((aq ? 1 : 0) << 26) |
        ((rl ? 1 : 0) << 25) |
        ((rs2 & 31) << 20) |
        ((rs1 & 31) << 15) |
        ((width === 4 ? 2 : 3) << 12) |
        ((rd & 31) << 7) | 0x2f) | 0;
}
function makeVm() {
    return new RV64VM({ ramBase: 0x1000, ramSize: 0x10000 });
}
function runAmo(funct5, width, initial, operand, label, expectedOld, expectedNew) {
    var vm = makeVm();
    var address = RV64Word.fromUnsigned32(0x1800);
    vm.store64(address, initial);
    vm.regs[1] = address;
    vm.regs[2] = operand;
    vm.loadProgram([atomic(funct5, width, 3, 1, 2, 1, 1), 0x00100073]);
    vm.step();
    eq(RV64Word.toHex(vm.regs[3]), RV64Word.toHex(expectedOld), label + " old value");
    if (width === 4) {
        eq(vm.load32(address) >>> 0, expectedNew.lo >>> 0, label + " memory result");
    } else {
        eq(RV64Word.toHex(vm.load64(address)), RV64Word.toHex(expectedNew), label + " memory result");
    }
}
var W = RV64Word;
var vm, address, result;

/* LR.W sign-extends, SC.W succeeds for the matching reservation. */
vm = makeVm();
address = W.fromUnsigned32(0x1800);
vm.store32(address, 0x80000001);
vm.regs[1] = address;
vm.regs[2] = W.fromUnsigned32(0x12345678);
vm.loadProgram([
    atomic(2, 4, 3, 1, 0, 1, 1),
    atomic(3, 4, 4, 1, 2, 0, 0),
    0x00100073
]);
vm.step();
eq(W.toHex(vm.regs[3]), "0xffffffff80000001", "LR.W sign extension");
eq(!!vm.reservation, true, "LR.W establishes reservation");
vm.step();
eq(vm.regs[4].lo, 0, "SC.W success status");
eq(vm.load32(address) >>> 0, 0x12345678, "SC.W stored value");
eq(vm.reservation, null, "SC.W clears reservation");

/* LR.D / SC.D round trip. */
vm = makeVm();
address = W.fromUnsigned32(0x1800);
vm.store64(address, W.create(0x11223344, 0x55667788));
vm.regs[1] = address;
vm.regs[2] = W.create(0xaabbccdd, 0xeeff0011);
vm.loadProgram([
    atomic(2, 8, 3, 1, 0, 0, 0),
    atomic(3, 8, 4, 1, 2, 1, 1),
    0x00100073
]);
vm.step();
eq(W.toHex(vm.regs[3]), "0x1122334455667788", "LR.D value");
vm.step();
eq(vm.regs[4].lo, 0, "SC.D success status");
eq(W.toHex(vm.load64(address)), "0xaabbccddeeff0011", "SC.D stored value");

/* SC without a live reservation fails without modifying memory. */
vm = makeVm();
address = W.fromUnsigned32(0x1800);
vm.store64(address, W.fromUnsigned32(7));
vm.regs[1] = address;
vm.regs[2] = W.fromUnsigned32(9);
vm.loadProgram([atomic(3, 8, 3, 1, 2, 0, 0)]);
vm.step();
eq(vm.regs[3].lo, 1, "SC.D without LR fails");
eq(vm.load64(address).lo, 7, "failed SC leaves memory unchanged");

/* A normal overlapping store invalidates an LR reservation. */
vm = makeVm();
address = W.fromUnsigned32(0x1800);
vm.store64(address, W.fromUnsigned32(1));
vm.regs[1] = address;
vm.regs[2] = W.fromUnsigned32(2);
vm.loadProgram([atomic(2, 8, 3, 1, 0, 0, 0), atomic(3, 8, 4, 1, 2, 0, 0)]);
vm.step();
vm.store8(W.fromUnsigned32(0x1803), 0xaa);
vm.step();
eq(vm.regs[4].lo, 1, "overlapping store invalidates reservation");
eq(vm.load64(address).lo, 1 | (0xaa << 24), "failed SC after store preserves other bytes");

/* All AMO operations, word and doubleword forms. */
runAmo(0, 4, W.fromSigned32(5), W.fromSigned32(7), "AMOADD.W", W.fromSigned32(5), W.fromSigned32(12));
runAmo(1, 4, W.fromSigned32(5), W.fromSigned32(7), "AMOSWAP.W", W.fromSigned32(5), W.fromSigned32(7));
runAmo(4, 4, W.fromSigned32(0x55), W.fromSigned32(0x0f), "AMOXOR.W", W.fromSigned32(0x55), W.fromSigned32(0x5a));
runAmo(8, 4, W.fromSigned32(0x50), W.fromSigned32(0x0f), "AMOOR.W", W.fromSigned32(0x50), W.fromSigned32(0x5f));
runAmo(12, 4, W.fromSigned32(0x5f), W.fromSigned32(0x0f), "AMOAND.W", W.fromSigned32(0x5f), W.fromSigned32(0x0f));
runAmo(16, 4, W.fromSigned32(-5), W.fromSigned32(3), "AMOMIN.W", W.fromSigned32(-5), W.fromSigned32(-5));
runAmo(20, 4, W.fromSigned32(-5), W.fromSigned32(3), "AMOMAX.W", W.fromSigned32(-5), W.fromSigned32(3));
runAmo(24, 4, W.fromUnsigned32(0xffffffff), W.fromUnsigned32(1), "AMOMINU.W", W.fromSigned32(-1), W.fromUnsigned32(1));
runAmo(28, 4, W.fromUnsigned32(1), W.fromUnsigned32(0xffffffff), "AMOMAXU.W", W.fromSigned32(1), W.fromUnsigned32(-1));

runAmo(0, 8, W.fromUnsigned32(5), W.fromUnsigned32(7), "AMOADD.D", W.fromUnsigned32(5), W.fromUnsigned32(12));
runAmo(1, 8, W.fromUnsigned32(5), W.fromUnsigned32(7), "AMOSWAP.D", W.fromUnsigned32(5), W.fromUnsigned32(7));
runAmo(4, 8, W.fromUnsigned32(0x55), W.fromUnsigned32(0x0f), "AMOXOR.D", W.fromUnsigned32(0x55), W.fromUnsigned32(0x5a));
runAmo(8, 8, W.fromUnsigned32(0x50), W.fromUnsigned32(0x0f), "AMOOR.D", W.fromUnsigned32(0x50), W.fromUnsigned32(0x5f));
runAmo(12, 8, W.fromUnsigned32(0x5f), W.fromUnsigned32(0x0f), "AMOAND.D", W.fromUnsigned32(0x5f), W.fromUnsigned32(0x0f));
runAmo(16, 8, W.fromSigned32(-5), W.fromSigned32(3), "AMOMIN.D", W.fromSigned32(-5), W.fromSigned32(-5));
runAmo(20, 8, W.fromSigned32(-5), W.fromSigned32(3), "AMOMAX.D", W.fromSigned32(-5), W.fromSigned32(3));
runAmo(24, 8, W.fromUnsigned32(-1), W.fromUnsigned32(1), "AMOMINU.D", W.fromUnsigned32(-1), W.fromUnsigned32(1));
runAmo(28, 8, W.fromUnsigned32(1), W.fromUnsigned32(-1), "AMOMAXU.D", W.fromUnsigned32(1), W.fromUnsigned32(-1));

/* AMO.W always returns a sign-extended old word. */
vm = makeVm();
address = W.fromUnsigned32(0x1800);
vm.store32(address, 0x80000000);
vm.regs[1] = address;
vm.regs[2] = W.fromUnsigned32(1);
vm.loadProgram([atomic(0, 4, 3, 1, 2, 0, 0)]);
vm.step();
eq(W.toHex(vm.regs[3]), "0xffffffff80000000", "AMO.W sign-extended return");

/* Misaligned LR and AMO produce their architectural address-misaligned traps. */
vm = makeVm();
vm.regs[1] = W.fromUnsigned32(0x1802);
vm.writeCSR(0x305, W.fromUnsigned32(0x1100));
vm.loadProgram([atomic(2, 4, 3, 1, 0, 0, 0)]);
vm.step();
eq(vm.readCSR(0x342).lo, 4, "misaligned LR.W load-address-misaligned trap");
eq(W.toHex(vm.readCSR(0x343)), "0x0000000000001802", "misaligned LR mtval");

vm = makeVm();
vm.regs[1] = W.fromUnsigned32(0x1802);
vm.writeCSR(0x305, W.fromUnsigned32(0x1100));
vm.loadProgram([atomic(0, 4, 3, 1, 2, 0, 0)]);
vm.step();
eq(vm.readCSR(0x342).lo, 6, "misaligned AMO.W store-address-misaligned trap");

/* An LR physical access failure is a load access fault (cause 5), not store/AMO (cause 7). */
vm = makeVm();
vm.regs[1] = W.fromUnsigned32(0x20000); // Outside configured guest RAM.
vm.writeCSR(0x305, W.fromUnsigned32(0x1100));
vm.store32(W.fromUnsigned32(0x1100), (0x342 << 20) | (2 << 12) | (2 << 7) | 0x73);
vm.store32(W.fromUnsigned32(0x1104), (0x343 << 20) | (2 << 12) | (3 << 7) | 0x73);
vm.store32(W.fromUnsigned32(0x1108), 0x00100073);
vm.loadProgram([atomic(2, 8, 3, 1, 0, 0, 0)]);
vm.run(3);
eq(vm.regs[2].lo, 5, "LR.D access failure uses load access fault cause");
eq(W.toHex(vm.readCSR(0x343)), "0x0000000000020000", "LR.D access fault mtval");

/* Reserved LR and AMO encodings trap as illegal instructions. */
vm = makeVm();
vm.regs[1] = W.fromUnsigned32(0x1800);
vm.writeCSR(0x305, W.fromUnsigned32(0x1100));
vm.loadProgram([atomic(2, 4, 3, 1, 2, 0, 0)]);
vm.step();
eq(vm.readCSR(0x342).lo, 2, "LR with nonzero rs2 is illegal");

vm = makeVm();
vm.regs[1] = W.fromUnsigned32(0x1800);
vm.writeCSR(0x305, W.fromUnsigned32(0x1100));
vm.loadProgram([atomic(6, 4, 3, 1, 2, 0, 0)]);
vm.step();
eq(vm.readCSR(0x342).lo, 2, "reserved AMO funct5 is illegal");

/* Sv39 AMO requires both read and write permission and sets A/D bits. */
vm = new RV64VM({ ramBase: 0x1000, ramSize: 0x20000, privilege: 0 });
RV64Sv39.install(vm);
vm.store64(W.fromUnsigned32(0x2000), W.fromUnsigned32((3 << 10) | 1));
vm.store64(W.fromUnsigned32(0x3000), W.fromUnsigned32((4 << 10) | 1));
vm.store64(W.fromUnsigned32(0x4028), W.fromUnsigned32((5 << 10) | 0x5b)); // U, R, X, V code page
vm.store64(W.fromUnsigned32(0x4030), W.fromUnsigned32((7 << 10) | 0x17)); // U, R, W, V
vm.store64(W.fromUnsigned32(0x7000), W.fromUnsigned32(4));
vm.writeCSR(0x180, W.create(0x80000000, 2));
vm.pc = W.fromUnsigned32(0x5000);
vm.store32(W.fromUnsigned32(0x5000), atomic(0, 8, 3, 1, 2, 0, 0));
vm.regs[1] = W.fromUnsigned32(0x6000);
vm.regs[2] = W.fromUnsigned32(6);
vm.step();
eq(vm.readCSR(0x342).lo, 0, "Sv39 AMO does not trap");
eq(vm.regs[3].lo, 4, "Sv39 AMO reads translated physical word");
eq(vm.load64(W.fromUnsigned32(0x7000)).lo, 10, "Sv39 AMO writes translated physical word");
var amoPte = vm.load64(W.fromUnsigned32(0x4030)).lo;
eq((amoPte >>> 6) & 1, 1, "Sv39 AMO sets accessed bit");
eq((amoPte >>> 7) & 1, 1, "Sv39 AMO sets dirty bit");

/* Sv39 rejects AMO when the leaf PTE is readable but not writable. */
vm = new RV64VM({ ramBase: 0x1000, ramSize: 0x20000, privilege: 0 });
RV64Sv39.install(vm);
vm.store64(W.fromUnsigned32(0x2000), W.fromUnsigned32((3 << 10) | 1));
vm.store64(W.fromUnsigned32(0x3000), W.fromUnsigned32((4 << 10) | 1));
vm.store64(W.fromUnsigned32(0x4028), W.fromUnsigned32((5 << 10) | 0x5b));
vm.store64(W.fromUnsigned32(0x4030), W.fromUnsigned32((7 << 10) | 0x13)); // U, R, V; no W
vm.writeCSR(0x180, W.create(0x80000000, 2));
vm.writeCSR(0x305, W.fromUnsigned32(0x1100));
vm.pc = W.fromUnsigned32(0x5000);
vm.store32(W.fromUnsigned32(0x5000), atomic(0, 8, 3, 1, 2, 0, 0));
vm.regs[1] = W.fromUnsigned32(0x6000);
vm.regs[2] = W.fromUnsigned32(1);
vm.step();
eq(vm.readCSR(0x342).lo, 15, "Sv39 AMO requires write permission");
eq(W.toHex(vm.readCSR(0x343)), "0x0000000000006000", "Sv39 AMO page-fault mtval");

print("PASS: RV64 A extension LR/SC, AMO.W/AMO.D operations, reservations, alignment traps, and Sv39 permissions");
