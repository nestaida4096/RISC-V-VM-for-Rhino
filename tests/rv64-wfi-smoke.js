/*
 * RV64 WFI and supervisor counter-enable smoke tests.
 * Run: java -cp "target/classes:target/graaljs/lib/*" GraalJsRunner tests/rv64-wfi-smoke.js
 */
load("src/rv64-word.js");
load("src/rv64.js");
function assertEqual(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}
var W = RV64Word;

/* WFI may legally act as a NOP; execution continues and device ticks remain per-step. */
var machine = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
machine.store32(W.fromUnsigned32(0x1000), 0x10500073); // WFI
machine.store32(W.fromUnsigned32(0x1004), 0x00100093); // ADDI x1,x0,1
machine.store32(W.fromUnsigned32(0x1008), 0x00100073); // EBREAK
machine.pc = W.fromUnsigned32(0x1000);
machine.run(3);
assertEqual(machine.regs[1].lo, 1, "M-mode continues after WFI");
assertEqual(machine.trapCount, 1, "WFI does not raise illegal-instruction trap");
assertEqual(machine.lastTrap.cause, 3, "only following EBREAK traps");

/* S-mode WFI is legal when mstatus.TW=0. */
var supervisor = new RV64VM({ ramBase: 0x2000, ramSize: 4096, privilege: 1 });
supervisor.store32(W.fromUnsigned32(0x2000), 0x10500073);
supervisor.store32(W.fromUnsigned32(0x2004), 0x00100093);
supervisor.pc = W.fromUnsigned32(0x2000);
supervisor.run(2);
assertEqual(supervisor.regs[1].lo, 1, "S-mode WFI continues when TW=0");
assertEqual(supervisor.trapCount, 0, "S-mode WFI does not trap when TW=0");

/* mstatus.TW makes WFI illegal below M-mode. */
var restricted = new RV64VM({ ramBase: 0x3000, ramSize: 4096, privilege: 1 });
restricted.writeCSR(0x300, W.fromUnsigned32(1 << 21));
restricted.store32(W.fromUnsigned32(0x3000), 0x10500073);
restricted.pc = W.fromUnsigned32(0x3000);
restricted.step();
assertEqual(restricted.trapCount, 1, "TW-prohibited WFI traps");
assertEqual(restricted.lastTrap.cause, 2, "TW-prohibited WFI raises illegal instruction");

/* scounteren exists but remains WARL zero because counters are not implemented. */
var counters = new RV64VM({ ramBase: 0x4000, ramSize: 4096 });
assertEqual(counters.readCSR(0x106).lo, 0, "scounteren reads zero");
counters.writeCSR(0x106, W.fromUnsigned32(0xffffffff));
assertEqual(counters.readCSR(0x106).lo, 0, "scounteren writes remain zero");
print("PASS: RV64 WFI behavior, mstatus.TW restriction, and scounteren WARL behavior");
