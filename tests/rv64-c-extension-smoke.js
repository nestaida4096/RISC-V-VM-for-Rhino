/*
 * RV64C compressed-instruction smoke tests.
 * Run with GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var W = RV64Word;
function eq(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
function makeVm() { return new RV64VM({ ramBase: 0x1000, ramSize: 0x10000 }); }
function put16(vm, address, value) { vm.store16(W.fromUnsigned32(address), value); }

/* C.NOP and C.ADDI advance by two bytes. */
var vm = makeVm();
put16(vm, 0x1000, 0x0001);
put16(vm, 0x1002, 0x0085); // C.ADDI x1, 1
vm.step();
eq(vm.pc.lo, 0x1002, "C.NOP advances PC by 2");
vm.step();
eq(vm.regs[1].lo, 1, "C.ADDI result");
eq(vm.pc.lo, 0x1004, "C.ADDI advances PC by 2");

/* A 32-bit instruction is legal at a halfword-aligned address. */
vm = makeVm();
put16(vm, 0x1000, 0x0001);
put16(vm, 0x1002, 0x0313); // low half of ADDI x6,x0,42
put16(vm, 0x1004, 0x02a0); // high half
vm.step();
vm.step();
eq(vm.regs[6].lo, 42, "32-bit instruction at PC mod 4 = 2");
eq(vm.pc.lo, 0x1006, "32-bit instruction advances PC by 4");

/* C.LI, C.ADDIW, C.MV and C.ADD. */
vm = makeVm();
put16(vm, 0x1000, 0x517d); // C.LI x2,-1
put16(vm, 0x1002, 0x32fd); // C.ADDIW x5,-1
put16(vm, 0x1004, 0x8192); // C.MV x3,x4
put16(vm, 0x1006, 0x9192); // C.ADD x3,x3,x4
vm.regs[4] = W.fromUnsigned32(9);
vm.step();
eq(W.toHex(vm.regs[2]), "0xffffffffffffffff", "C.LI sign extension");
vm.step();
eq(W.toHex(vm.regs[5]), "0xffffffffffffffff", "C.ADDIW sign extension");
vm.step();
eq(vm.regs[3].lo, 9, "C.MV");
vm.step();
eq(vm.regs[3].lo, 18, "C.ADD");

/* Compact loads and stores: C.LD, C.SD, C.LW, C.SW. */
vm = makeVm();
var dataAddress = W.fromUnsigned32(0x1800);
vm.store64(W.add(dataAddress, W.fromUnsigned32(8)), W.create(0x11223344, 0x55667788));
vm.regs[9] = dataAddress;
vm.regs[10] = W.fromUnsigned32(0xaabbccdd);
put16(vm, 0x1000, 0x6480); // C.LD x8,8(x9)
put16(vm, 0x1002, 0xe488); // C.SD x10,8(x9)
put16(vm, 0x1004, 0x4480); // C.LW x8,8(x9)
put16(vm, 0x1006, 0xc488); // C.SW x10,8(x9)
vm.step();
eq(W.toHex(vm.regs[8]), "0x1122334455667788", "C.LD");
vm.step();
eq(vm.load64(W.add(dataAddress, W.fromUnsigned32(8))).lo >>> 0, 0xaabbccdd, "C.SD");
vm.step();
eq(vm.regs[8].lo >>> 0, 0xaabbccdd, "C.LW");
vm.step();
eq(vm.load32(W.add(dataAddress, W.fromUnsigned32(8))) >>> 0, 0xaabbccdd, "C.SW");

/* C.ADDI4SPN, C.ADDI16SP, stack loads and stores. */
vm = makeVm();
vm.regs[2] = W.fromUnsigned32(0x1900);
put16(vm, 0x1000, 0x0040); // C.ADDI4SPN x8,sp,4
put16(vm, 0x1002, 0x6141); // C.ADDI16SP sp,16
put16(vm, 0x1004, 0x4092); // C.LWSP x1,4(sp)
put16(vm, 0x1006, 0xc20e); // C.SWSP x3,4(sp)
vm.store32(W.fromUnsigned32(0x1914), 0x12345678);
vm.regs[2] = W.fromUnsigned32(0x1900);
vm.step();
eq(vm.regs[8].lo, 0x1904, "C.ADDI4SPN");
vm.step();
eq(vm.regs[2].lo, 0x1910, "C.ADDI16SP");
vm.step();
eq(vm.regs[1].lo, 0x12345678, "C.LWSP");
vm.regs[2] = W.fromUnsigned32(0x1900);
vm.regs[3] = W.fromUnsigned32(0xdeadbeef);
vm.step();
eq(vm.load32(W.fromUnsigned32(0x1904)) >>> 0, 0xdeadbeef, "C.SWSP");

/* C.J and C.BEQZ redirect to halfword-aligned targets. */
vm = makeVm();
put16(vm, 0x1000, 0xa009); // C.J +2
put16(vm, 0x1002, 0x0001);
put16(vm, 0x1004, 0x0001);
vm.step();
eq(vm.pc.lo, 0x1002, "C.J target");
vm = makeVm();
put16(vm, 0x1000, 0xc009); // C.BEQZ x8,+2
put16(vm, 0x1002, 0x0001);
vm.regs[8] = W.fromUnsigned32(0);
vm.step();
eq(vm.pc.lo, 0x1002, "C.BEQZ target");

/* C.JR, C.JALR and C.EBREAK. */
vm = makeVm();
vm.regs[5] = W.fromUnsigned32(0x1008);
put16(vm, 0x1000, 0x8282); // C.JR x5
vm.step();
eq(vm.pc.lo, 0x1008, "C.JR target");
vm = makeVm();
vm.regs[5] = W.fromUnsigned32(0x1008);
put16(vm, 0x1000, 0x9282); // C.JALR x5
vm.step();
eq(vm.pc.lo, 0x1008, "C.JALR target");
eq(vm.regs[1].lo, 0x1002, "C.JALR link address");
vm = makeVm();
put16(vm, 0x1000, 0x9002); // C.EBREAK
vm.step();
eq(vm.readCSR(0x342).lo, 3, "C.EBREAK breakpoint trap");

/* Standard RV64C HINT encodings execute as no-ops, not illegal instructions. */
var hintEncodings = [
    0x4005, // C.LI x0,1
    0x6005, // C.LUI x0,1
    0x0006, // C.SLLI x0,1
    0x8006, // C.MV x0,x1
    0x9006  // C.ADD x0,x1
];
var hintIndex;
for (hintIndex = 0; hintIndex < hintEncodings.length; hintIndex++) {
    vm = makeVm();
    put16(vm, 0x1000, hintEncodings[hintIndex]);
    vm.regs[1] = W.fromUnsigned32(7);
    vm.step();
    eq(vm.pc.lo, 0x1002, "RVC HINT advances PC by 2: " + hintEncodings[hintIndex].toString(16));
    eq(vm.readCSR(0x342).lo, 0, "RVC HINT does not raise illegal-instruction trap: " +
        hintEncodings[hintIndex].toString(16));
}

/* Reserved compressed encodings trap as illegal instructions with raw mtval. */
vm = makeVm();
put16(vm, 0x1000, 0x0000);
vm.step();
eq(vm.readCSR(0x342).lo, 2, "reserved C encoding illegal-instruction trap");
eq(vm.readCSR(0x343).lo, 0, "reserved C encoding mtval");

/* C.LUI with rd=x0 and zero immediate is reserved, unlike the nonzero HINT form. */
vm = makeVm();
put16(vm, 0x1000, 0x6001);
vm.step();
eq(vm.readCSR(0x342).lo, 2, "reserved C.LUI x0,0 raises illegal-instruction trap");

/* IALIGN is 16 bits when C is present. */
vm = makeVm();
put16(vm, 0x1000, 0x0001);
vm.step();
vm.pc = W.fromUnsigned32(0x1002);
put16(vm, 0x1002, 0x0001);
vm.step();
eq(vm.readCSR(0x342).lo, 0, "PC with bit 1 set is not misaligned");

print("PASS: RV64C compressed decode, 16-bit PC advance, compact memory operations, control flow, and traps");
