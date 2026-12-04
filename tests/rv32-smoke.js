/*
 * RV32I and RV32C smoke tests.
 * Run from the repository root with Rhino:
 *   tools\\run-rhino.bat tests\\rv32-smoke.js
 */
load("src/rv32.js");
function assertEqual(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
function assertU32Equal(actual, expected, label) {
    if ((actual >>> 0) !== (expected >>> 0)) {
        throw new Error("FAIL " + label + ": expected 0x" +
            (expected >>> 0).toString(16) + ", got 0x" +
            (actual >>> 0).toString(16));
    }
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
c.store16(c.ramBase+4,0x0286); // C.SLLI x5,1
c.store16(c.ramBase+6,0x9002); // C.EBREAK
c.pc=c.ramBase;
var cr=c.run(16);
assertEqual(cr.halted,true,"C.EBREAK halts VM");
assertEqual(c.regs[5],16,"RV32C immediate arithmetic");
assertEqual(cr.steps,4,"RV32C instruction count");

// C.LI x8,42; C.SWSP x8,0(sp); C.LWSP x9,0(sp); C.EBREAK
var m = new RV32VM({ramSize:4096});
m.regs[2] = m.ramBase + 0x100;
m.store16(m.ramBase,0x5429); // C.LI x8,-22 (signed 6-bit immediate)
m.store16(m.ramBase+2,0xc022); // C.SWSP x8,0(sp)
m.store16(m.ramBase+4,0x4482);
m.store16(m.ramBase+6,0x9002);
m.pc=m.ramBase;
var mr=m.run(16);
assertEqual(mr.halted,true,"compressed stack memory EBREAK");
assertEqual(m.regs[9],-22,"C.SWSP/C.LWSP round trip");
assertEqual(m.load32(m.ramBase+0x100),-22,"compressed store result");
// Load the privileged extension before exercising CSR instructions.
load("src/rv32-privileged.js");

// Exercise the architectural CSR instruction path, not only the helper methods.
var csrInstructionVm = new RV32VM({ramSize: 4096});
RV32Privileged.install(csrInstructionVm);
csrInstructionVm.privilege = 3;
csrInstructionVm.loadProgram([0x301022f3]); // CSRRS x5,misa,x0
csrInstructionVm.step();
assertU32Equal(csrInstructionVm.regs[5], 0x40001105,
    "CSRRS reads MISA through the instruction decoder");

// Privileged CSR aliases must access the named architectural state used by trap handling.
var privileged = new RV32VM({ramSize:4096});
RV32Privileged.install(privileged);
privileged.privilege = 1;
// Machine CSR reads must expose the same named state used by trap handling.
privileged._writeCSR(0x300, 0x00000088);
assertU32Equal(privileged._readCSR(0x300), 0x00000088, "MSTATUS reads named CSR state");
assertU32Equal(privileged._readCSR(0x301), 0x40001105, "MISA reads implemented ISA");
privileged._writeCSR(0x301, 0);
assertU32Equal(privileged._readCSR(0x301), 0x40001105, "MISA remains read-only");
privileged._writeCSR(0x302, 0x00000123);
assertU32Equal(privileged._readCSR(0x302), 0x00000123, "MEDELEG reads named CSR state");
privileged._writeCSR(0x303, 0x00000222);
assertU32Equal(privileged._readCSR(0x303), 0x00000222, "MIDELEG reads named CSR state");
privileged._writeCSR(0x105, 0x804010a8);
assertU32Equal(privileged.csrs.stvec,0x804010a8,"STVEC writes named CSR state");
assertU32Equal(privileged._readCSR(0x105),0x804010a8,"STVEC reads named CSR state");
privileged._writeCSR(0x141,0x80400088);
assertU32Equal(privileged.csrs.sepc,0x80400088,"SEPC writes named CSR state");
assertU32Equal(privileged._readCSR(0x141),0x80400088,"SEPC reads named CSR state");
privileged._writeCSR(0x142,12);
assertEqual(privileged.csrs.scause,12,"SCAUSE writes named CSR state");
assertEqual(privileged._readCSR(0x142),12,"SCAUSE reads named CSR state");
privileged._writeCSR(0x143,0x80400088);
assertU32Equal(privileged.csrs.stval,0x80400088,"STVAL writes named CSR state");
assertU32Equal(privileged._readCSR(0x143),0x80400088,"STVAL reads named CSR state");
// Delegate instruction page faults explicitly before testing the S-mode vector.
privileged._writeCSR(0x302, 1 << 12);
privileged.pc = 0x80400088;
privileged._takeTrap(12,0x80400088,false);
assertU32Equal(privileged.pc,0x804010a8,"delegated instruction page fault uses STVEC");
assertU32Equal(privileged.csrs.sepc,0x80400088,"delegated instruction page fault records SEPC");
assertEqual(privileged.csrs.scause,12,"delegated instruction page fault records SCAUSE");
assertU32Equal(privileged.csrs.stval,0x80400088,"delegated instruction page fault records STVAL");

// AMO and invalid PTE permission failures must use architectural page-fault causes.
load("src/sv32.js");
var amoVm = new RV32VM({ramSize: 65536});
RV32Privileged.install(amoVm);
RV32Sv32.install(amoVm);
var rootPageTable = amoVm.ramBase + 0x1000;
var secondPageTable = amoVm.ramBase + 0x2000;
var readOnlyPhysicalPage = amoVm.ramBase + 0x3000;
var amoVirtualAddress = 0x40000000;
var invalidNonLeafAddress = 0x40400000;
amoVm.store32(rootPageTable + 256 * 4,
    (((secondPageTable >>> 12) << 10) | 1) >>> 0);
amoVm.store32(secondPageTable,
    (((readOnlyPhysicalPage >>> 12) << 10) | 0x4b) >>> 0); // V/R/X/A, no W
amoVm.store32(readOnlyPhysicalPage, 0x007322af); // AMOADD.W x5,x7,(x6)
// A non-leaf PTE with the reserved A bit set must be rejected.
amoVm.store32(rootPageTable + 257 * 4,
    (((secondPageTable >>> 12) << 10) | 0x41) >>> 0); // V + reserved A
amoVm.csrs.satp = (0x80000000 | (rootPageTable >>> 12)) | 0;
amoVm.privilege = 1;
assertU32Equal(amoVm.translateAddress(amoVirtualAddress, "load"),
    readOnlyPhysicalPage, "Sv32 read-only mapping permits load");
var amoFault = false;
try {
    amoVm.translateAddress(amoVirtualAddress, "amo");
} catch (error) {
    amoFault = !!error.rv32PageFault;
}
assertEqual(amoFault, true, "Sv32 AMO rejects read-only mapping");
assertEqual(amoVm.csrs.scause, 15, "Sv32 AMO permission failure is Store Page Fault");
assertU32Equal(amoVm.csrs.stval, amoVirtualAddress,
    "Sv32 AMO Store Page Fault records virtual address");
// Verify the privileged decoder requests AMO permissions before the memory operation.
amoVm.pc = amoVirtualAddress;
amoVm.regs[6] = amoVirtualAddress;
amoVm.regs[7] = 1;
amoVm.step();
assertEqual(amoVm.csrs.scause, 15,
    "AMO instruction reports Store Page Fault on read-only page");
assertU32Equal(amoVm.csrs.stval, amoVirtualAddress,
    "AMO instruction records faulting virtual address");
var nonLeafFault = false;
try {
    amoVm.translateAddress(invalidNonLeafAddress, "load");
} catch (error) {
    nonLeafFault = !!error.rv32PageFault;
}
assertEqual(nonLeafFault, true, "Sv32 rejects reserved non-leaf PTE flags");
assertEqual(amoVm.csrs.scause, 13, "Invalid non-leaf PTE raises Load Page Fault");

// The generated DTB must advertise the same RV32IMAC ISA as the CPU model.
load("src/fdt.js");
function containsAscii(bytes, text) {
    var i, j, matched;
    for (i = 0; i <= bytes.length - text.length; i++) {
        matched = true;
        for (j = 0; j < text.length; j++) {
            if ((bytes[i + j] & 255) !== (text.charCodeAt(j) & 255)) {
                matched = false;
                break;
            }
        }
        if (matched) return true;
    }
    return false;
}
var dtb = RV32FDT.createLinuxDTB({});
assertEqual(containsAscii(dtb, "rv32imac_zicntr_zicsr_zifencei"), true,
    "DTB ISA string advertises RV32C");
assertEqual(containsAscii(dtb, "i\0m\0a\0c\0zicntr\0zicsr\0zifencei\0"), true,
    "DTB ISA extension list advertises C");
print("PASS: RV32I/RV32C execution, privileged CSR/trap state, and DTB ISA");

