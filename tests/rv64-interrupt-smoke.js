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

/* MIDELEG exposes only the implemented delegatable supervisor interrupt causes. */
var delegationMask = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
delegationMask.writeCSR(0x303, W.create(-1, -1));
assertEqual(delegationMask.readCSR(0x303).hi, 0, "MIDELEG upper reserved bits read as zero");
assertEqual(delegationMask.readCSR(0x303).lo, 0x222,
    "MIDELEG supports SSIP, STIP and SEIP only");
delegationMask.writeCSR(0x303, W.fromUnsigned32(1 << 11));
assertEqual(delegationMask.readCSR(0x303).lo, 0,
    "MIDELEG machine external interrupt bit is read-only zero");

/* MEDELEG reserves machine ECALL and the unimplemented double-trap cause. */
var exceptionDelegation = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
exceptionDelegation.writeCSR(0x302, W.create(0, -1));
assertEqual((exceptionDelegation.readCSR(0x302).lo >>> 11) & 1, 0,
    "MEDELEG machine ECALL bit is read-only zero");
assertEqual((exceptionDelegation.readCSR(0x302).lo >>> 16) & 1, 0,
    "MEDELEG double-trap bit is read-only zero");

/* MIE reports only the six interrupt sources implemented by this machine. */
var interruptEnableMask = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
interruptEnableMask.writeCSR(0x304, W.create(-1, -1));
assertEqual(interruptEnableMask.readCSR(0x304).hi, 0,
    "MIE upper unimplemented bits read as zero");
assertEqual(interruptEnableMask.readCSR(0x304).lo, 0xaaa,
    "MIE supports the six implemented interrupt sources");

/* MTIP/MEIP are hardware-owned; SSIP, STIP and software SEIP are writable. */
var mipAccess = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
mipAccess.setInterrupt(7, true);
mipAccess.setInterrupt(11, true);
mipAccess.writeCSR(0x344, W.create(-1, -1));
assertEqual(mipAccess.readCSR(0x344).hi, 0,
    "MIP upper unimplemented bits remain zero");
assertEqual(mipAccess.readCSR(0x344).lo, 0xaa2,
    "MIP combines writable SSIP/STIP/SEIP with hardware MTIP/MEIP");
mipAccess.writeCSR(0x344, W.fromUnsigned32(0));
assertEqual(mipAccess.readCSR(0x344).lo, 0x880,
    "MIP writes cannot clear hardware-pending interrupts");

/* SIP writes are limited to delegated software-writable SSIP and SEIP fields. */
var sipAccess = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
sipAccess.writeCSR(0x303, W.fromUnsigned32(0x222));
sipAccess.writeCSR(0x144, W.fromUnsigned32(0x222));
assertEqual(sipAccess.readCSR(0x144).lo, 0x202,
    "SIP writes SSIP and SEIP but cannot set read-only STIP");

/* M-mode software must be able to inject a delegated supervisor timer interrupt. */
var supervisorTimer = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 3 });
supervisorTimer.writeCSR(0x105, W.fromUnsigned32(0x1600));
supervisorTimer.writeCSR(0x303, W.fromUnsigned32(1 << 5));
supervisorTimer.writeCSR(0x304, W.fromUnsigned32(1 << 5));
supervisorTimer.writeCSR(0x300, W.fromUnsigned32(1 << 1)); // SIE
supervisorTimer.writeCSR(0x344, W.fromUnsigned32(1 << 5)); // M-mode sets STIP
assertEqual(supervisorTimer.readCSR(0x344).lo, 1 << 5,
    "M-mode mip write sets STIP");
assertEqual(supervisorTimer.readCSR(0x144).lo, 1 << 5,
    "delegated STIP is visible through sip");
supervisorTimer.store32(W.fromUnsigned32(0x1000), 0x00100093);
supervisorTimer.store32(W.fromUnsigned32(0x1600), csr(0x142, 0, 2, 3));
supervisorTimer.store32(W.fromUnsigned32(0x1604), 0x00100073);
supervisorTimer.pc = W.fromUnsigned32(0x1000);
supervisorTimer.privilege = 1;
supervisorTimer.step();
assertEqual(supervisorTimer.privilege, 1, "STIP is delivered to S-mode");
assertEqual(supervisorTimer.lastTrap.cause, 5, "supervisor timer interrupt cause");
assertEqual(supervisorTimer.lastTrap.delegated, true,
    "supervisor timer interrupt follows MIDELEG");
assertEqual(supervisorTimer.lastTrap.interrupt, true,
    "supervisor timer cause 5 is marked as an interrupt, not a synchronous exception");
supervisorTimer.privilege = 3;
supervisorTimer.writeCSR(0x344, W.fromUnsigned32(0));
assertEqual(supervisorTimer.readCSR(0x344).lo, 0,
    "M-mode can clear software-pending STIP");

/* S-mode cannot write the machine-owned STIP field through the SIP alias. */
var sipTimerAccess = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
sipTimerAccess.writeCSR(0x303, W.fromUnsigned32(1 << 5));
sipTimerAccess.writeCSR(0x144, W.fromUnsigned32(1 << 5));
assertEqual(sipTimerAccess.readCSR(0x144).lo, 0,
    "S-mode SIP write cannot set STIP");


/* A synchronous misaligned load also uses cause 4, but must not set the interrupt flag. */
var misalignedLoad = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 3 });
misalignedLoad.writeCSR(0x105, W.fromUnsigned32(0x1600));
misalignedLoad.writeCSR(0x302, W.fromUnsigned32(1 << 4));
misalignedLoad.store32(W.fromUnsigned32(0x1000), 0x00012083); // lw x1,0(x2)
misalignedLoad.regs[2] = W.fromUnsigned32(0x1001);
misalignedLoad.pc = W.fromUnsigned32(0x1000);
misalignedLoad.privilege = 1;
misalignedLoad.step();
assertEqual(misalignedLoad.privilege, 1, "misaligned load exception is delegated to S-mode");
assertEqual(misalignedLoad.lastTrap.cause, 4, "misaligned load uses cause 4");
assertEqual(misalignedLoad.lastTrap.interrupt, false,
    "synchronous cause 4 is not marked as an interrupt");
assertEqual(misalignedLoad.lastTrap.delegated, true,
    "misaligned load follows MEDELEG");
assertEqual(misalignedLoad.lastTrap.value.lo >>> 0, 0x1001,
    "misaligned load records the faulting virtual address");

/* Cause 5 is also used by a synchronous load access fault; only STIP has interrupt=true. */
var accessFaultLoad = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 3 });
accessFaultLoad.writeCSR(0x105, W.fromUnsigned32(0x1600));
accessFaultLoad.writeCSR(0x302, W.fromUnsigned32(1 << 5));
accessFaultLoad.store32(W.fromUnsigned32(0x1000), 0x00012083); // lw x1,0(x2)
accessFaultLoad.regs[2] = W.fromUnsigned32(0x3000); // First byte beyond RAM.
accessFaultLoad.pc = W.fromUnsigned32(0x1000);
accessFaultLoad.privilege = 1;
accessFaultLoad.step();
assertEqual(accessFaultLoad.privilege, 1, "load access fault is delegated to S-mode");
assertEqual(accessFaultLoad.lastTrap.cause, 5, "load access fault uses cause 5");
assertEqual(accessFaultLoad.lastTrap.interrupt, false,
    "synchronous cause 5 is not marked as an interrupt");
assertEqual(accessFaultLoad.lastTrap.delegated, true,
    "load access fault follows MEDELEG");
assertEqual(accessFaultLoad.lastTrap.value.lo >>> 0, 0x3000,
    "load access fault records the inaccessible address");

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
machine.run(2);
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
supervisor.run(2);
assertEqual(supervisor.regs[3].hi | 0, -2147483648, "interrupt flag in scause high bit");
assertEqual(supervisor.regs[3].lo, 9, "supervisor external interrupt cause");
assertEqual(supervisor.lastTrap.delegated, true, "supervisor interrupt delegation");
assertEqual(supervisor.privilege, 1, "delegated interrupt enters S-mode");

/* A delegated supervisor interrupt must remain masked in M-mode. */
var delegatedInMachine = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
delegatedInMachine.writeCSR(0x305, W.fromUnsigned32(0x1400));
delegatedInMachine.writeCSR(0x105, W.fromUnsigned32(0x1500));
delegatedInMachine.writeCSR(0x303, W.fromUnsigned32(1 << 1));
delegatedInMachine.writeCSR(0x304, W.fromUnsigned32(1 << 1));
delegatedInMachine.writeCSR(0x300, W.fromUnsigned32((1 << 3) | (1 << 1)));
delegatedInMachine.store32(W.fromUnsigned32(0x1000), 0x00100093); // addi x1,x0,1
delegatedInMachine.store32(W.fromUnsigned32(0x1004), 0x00200093); // addi x1,x0,2
delegatedInMachine.store32(W.fromUnsigned32(0x1500), 0x00100073);
delegatedInMachine.pc = W.fromUnsigned32(0x1000);
delegatedInMachine.setInterrupt(1, true);
delegatedInMachine.step();
assertEqual(delegatedInMachine.privilege, 3, "delegated interrupt remains masked in M-mode");
assertEqual(delegatedInMachine.trapCount, 0, "no M-mode trap for delegated S-mode interrupt");
assertEqual(delegatedInMachine.regs[1].lo, 1, "M-mode instruction executes while delegated interrupt is pending");
delegatedInMachine.privilege = 1;
delegatedInMachine.step();
assertEqual(delegatedInMachine.privilege, 1, "delegated interrupt is delivered after entering S-mode");
assertEqual(delegatedInMachine.lastTrap.cause, 1, "delegated supervisor software interrupt cause");
assertEqual(delegatedInMachine.lastTrap.interrupt, true, "delegated interrupt metadata");
assertEqual(delegatedInMachine.lastTrap.delegated, true, "delegated interrupt enters S-mode trap handling");
assertEqual(delegatedInMachine.pc.lo, 0x1500, "delegated interrupt uses stvec");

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
