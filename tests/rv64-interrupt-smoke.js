/*
 * RV64 machine/supervisor interrupt delivery smoke tests.
 * Run with the GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
function assertEqual(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
function csr(csrNumber, rs1, funct3, rd) {
    return ((csrNumber & 4095) << 20) | ((rs1 & 31) << 15) |
        ((funct3 & 7) << 12) | ((rd & 31) << 7) | 0x73;
}
var W = RV64Word;

/* M-mode external interrupt: MIE, mie.MEIE and mip.MEIP are all required. */
var machine = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
machine.writeCSR(0x305, W.fromUnsigned32(0x1100));
machine.writeCSR(0x304, W.fromUnsigned32(1 << 11));
machine.writeCSR(0x300, W.fromUnsigned32(1 << 3));
machine.store32(W.fromUnsigned32(0x1000), 0x00100093); // addi x1,x0,1
machine.store32(W.fromUnsigned32(0x1004), 0x00100073);
machine.store32(W.fromUnsigned32(0x1100), csr(0x342, 0, 2, 2));
machine.store32(W.fromUnsigned32(0x1104), 0x00100073);
machine.pc = W.fromUnsigned32(0x1000);
machine.setInterrupt(11, true);
machine.run(8);
assertEqual(machine.regs[1].lo, 0, "interrupt taken before next instruction");
assertEqual(machine.regs[2].hi | 0, -2147483648, "interrupt flag in mcause high bit");
assertEqual(machine.regs[2].lo, 11, "machine external interrupt cause");
assertEqual(machine.lastTrap.interrupt, true, "machine interrupt trap metadata");

/* Delegated supervisor external interrupt is taken while executing U-mode. */
var supervisor = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 0 });
supervisor.writeCSR(0x105, W.fromUnsigned32(0x1200));
supervisor.writeCSR(0x303, W.fromUnsigned32(1 << 9));
supervisor.writeCSR(0x304, W.fromUnsigned32(1 << 9));
supervisor.writeCSR(0x300, W.fromUnsigned32(1 << 1));
supervisor.store32(W.fromUnsigned32(0x1000), 0x00100093);
supervisor.store32(W.fromUnsigned32(0x1200), csr(0x142, 0, 2, 3));
supervisor.store32(W.fromUnsigned32(0x1204), 0x00100073);
supervisor.pc = W.fromUnsigned32(0x1000);
supervisor.setInterrupt(9, true);
supervisor.run(8);
assertEqual(supervisor.regs[3].hi | 0, -2147483648, "interrupt flag in scause high bit");
assertEqual(supervisor.regs[3].lo, 9, "supervisor external interrupt cause");
assertEqual(supervisor.lastTrap.delegated, true, "supervisor interrupt delegation");
assertEqual(supervisor.privilege, 1, "delegated interrupt enters S-mode");

/* Vectored mtvec adds four times the interrupt cause to BASE. */
var vectored = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
vectored.writeCSR(0x305, W.fromUnsigned32(0x1301));
vectored.writeCSR(0x304, W.fromUnsigned32(1 << 7));
vectored.writeCSR(0x300, W.fromUnsigned32(1 << 3));
vectored.store32(W.fromUnsigned32(0x131c), 0x00100073); // BASE + 4*7
vectored.pc = W.fromUnsigned32(0x1000);
vectored.setInterrupt(7, true);
vectored.step();
assertEqual(W.toHex(vectored.pc), "0x000000000000131c", "vectored interrupt target");
print("PASS: RV64 machine/supervisor interrupt enable, delegation, mcause/scause, and vectored mtvec");
