/*
 * RV64 64-bit pair arithmetic tests.
 * Run with the configured GraalJS host runner:
 *   java -cp ".\\target\\classes;.\\target\\graaljs\\lib\\*" GraalJsRunner tests/rv64-word-smoke.js
 */
load("src/rv64-word.js");

function assertEqual(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}

var W = RV64Word;
var a = W.create(0x12345678, 0xffffffff);
var b = W.create(0, 1);
var result;

result = W.add(a, b);
assertEqual(W.toHex(result), "0x1234567900000000", "addition carry");
result = W.subtract(result, b);
assertEqual(W.equal(result, a), true, "subtraction borrow");
assertEqual(W.toHex(W.negate(W.create(0, 1))), "0xffffffffffffffff", "two's complement negate");
assertEqual(W.toHex(W.shiftLeft(W.create(0, 1), 32)), "0x0000000100000000", "shift left 32");
assertEqual(W.toHex(W.shiftLeft(W.create(1, 0), 63)), "0x0000000000000000", "shift left overflow");
assertEqual(W.toHex(W.shiftRightUnsigned(W.create(-2147483648, 0), 1)),
    "0x4000000000000000", "logical right shift");
assertEqual(W.toHex(W.shiftRightSigned(W.create(-2147483648, 0), 1)),
    "0xc000000000000000", "arithmetic right shift");
assertEqual(W.compareUnsigned(W.create(-1, 0), W.create(0, -1)), 1, "unsigned comparison high word");
assertEqual(W.compareSigned(W.create(-1, 0), W.create(0, -1)), -1, "signed comparison");
assertEqual(W.toHex(W.fromSigned32(-1)), "0xffffffffffffffff", "sign extension");
assertEqual(W.toHex(W.fromUnsigned32(-1)), "0x00000000ffffffff", "zero extension");
assertEqual(W.isZero(W.create(0, 0)), true, "zero detection");

print("PASS: RV64 64-bit pair arithmetic, shifts, comparisons, and extension");
