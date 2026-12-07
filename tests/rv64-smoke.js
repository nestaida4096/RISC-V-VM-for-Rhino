/*
 * RV64I base integer instruction smoke tests.
 * Run: java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/rv64-smoke.js
 */
load("src/rv64-word.js");
load("src/rv64.js");
function assertEqual(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
var W = RV64Word;
var vm = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
/* addi x1,x0,5; addi x2,x0,7; add x3,x1,x2; addiw x4,x3,-2;
 * slli x5,x3,32; sd x5,0(x0+0x1100); ld x6,0(x0+0x1100); ebreak
 */
vm.loadProgram([
    0x00500093,
    0x00700113,
    0x002081b3,
    0xffe1821b,
    0x02019293,
    0x10503023,
    0x10003303,
    0x00100073
]);
/* Use a second program with explicit RAM-base address in x7 for load/store. */
vm.regs[7] = W.fromUnsigned32(0x1100);
vm.store64(W.fromUnsigned32(0x1100), W.create(0, 0));
/* Correct the two memory instructions to use x7 as their base. */
vm.store32(W.fromUnsigned32(0x1014), 0x0053b023); // sd x5,0(x7)
vm.store32(W.fromUnsigned32(0x1018), 0x0003b303); // ld x6,0(x7)
var result = vm.run(8);
assertEqual(result.halted, false, "EBREAK enters trap instead of halting");
assertEqual(vm.readCSR(0x342).lo, 3, "EBREAK breakpoint cause");
assertEqual(vm.readCSR(0x341).lo, 0x101c, "EBREAK faulting PC");
assertEqual(vm.regs[3].lo, 12, "ADD");
assertEqual(W.toHex(vm.regs[4]), "0x000000000000000a", "ADDIW sign extension");
assertEqual(W.toHex(vm.regs[5]), "0x0000000c00000000", "SLLI 32");
assertEqual(W.equal(vm.regs[5], vm.regs[6]), true, "SD/LD round trip");
assertEqual(vm.regs[0].lo, 0, "x0");
print("PASS: RV64I arithmetic, word operations, shifts, branches-ready PC, and 64-bit memory");
