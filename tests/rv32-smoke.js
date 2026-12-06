/*
 * Smoke test for src/rv32.js.
 * Run from the repository root with the configured GraalJS host runner:
 *   java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/rv32-smoke.js
 */
load("src/rv32.js");

function assertEqual(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}

var vm = new RV32VM({
    ramSize: 4096
});

// addi x1,x0,65
// lui  x2,0x10000       ; UART TX at 0x10000000
// sb   x1,0(x2)         ; output 'A'
// lui  x4,0x80000       ; RAM base at 0x80000000
// addi x5,x0,42
// sw   x5,0(x4)
// lw   x6,0(x4)
// ebreak
vm.loadProgram([
    0x04100093,
    0x10000137,
    0x00110023,
    0x80000237,
    0x02a00293,
    0x00522023,
    0x00022303,
    0x00100073
]);

var result = vm.run(32);

assertEqual(result.halted, true, "EBREAK halts VM");
assertEqual(result.steps, 8, "instruction count");
assertEqual(vm.regs[1], 65, "ADDI result");
assertEqual(vm.regs[6], 42, "LW result");
assertEqual(vm.regs[0], 0, "x0 remains zero");
assertEqual(result.output, "A", "UART output");

print("PASS: RV32I arithmetic, RAM load/store, UART TX, and EBREAK");
