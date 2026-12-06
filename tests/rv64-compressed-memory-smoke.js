/*
 * RV64C compact-register load/store immediate tests.
 * Run: java -cp "target/classes:target/graaljs/lib/*" GraalJsRunner tests/rv64-compressed-memory-smoke.js
 */
load("src/rv64-word.js");
load("src/rv64.js");
function assertEqual(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}
var W = RV64Word;
var vm = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
var base = W.fromUnsigned32(0x1100);
var data = W.create(0x12345678, 0x89abcdef);
vm.regs[9] = base;
vm.regs[15] = data;

/* C.SD x15,128(x9); C.LD x15,128(x9); EBREAK */
vm.store16(W.fromUnsigned32(0x1000), 0xe0dc);
vm.store16(W.fromUnsigned32(0x1002), 0x60dc);
vm.store32(W.fromUnsigned32(0x1004), 0x00100073);
vm.store64(W.fromUnsigned32(0x1180), W.create(0, 0));
vm.run(3);
assertEqual(W.equal(vm.load64(W.fromUnsigned32(0x1180)), data), true,
    "C.SD uses uimm[7:6] mapping");
assertEqual(W.equal(vm.regs[15], data), true,
    "C.LD uses uimm[7:6] mapping");
assertEqual(vm.readCSR(0x342).lo, 3, "EBREAK after compressed LD");

/* Regression: C.SW/C.LW retain the distinct uimm[2] mapping. */
var vm32 = new RV64VM({ ramBase: 0x2000, ramSize: 4096 });
vm32.regs[9] = W.fromUnsigned32(0x2100);
vm32.regs[15] = W.fromUnsigned32(0x76543210);
vm32.store16(W.fromUnsigned32(0x2000), 0xc0dc); // C.SW x15,4(x9)
vm32.store16(W.fromUnsigned32(0x2002), 0x40dc); // C.LW x15,4(x9)
vm32.store32(W.fromUnsigned32(0x2004), 0x00100073);
vm32.store32(W.fromUnsigned32(0x2104), 0);
vm32.run(3);
assertEqual(vm32.load32(W.fromUnsigned32(0x2104)), 0x76543210,
    "C.SW retains uimm[2] mapping");
assertEqual(vm32.regs[15].lo, 0x76543210,
    "C.LW retains uimm[2] mapping");
print("PASS: RV64C C.LD/C.SD offset decoding and C.LW/C.SW regression");
