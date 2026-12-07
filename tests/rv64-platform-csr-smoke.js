/*
 * RV64 platform-identification and XLEN status CSR smoke tests.
 * Run with GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var W = RV64Word;
function eq(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}
function csr(csrNumber, rs1, funct3, rd) {
    return ((csrNumber & 4095) << 20) | ((rs1 & 31) << 15) |
        ((funct3 & 7) << 12) | ((rd & 31) << 7) | 0x73;
}

/* MISA reports RV64 and only the extensions implemented by this core. */
var vm = new RV64VM({ ramBase: 0x1000, ramSize: 4096, hartId: 7 });
var misa = vm.readCSR(0x301);
eq(misa.hi >>> 0, 0x80000000, "MISA MXL=2 (RV64)");
eq(misa.lo >>> 0, (1 << 20) | (1 << 18) | (1 << 12) |
    (1 << 8) | (1 << 2) | 1, "MISA implemented A/C/I/M/S/U extensions");
eq(vm.readCSR(0xf14).lo, 7, "mhartid option");
eq(vm.readCSR(0xf11).lo, 0, "mvendorid default");
eq(vm.readCSR(0xf12).lo, 0, "marchid default");
eq(vm.readCSR(0xf13).lo, 0, "mimpid default");

/* mcounteren exists because U-mode is implemented, but no counters are exposed. */
eq(vm.readCSR(0x306).lo, 0, "mcounteren resets to zero");
vm.writeCSR(0x306, W.create(-1, -1));
eq(vm.readCSR(0x306).hi, 0, "mcounteren upper bits remain zero");
eq(vm.readCSR(0x306).lo, 0, "mcounteren stays zero without implemented counters");

/* menvcfg is present, but no optional environment features are enabled. */
eq(vm.readCSR(0x30a).hi, 0, "menvcfg high reads zero");
eq(vm.readCSR(0x30a).lo, 0, "menvcfg reads zero without optional features");
vm.writeCSR(0x30a, W.create(-1, -1));
eq(vm.readCSR(0x30a).hi, 0, "menvcfg high remains zero");
eq(vm.readCSR(0x30a).lo, 0, "menvcfg writes ignored without optional features");

/* mcountinhibit behaves as zero when no cycle/instret/HPM counters exist. */
eq(vm.readCSR(0x320).hi, 0, "mcountinhibit high reads zero");
eq(vm.readCSR(0x320).lo, 0, "mcountinhibit reads zero without implemented counters");
vm.writeCSR(0x320, W.create(-1, -1));
eq(vm.readCSR(0x320).hi, 0, "mcountinhibit high remains zero");
eq(vm.readCSR(0x320).lo, 0, "mcountinhibit writes ignored without counters");

var readOnlyRejected = false;
try { vm.writeCSR(0x301, W.create(0, 0)); }
catch (readOnlyError) { readOnlyRejected = true; }
eq(readOnlyRejected, true, "MISA is read-only");
readOnlyRejected = false;
try { vm.writeCSR(0xf14, W.create(0, 1)); }
catch (hartError) { readOnlyRejected = true; }
eq(readOnlyRejected, true, "mhartid is read-only");

/* RV64 currently implements no PMP entries: implemented PMP CSRs read as zero
 * and ignore writes, so S/U accesses are unrestricted by PMP. */
eq(vm.readCSR(0x3a0).lo, 0, "pmpcfg0 absent reads zero");
eq(vm.readCSR(0x3a2).lo, 0, "pmpcfg2 absent reads zero");
eq(vm.readCSR(0x3b0).lo, 0, "pmpaddr0 absent reads zero");
eq(vm.readCSR(0x3ef).lo, 0, "pmpaddr63 absent reads zero");
vm.writeCSR(0x3a0, W.create(-1, -1));
vm.writeCSR(0x3a2, W.create(-1, -1));
vm.writeCSR(0x3b0, W.create(-1, -1));
vm.writeCSR(0x3ef, W.create(-1, -1));
eq(vm.readCSR(0x3a0).lo, 0, "pmpcfg0 write ignored without PMP entries");
eq(vm.readCSR(0x3a2).lo, 0, "pmpcfg2 write ignored without PMP entries");
eq(vm.readCSR(0x3b0).lo, 0, "pmpaddr0 write ignored without PMP entries");
eq(vm.readCSR(0x3ef).lo, 0, "pmpaddr63 write ignored without PMP entries");

/* The optional HPM facility is legally implemented as hardwired read-only zero. */
var csrIndex;
for (csrIndex = 3; csrIndex <= 31; csrIndex++) {
    eq(vm.readCSR(0x320 + csrIndex).hi, 0, "mhpmevent" + csrIndex + " high reads zero");
    eq(vm.readCSR(0x320 + csrIndex).lo, 0, "mhpmevent" + csrIndex + " low reads zero");
    eq(vm.readCSR(0xb00 + csrIndex).hi, 0, "mhpmcounter" + csrIndex + " high reads zero");
    eq(vm.readCSR(0xb00 + csrIndex).lo, 0, "mhpmcounter" + csrIndex + " low reads zero");
    vm.writeCSR(0x320 + csrIndex, W.create(-1, -1));
    vm.writeCSR(0xb00 + csrIndex, W.create(-1, -1));
    eq(vm.readCSR(0x320 + csrIndex).lo, 0, "mhpmevent" + csrIndex + " writes ignored");
    eq(vm.readCSR(0xb00 + csrIndex).lo, 0, "mhpmcounter" + csrIndex + " writes ignored");
}

/* The trigger module is present only as an empty module: no trigger is selected. */
eq(vm.readCSR(0x7a0).lo, 0, "tselect selects no trigger");
eq(vm.readCSR(0x7a1).lo, 0, "tdata1 reports no trigger");
eq(vm.readCSR(0x7a2).lo, 0, "tdata2 reports no trigger");
eq(vm.readCSR(0x7a3).lo, 0, "tdata3 reports no trigger");
eq(vm.readCSR(0x7a4).lo, 1, "tinfo reports no trigger");
vm.writeCSR(0x7a0, W.fromUnsigned32(5));
vm.writeCSR(0x7a1, W.create(-1, -1));
vm.writeCSR(0x7a2, W.create(-1, -1));
vm.writeCSR(0x7a3, W.create(-1, -1));
vm.writeCSR(0x7a4, W.create(-1, -1));
eq(vm.readCSR(0x7a0).lo, 0, "tselect remains zero without triggers");
eq(vm.readCSR(0x7a1).lo, 0, "tdata1 writes ignored without triggers");
eq(vm.readCSR(0x7a2).lo, 0, "tdata2 writes ignored without triggers");
eq(vm.readCSR(0x7a3).lo, 0, "tdata3 writes ignored without triggers");
eq(vm.readCSR(0x7a4).lo, 1, "tinfo remains read-only");

/* SXL and UXL are fixed to 64-bit and visible through sstatus/mstatus. */
var mstatus = vm.readCSR(0x300);
var sstatus = vm.readCSR(0x100);
eq(mstatus.hi >>> 0, 0x0000000a, "mstatus SXL=2 and UXL=2");
eq(sstatus.hi >>> 0, 0x00000002, "sstatus exposes UXL=2");

/* Unsupported floating-point status fields remain zero; XLEN fields stay fixed. */
vm.writeCSR(0x300, W.create(-1, -1));
mstatus = vm.readCSR(0x300);
eq(mstatus.hi >>> 0, 0x0000000a, "mstatus write preserves fixed XLEN fields");
eq(mstatus.lo >>> 0, 0x007e19aa, "mstatus write masks unsupported FS/XS fields");
vm.writeCSR(0x100, W.create(-1, -1));
sstatus = vm.readCSR(0x100);
eq(sstatus.hi >>> 0, 0x00000002, "sstatus write cannot change UXL");
eq(sstatus.lo >>> 0, 0x000c0122, "sstatus exposes only implemented supervisor status bits");

/* Guest code can read MISA, and attempts to write it trap as illegal instructions. */
vm = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
vm.store32(W.fromUnsigned32(0x1000), csr(0x301, 0, 2, 5)); // CSRRS x5,misa,x0
vm.step();
eq(W.toHex(vm.regs[5]), W.toHex(vm.readCSR(0x301)), "guest CSRRS reads MISA");
vm = new RV64VM({ ramBase: 0x1000, ramSize: 4096 });
vm.store32(W.fromUnsigned32(0x1000), csr(0x301, 1, 1, 0)); // CSRRW x0,misa,x1
vm.regs[1] = W.fromUnsigned32(0);
vm.step();
eq(vm.readCSR(0x342).lo, 2, "guest write to MISA traps illegal instruction");

print("PASS: RV64 platform identity, mcounteren/menvcfg/mcountinhibit, PMP, HPM, empty trigger module, read-only CSR behavior, and SXL/UXL status fields");
