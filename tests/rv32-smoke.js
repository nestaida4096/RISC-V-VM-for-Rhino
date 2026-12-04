/*
 * RV32I and RV32C smoke tests.
 * Run from the repository root with Rhino:
 *   tools\\run-rhino.bat tests\\rv32-smoke.js
 */
load("src/rv32.js");
function assertEqual(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
var vm = new RV32VM({ramSize:4096});
vm.loadProgram([
    0x04100093, 0x10000137, 0x00110023, 0x80000237,
    0x02a00293, 0x00522023, 0x00022303, 0x00100073
]);
var result = vm.run(32);
assertEqual(result.halted,true,"EBREAK halts VM");
assertEqual(result.steps,8,"RV32I instruction count");
assertEqual(vm.regs[1],65,"RV32I ADDI");
assertEqual(vm.regs[6],42,"RV32I LW");
assertEqual(vm.regs[0],0,"x0");
assertEqual(result.output,"A","UART output");

// C.LI x5, 7; C.ADDI x5, 1; C.SLLI x5, 1; C.EBREAK
var c = new RV32VM({ramSize:4096});
c.store16(c.ramBase,0x429d); // C.LI x5,7
c.store16(c.ramBase+2,0x0285); // C.ADDI x5,1
c.store16(c.ramBase+4,0x0292); // C.SLLI x5,1
c.store16(c.ramBase+6,0x9002); // C.EBREAK
c.pc=c.ramBase;
var cr=c.run(16);
assertEqual(cr.halted,true,"C.EBREAK halts VM");
assertEqual(c.regs[5],16,"RV32C immediate arithmetic");
assertEqual(cr.steps,4,"RV32C instruction count");
print("PASS: RV32I arithmetic, RAM load/store, UART TX, EBREAK, and RV32C immediate instructions");
