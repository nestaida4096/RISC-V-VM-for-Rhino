/*
 * RV64 M-extension instruction tests.
 * Run: java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/rv64-m-extension-smoke.js
 */
load("src/rv64-word.js");
load("src/rv64.js");
var W = RV64Word;
function eq(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
function rType(opcode, funct7, funct3, rd, rs1, rs2) {
    return ((funct7 & 127) << 25) | ((rs2 & 31) << 20) |
        ((rs1 & 31) << 15) | ((funct3 & 7) << 12) |
        ((rd & 31) << 7) | opcode;
}
function runInstruction(ins, a, b) {
    var vm = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
    vm.regs[1] = a;
    vm.regs[2] = b;
    vm.store32(W.fromUnsigned32(0x1000), ins);
    vm.pc = W.fromUnsigned32(0x1000);
    vm.step();
    return vm.regs[3];
}
function op(f3, a, b) { return runInstruction(rType(0x33, 1, f3, 3, 1, 2), a, b); }
function op32(f3, a, b) { return runInstruction(rType(0x3b, 1, f3, 3, 1, 2), a, b); }

eq(W.toHex(op(0, W.fromSigned32(-2), W.fromUnsigned32(3))),
    "0xfffffffffffffffa", "MUL low product");
eq(W.toHex(op(1, W.fromSigned32(-2), W.fromUnsigned32(3))),
    "0xffffffffffffffff", "MULH signed high product");
eq(W.toHex(op(2, W.fromSigned32(-2), W.fromUnsigned32(3))),
    "0xffffffffffffffff", "MULHSU mixed signedness high product");
eq(W.toHex(op(3, W.fromSigned32(-2), W.fromUnsigned32(3))),
    "0x0000000000000002", "MULHU unsigned high product");
eq(W.toHex(op(4, W.fromSigned32(-7), W.fromUnsigned32(3))),
    "0xfffffffffffffffe", "DIV signed quotient");
eq(W.toHex(op(6, W.fromSigned32(-7), W.fromUnsigned32(3))),
    "0xffffffffffffffff", "REM signed remainder");
eq(W.toHex(op(5, W.fromUnsigned32(20), W.fromUnsigned32(3))),
    "0x0000000000000006", "DIVU unsigned quotient");
eq(W.toHex(op(7, W.fromUnsigned32(20), W.fromUnsigned32(3))),
    "0x0000000000000002", "REMU unsigned remainder");
eq(W.toHex(op(4, W.fromSigned32(123), W.create(0, 0))),
    "0xffffffffffffffff", "DIV by zero");
eq(W.toHex(op(6, W.fromSigned32(123), W.create(0, 0))),
    "0x000000000000007b", "REM by zero");
eq(W.toHex(op(4, W.create(-2147483648, 0), W.create(-1, -1))),
    "0x8000000000000000", "DIV signed overflow");
eq(W.toHex(op(6, W.create(-2147483648, 0), W.create(-1, -1))),
    "0x0000000000000000", "REM signed overflow");

/* Full-width unsigned division and multiplication high halves. */
eq(W.toHex(op(5, W.create(-1, -1), W.fromUnsigned32(2))),
    "0x7fffffffffffffff", "DIVU 64-bit dividend");
eq(W.toHex(op(7, W.create(-1, -1), W.fromUnsigned32(2))),
    "0x0000000000000001", "REMU 64-bit dividend");
eq(W.toHex(op(3, W.create(-1, -1), W.create(-1, -1))),
    "0xfffffffffffffffe", "MULHU maximum operands");

/* RV64 word variants sign-extend their 32-bit results. */
eq(W.toHex(op32(0, W.fromUnsigned32(0x7fffffff), W.fromUnsigned32(2))),
    "0xfffffffffffffffe", "MULW sign extension");
eq(W.toHex(op32(4, W.fromSigned32(-7), W.fromUnsigned32(3))),
    "0xfffffffffffffffe", "DIVW signed quotient");
eq(W.toHex(op32(5, W.fromUnsigned32(0xffffffff), W.fromUnsigned32(2))),
    "0x000000007fffffff", "DIVUW unsigned quotient");
eq(W.toHex(op32(6, W.fromSigned32(-7), W.fromUnsigned32(3))),
    "0xffffffffffffffff", "REMW signed remainder");
eq(W.toHex(op32(7, W.fromUnsigned32(0xffffffff), W.fromUnsigned32(2))),
    "0x0000000000000001", "REMUW unsigned remainder");
eq(W.toHex(op32(4, W.fromSigned32(9), W.create(0, 0))),
    "0xffffffffffffffff", "DIVW by zero");
eq(W.toHex(op32(6, W.fromSigned32(9), W.create(0, 0))),
    "0x0000000000000009", "REMW by zero");

print("PASS: RV64 M extension MUL/MULH/MULHSU/MULHU, DIV/REM, and word variants");
