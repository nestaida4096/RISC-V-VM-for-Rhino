/*
 * Supervisor sscratch CSR smoke test.
 * Run: java -cp "target/classes:target/graaljs/lib/*" GraalJsRunner tests/rv64-sscratch-smoke.js
 */
load("src/rv64-word.js");
load("src/rv64.js");
var W = RV64Word;
function eq(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}

/* M-mode may access sscratch; exercise the actual CSR instruction decoder. */
var vm = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
vm.store32(W.fromUnsigned32(0x1000), 0x05500113); // ADDI x2,x0,0x55
vm.store32(W.fromUnsigned32(0x1004), 0x140110f3); // CSRRW x1,sscratch,x2
vm.store32(W.fromUnsigned32(0x1008), 0x140021f3); // CSRRS x3,sscratch,x0
vm.store32(W.fromUnsigned32(0x100c), 0x00100073); // EBREAK
vm.pc = W.fromUnsigned32(0x1000);
vm.run(4);
eq(vm.regs[1].lo, 0, "CSRRW returns old sscratch");
eq(vm.regs[3].lo, 0x55, "CSRRS reads written sscratch");
eq(vm.readCSR(0x140).lo, 0x55, "sscratch retains value");
eq(vm.trapCount, 1, "only EBREAK traps");
eq(vm.lastTrap.cause, 3, "final trap is breakpoint");

/* Supervisor mode can also access its own sscratch CSR. */
var supervisor = new RV64VM({ ramBase: 0x2000, ramSize: 4096, privilege: 1 });
supervisor.writeCSR(0x140, W.fromUnsigned32(0x1234));
eq(supervisor.readCSR(0x140).lo, 0x1234, "S-mode sscratch read/write");
print("PASS: RV64 sscratch CSR availability, M/S-mode access, and instruction execution");
