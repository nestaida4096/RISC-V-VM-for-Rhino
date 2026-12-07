/*
 * RV64 privileged-mode smoke tests.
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
var vm = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
vm.regs[1] = W.fromUnsigned32(0x1100);
vm.regs[2] = W.fromUnsigned32(8);
vm.regs[3] = W.fromUnsigned32(2);
vm.loadProgram([
    csr(0x300, 2, 1, 4),  // CSRRW x4,mstatus,x2
    csr(0x300, 3, 2, 5),  // CSRRS x5,mstatus,x3
    csr(0x300, 2, 3, 6),  // CSRRC x6,mstatus,x2
    csr(0x300, 8, 5, 7),  // CSRRWI x7,mstatus,8
    csr(0x300, 2, 6, 11), // CSRRSI x11,mstatus,2
    csr(0x300, 2, 7, 12), // CSRRCI x12,mstatus,2
    csr(0x305, 1, 1, 0),  // CSRRW x0,mtvec,x1
    0x00000073,            // ECALL from M-mode
    0x00700513,            // ADDI x10,x0,7
    0x00100073             // EBREAK test sentinel
]);
vm.store32(W.fromUnsigned32(0x1100), csr(0x342, 0, 2, 8)); // read mcause
vm.store32(W.fromUnsigned32(0x1104), csr(0x341, 0, 2, 9)); // read mepc
vm.store32(W.fromUnsigned32(0x1108), 0x00448493);          // addi x9,x9,4
vm.store32(W.fromUnsigned32(0x110c), csr(0x341, 9, 1, 0));// write mepc
vm.store32(W.fromUnsigned32(0x1110), 0x30200073);         // MRET
var result = vm.run(14);
assertEqual(result.halted, false, "MRET returns to post-ECALL instruction without halting");
assertEqual(vm.privilege, 3, "MRET privilege restoration");
assertEqual(vm.regs[4].lo, 0, "CSRRW old value");
assertEqual(vm.regs[5].lo, 8, "CSRRS old value");
assertEqual(vm.regs[6].lo, 10, "CSRRC old value");
assertEqual(vm.regs[7].lo, 2, "CSRRWI old value");
assertEqual(vm.regs[11].lo, 8, "CSRRSI old value");
assertEqual(vm.regs[12].lo, 10, "CSRRCI old value");
assertEqual(vm.regs[8].lo, 11, "M-mode ECALL cause");
assertEqual(vm.regs[9].lo, 0x1020, "M-mode trap return PC");
assertEqual(vm.regs[10].lo, 7, "execution resumes after ECALL");
assertEqual(vm.trapCount, 1, "single trap entry");

/* Machine scratch CSR is writable and readable by firmware trap code. */
var scratch = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
scratch.regs[1] = W.fromUnsigned32(0x12345678);
scratch.loadProgram([
    csr(0x340, 1, 1, 2), // CSRRW x2,mscratch,x1
    csr(0x340, 0, 2, 3), // CSRRS x3,mscratch,x0
    csr(0x340, 1, 1, 0), // CSRRW x0,mscratch,x1
    0x00100073
]);
scratch.run(4);
assertEqual(scratch.regs[2].lo, 0, "mscratch reset value");
assertEqual(scratch.regs[3].lo, 0x12345678, "mscratch CSRRS read");
assertEqual(scratch.readCSR(0x340).lo, 0x12345678, "mscratch CSR write");

/* U-mode ECALL delegation and SRET back to U-mode. */
var sv = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 0 });
sv.writeCSR(0x105, W.fromUnsigned32(0x1200));
sv.writeCSR(0x302, W.fromUnsigned32(1 << 8));
sv.store32(W.fromUnsigned32(0x1000), 0x00000073);
sv.store32(W.fromUnsigned32(0x1004), 0x00100073);
sv.store32(W.fromUnsigned32(0x1200), csr(0x142, 0, 2, 5));
sv.store32(W.fromUnsigned32(0x1204), csr(0x141, 0, 2, 6));
sv.store32(W.fromUnsigned32(0x1208), 0x00430313);
sv.store32(W.fromUnsigned32(0x120c), csr(0x141, 6, 1, 0));
sv.store32(W.fromUnsigned32(0x1210), 0x10200073);
sv.pc = W.fromUnsigned32(0x1000);
sv.run(6);
assertEqual(sv.regs[5].lo, 8, "delegated U-mode ECALL cause");
assertEqual(sv.regs[6].lo, 0x1004, "SRET return PC");
assertEqual(sv.privilege, 0, "SRET restores U-mode from SPP");
assertEqual(sv.lastTrap.delegated, true, "medeleg routing");

/* Trap-vector MODE and EPC low bits obey their WARL encodings. */
var warl = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
warl.writeCSR(0x305, W.fromUnsigned32(0x1103));
warl.writeCSR(0x105, W.fromUnsigned32(0x1202));
warl.writeCSR(0x341, W.fromUnsigned32(0x1005));
warl.writeCSR(0x141, W.fromUnsigned32(0x1007));
assertEqual(W.toHex(warl.readCSR(0x305)), "0x0000000000001100", "mtvec reserved MODE coerces to Direct");
assertEqual(W.toHex(warl.readCSR(0x105)), "0x0000000000001200", "stvec reserved MODE coerces to Direct");
assertEqual(W.toHex(warl.readCSR(0x341)), "0x0000000000001004", "mepc bit zero is hardwired zero");
assertEqual(W.toHex(warl.readCSR(0x141)), "0x0000000000001006", "sepc bit zero is hardwired zero");

/* mstatus.MPP is WARL and cannot retain the reserved privilege encoding 2. */
var mppWarL = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
mppWarL.writeCSR(0x300, W.fromUnsigned32(2 << 11));
assertEqual((mppWarL.readCSR(0x300).lo >>> 11) & 3, 0,
    "reserved MPP encoding is coerced to supported U-mode");

/* MRET returning below M-mode must clear MPRV. */
var mretMprv = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
mretMprv.writeCSR(0x300, W.fromUnsigned32((1 << 17) | (1 << 11)));
mretMprv.writeCSR(0x341, W.fromUnsigned32(0x1004));
mretMprv.store32(W.fromUnsigned32(0x1000), 0x30200073);
mretMprv.pc = W.fromUnsigned32(0x1000);
mretMprv.step();
assertEqual(mretMprv.privilege, 1, "MRET restores S-mode");
assertEqual((mretMprv.readCSR(0x300).lo >>> 17) & 1, 0, "MRET clears MPRV when returning below M-mode");
assertEqual(mretMprv.readCSR(0x300).hi, 0x0000000a, "MRET preserves RV64 SXL/UXL fields");

/* SRET returning to U-mode must clear MPRV. */
var sretMprv = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
sretMprv.writeCSR(0x300, W.fromUnsigned32(1 << 17));
sretMprv.writeCSR(0x141, W.fromUnsigned32(0x1004));
sretMprv.store32(W.fromUnsigned32(0x1000), 0x10200073);
sretMprv.pc = W.fromUnsigned32(0x1000);
sretMprv.step();
assertEqual(sretMprv.privilege, 0, "SRET restores U-mode");
assertEqual((sretMprv.readCSR(0x300).lo >>> 17) & 1, 0, "SRET clears MPRV when returning below M-mode");
assertEqual(sretMprv.readCSR(0x300).hi, 0x0000000a, "SRET preserves RV64 SXL/UXL fields");

/* TSR blocks SRET only when SRET is executed in S-mode. */
var tsr = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
tsr.writeCSR(0x300, W.fromUnsigned32(1 << 22));
tsr.writeCSR(0x305, W.fromUnsigned32(0x1100));
tsr.store32(W.fromUnsigned32(0x1000), 0x10200073);
tsr.store32(W.fromUnsigned32(0x1100), csr(0x342, 0, 2, 2));
tsr.store32(W.fromUnsigned32(0x1104), csr(0x343, 0, 2, 3));
tsr.store32(W.fromUnsigned32(0x1108), 0x00100073);
tsr.pc = W.fromUnsigned32(0x1000);
tsr.run(3);
assertEqual(tsr.regs[2].lo, 2, "TSR-blocked SRET raises illegal-instruction exception");
assertEqual(W.toHex(tsr.readCSR(0x343)), "0x0000000010200073", "TSR-blocked SRET mtval");

/* A misaligned LD must enter the load-address-misaligned exception handler. */
var fault = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
fault.writeCSR(0x305, W.fromUnsigned32(0x1300));
fault.store32(W.fromUnsigned32(0x1000), 0x00103083); // ld x1,1(x0)
fault.store32(W.fromUnsigned32(0x1300), csr(0x342, 0, 2, 2));
fault.store32(W.fromUnsigned32(0x1304), 0x00100073);
fault.pc = W.fromUnsigned32(0x1000);
fault.run(2);
assertEqual(fault.regs[2].lo, 4, "load address misaligned cause");
assertEqual(W.toHex(fault.readCSR(0x343)), "0x0000000000000001", "load fault address mtval");

/* MEDELEG exposes only exception causes implemented by this profile. */
var medelegWarl = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
medelegWarl.writeCSR(0x302, W.create(-1, -1));
assertEqual(medelegWarl.readCSR(0x302).lo >>> 0, 0x0000b3ff,
    "medeleg retains only supported delegatable exception causes");
assertEqual(medelegWarl.readCSR(0x302).hi, 0,
    "medeleg unsupported upper causes are read-only zero");

/* TVM blocks S-mode SATP reads and writes, but not M-mode accesses. */
var tvmSatpValue = W.create(0x80000000, 0x00012345);
var tvmRead = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
tvmRead.writeCSR(0x305, W.fromUnsigned32(0x1100));
tvmRead.writeCSR(0x180, tvmSatpValue);
tvmRead.writeCSR(0x300, W.fromUnsigned32(1 << 20));
var tvmReadInstruction = csr(0x180, 0, 2, 1); // CSRRS x1,satp,x0
tvmRead.store32(W.fromUnsigned32(0x1000), tvmReadInstruction);
tvmRead.pc = W.fromUnsigned32(0x1000);
tvmRead.step();
assertEqual(tvmRead.lastTrap.cause, 2, "TVM blocks S-mode SATP read");
assertEqual(tvmRead.lastTrap.from, 1, "TVM SATP read traps from S-mode");
assertEqual(tvmRead.privilege, 3, "TVM SATP read trap enters M-mode");
assertEqual(W.toHex(tvmRead.readCSR(0x180)), W.toHex(tvmSatpValue),
    "TVM SATP read leaves SATP unchanged");

var tvmWrite = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
tvmWrite.writeCSR(0x305, W.fromUnsigned32(0x1100));
tvmWrite.writeCSR(0x180, tvmSatpValue);
tvmWrite.writeCSR(0x300, W.fromUnsigned32(1 << 20));
tvmWrite.regs[1] = W.create(0x80000000, 0x00054321);
var tvmWriteInstruction = csr(0x180, 1, 1, 0); // CSRRW x0,satp,x1
tvmWrite.store32(W.fromUnsigned32(0x1000), tvmWriteInstruction);
tvmWrite.pc = W.fromUnsigned32(0x1000);
tvmWrite.step();
assertEqual(tvmWrite.lastTrap.cause, 2, "TVM blocks S-mode SATP write");
assertEqual(tvmWrite.lastTrap.from, 1, "TVM SATP write traps from S-mode");
assertEqual(W.toHex(tvmWrite.readCSR(0x180)), W.toHex(tvmSatpValue),
    "TVM SATP write leaves SATP unchanged");

/* CSR address privilege encoding is enforced for U-mode and S-mode accesses. */
var userCsrPrivilege = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 0 });
userCsrPrivilege.writeCSR(0x305, W.fromUnsigned32(0x1100));
var userSstatusInstruction = csr(0x100, 0, 2, 1); // CSRRS x1,sstatus,x0
userCsrPrivilege.store32(W.fromUnsigned32(0x1000), userSstatusInstruction);
userCsrPrivilege.pc = W.fromUnsigned32(0x1000);
userCsrPrivilege.step();
assertEqual(userCsrPrivilege.lastTrap.cause, 2, "U-mode cannot read S-mode sstatus");
assertEqual(userCsrPrivilege.lastTrap.from, 0, "U-mode CSR privilege trap origin");

var supervisorCsrPrivilege = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
supervisorCsrPrivilege.writeCSR(0x305, W.fromUnsigned32(0x1100));
var supervisorMstatusInstruction = csr(0x300, 0, 2, 1); // CSRRS x1,mstatus,x0
supervisorCsrPrivilege.store32(W.fromUnsigned32(0x1000), supervisorMstatusInstruction);
supervisorCsrPrivilege.pc = W.fromUnsigned32(0x1000);
supervisorCsrPrivilege.step();
assertEqual(supervisorCsrPrivilege.lastTrap.cause, 2, "S-mode cannot read M-mode mstatus");
assertEqual(supervisorCsrPrivilege.lastTrap.from, 1, "S-mode CSR privilege trap origin");

/* mcycle/minstret are writable 64-bit machine counters and read-only aliases. */
var counters = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
assertEqual(W.toHex(counters.readCSR(0xb00)), "0x0000000000000000", "mcycle reset value");
assertEqual(W.toHex(counters.readCSR(0xb02)), "0x0000000000000000", "minstret reset value");
counters.store32(W.fromUnsigned32(0x1000), 0x00100093); // addi x1,x0,1
counters.pc = W.fromUnsigned32(0x1000);
counters.step();
assertEqual(counters.readCSR(0xb00).lo, 1, "mcycle increments for an executed step");
assertEqual(counters.readCSR(0xb02).lo, 1, "minstret increments for a retired instruction");
assertEqual(W.toHex(counters.readCSR(0xc00)), W.toHex(counters.readCSR(0xb00)),
    "cycle aliases mcycle");
assertEqual(W.toHex(counters.readCSR(0xc02)), W.toHex(counters.readCSR(0xb02)),
    "instret aliases minstret");

/* Trap-taking instructions increment mcycle but do not increment minstret. */
counters.store32(W.fromUnsigned32(0x1004), 0x00000073); // ECALL
counters.pc = W.fromUnsigned32(0x1004);
counters.step();
assertEqual(counters.readCSR(0xb00).lo, 2, "mcycle increments on a trapping step");
assertEqual(counters.readCSR(0xb02).lo, 1, "ECALL does not retire");

/* Machine writes take effect after the writing instruction's counter update. */
counters.regs[2] = W.create(0x12345678, 0x9abcdef0);
counters.store32(W.fromUnsigned32(0x1008), csr(0xb00, 2, 1, 0)); // CSRRW x0,mcycle,x2
counters.pc = W.fromUnsigned32(0x1008);
counters.step();
assertEqual(W.toHex(counters.readCSR(0xb00)), "0x123456789abcdef0", "mcycle CSR write");
counters.regs[3] = W.fromUnsigned32(77);
counters.store32(W.fromUnsigned32(0x100c), csr(0xb02, 3, 1, 0)); // CSRRW x0,minstret,x3
counters.pc = W.fromUnsigned32(0x100c);
counters.step();
assertEqual(counters.readCSR(0xb02).lo, 77, "minstret CSR write is not incremented again");

/* S-mode counter access is controlled by mcounteren; U-mode is additionally gated by scounteren. */
var sCounterDenied = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
sCounterDenied.writeCSR(0x305, W.fromUnsigned32(0x1100));
sCounterDenied.store32(W.fromUnsigned32(0x1000), csr(0xc00, 0, 2, 1));
sCounterDenied.pc = W.fromUnsigned32(0x1000);
sCounterDenied.step();
assertEqual(sCounterDenied.lastTrap.cause, 2, "S-mode cycle access denied when mcounteren.CY=0");

var sCounterAllowed = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
sCounterAllowed.writeCSR(0x305, W.fromUnsigned32(0x1100));
sCounterAllowed.writeCSR(0x306, W.fromUnsigned32(1));
sCounterAllowed.store32(W.fromUnsigned32(0x1000), csr(0xc00, 0, 2, 1));
sCounterAllowed.pc = W.fromUnsigned32(0x1000);
sCounterAllowed.step();
assertEqual(sCounterAllowed.privilege, 1, "S-mode cycle access allowed by mcounteren.CY");
assertEqual(sCounterAllowed.regs[1].lo, 1, "S-mode reads current cycle count");

var uCounterDenied = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 0 });
uCounterDenied.writeCSR(0x305, W.fromUnsigned32(0x1100));
uCounterDenied.writeCSR(0x306, W.fromUnsigned32(1));
uCounterDenied.store32(W.fromUnsigned32(0x1000), csr(0xc00, 0, 2, 1));
uCounterDenied.pc = W.fromUnsigned32(0x1000);
uCounterDenied.step();
assertEqual(uCounterDenied.lastTrap.cause, 2, "U-mode cycle access denied when scounteren.CY=0");

/* Unsupported CSR accesses must raise illegal-instruction exceptions. */
var badCsr = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
badCsr.writeCSR(0x305, W.fromUnsigned32(0x1100));
var unsupportedCsrInstruction = csr(0x34a, 0, 2, 1);
badCsr.store32(W.fromUnsigned32(0x1000), unsupportedCsrInstruction);
badCsr.store32(W.fromUnsigned32(0x1100), csr(0x342, 0, 2, 2));
badCsr.store32(W.fromUnsigned32(0x1104), csr(0x343, 0, 2, 3));
badCsr.store32(W.fromUnsigned32(0x1108), 0x00100073);
badCsr.pc = W.fromUnsigned32(0x1000);
badCsr.run(3);
assertEqual(badCsr.regs[2].lo, 2, "unsupported CSR illegal-instruction cause");
assertEqual(W.toHex(badCsr.readCSR(0x343)), W.toHex(W.fromUnsigned32(unsupportedCsrInstruction)),
    "unsupported CSR mtval instruction");

/* Instruction fetch access faults must enter the machine trap handler. */
var fetchFault = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
fetchFault.writeCSR(0x305, W.fromUnsigned32(0x1100));
fetchFault.store32(W.fromUnsigned32(0x1100), csr(0x342, 0, 2, 4));
fetchFault.store32(W.fromUnsigned32(0x1104), csr(0x343, 0, 2, 5));
fetchFault.store32(W.fromUnsigned32(0x1108), 0x00100073);
fetchFault.pc = W.fromUnsigned32(0x4000);
fetchFault.run(3);
assertEqual(fetchFault.regs[4].lo, 1, "instruction access fault cause");
assertEqual(W.toHex(fetchFault.readCSR(0x343)), "0x0000000000004000",
    "instruction access fault mtval");

print("PASS: RV64 CSR operations, ECALL delegation, MRET/SRET, and synchronous exception traps");
