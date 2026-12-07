/*
 * RV64 Sv39 CPU/MMU integration smoke tests.
 * Run with GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/sv39.js");
function eq(actual, expected, label) {
    if (actual !== expected) throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
}
var W = RV64Word;
function makeVm(codePteFlags, dataPteFlags, privilege) {
    var vm = new RV64VM({ ramBase: 0x1000, ramSize: 0x20000, privilege: privilege });
    RV64Sv39.install(vm);
    /* root -> level 1 -> level 0 */
    vm.store64(W.fromUnsigned32(0x2000), W.fromUnsigned32((3 << 10) | 1));
    vm.store64(W.fromUnsigned32(0x3000), W.fromUnsigned32((4 << 10) | 1));
    vm.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32((5 << 10) | codePteFlags));
    vm.store64(W.fromUnsigned32(0x4030), W.fromUnsigned32((7 << 10) | dataPteFlags));
    vm.writeCSR(0x180, W.create(0x80000000, 2));
    vm.pc = W.fromUnsigned32(0x4000);
    return vm;
}

/* CPU fetch, LD and SD must all translate virtual addresses. */
var vm = makeVm(0x5b, 0x17, 0);
vm.store32(W.fromUnsigned32(0x5000), 0x0000b103); // ld x2,0(x1)
vm.store32(W.fromUnsigned32(0x5004), 0x0020b423); // sd x2,8(x1)
vm.store64(W.fromUnsigned32(0x7000), W.create(0x11223344, 0x55667788));
vm.regs[1] = W.fromUnsigned32(0x6000);
vm.step();
eq(W.toHex(vm.regs[2]), "0x1122334455667788", "translated LD result");
vm.step();
eq(W.toHex(vm.load64(W.fromUnsigned32(0x7008))), "0x1122334455667788",
    "translated SD physical destination");
eq((vm.load64(W.fromUnsigned32(0x4030)).lo >>> 6) & 1, 1, "data-page accessed bit");
eq((vm.load64(W.fromUnsigned32(0x4030)).lo >>> 7) & 1, 1, "data-page dirty bit");

/* LH and LHU are data loads: a readable, non-executable page must be accepted. */
var halfwordVm = makeVm(0x5b, 0x17, 0);
halfwordVm.writeCSR(0x305, W.fromUnsigned32(0x1100));
halfwordVm.store32(W.fromUnsigned32(0x5000), 0xf2348001);
halfwordVm.store32(W.fromUnsigned32(0x5008), 0x00009183); // lh x3,0(x1)
halfwordVm.store32(W.fromUnsigned32(0x500c), 0x0020d203); // lhu x4,2(x1)
halfwordVm.regs[1] = W.fromUnsigned32(0x6000);
halfwordVm.pc = W.fromUnsigned32(0x4008);
halfwordVm.step();
eq(W.toHex(halfwordVm.regs[3]), "0xffffffffffff8001",
    "LH reads from readable non-executable page with sign extension");
halfwordVm.step();
eq(W.toHex(halfwordVm.regs[4]), "0x000000000000f234",
    "LHU reads from readable non-executable page with zero extension");
eq(halfwordVm.readCSR(0x342).lo, 0, "LH/LHU do not raise instruction page faults");


/* Fetch permission failure must become instruction page fault (12). */
var fetchFault = makeVm(0x53, 0x17, 0); // readable U page, not executable
fetchFault.writeCSR(0x305, W.fromUnsigned32(0x1100));
fetchFault.step();
eq(fetchFault.readCSR(0x342).lo, 12, "instruction page-fault cause");
eq(W.toHex(fetchFault.readCSR(0x343)), "0x0000000000004000", "instruction page-fault mtval");

/* Load permission failure must become load page fault (13). */
var loadFault = makeVm(0x5b, 0x19, 0); // data page execute-only
loadFault.writeCSR(0x305, W.fromUnsigned32(0x1100));
loadFault.store32(W.fromUnsigned32(0x5000), 0x0000b103);
loadFault.regs[1] = W.fromUnsigned32(0x6000);
loadFault.step();
eq(loadFault.readCSR(0x342).lo, 13, "load page-fault cause");
eq(W.toHex(loadFault.readCSR(0x343)), "0x0000000000006000", "load page-fault mtval");

/* Store permission failure must become store page fault (15). */
var storeFault = makeVm(0x5b, 0x13, 0); // data page read-only
storeFault.writeCSR(0x305, W.fromUnsigned32(0x1100));
storeFault.store32(W.fromUnsigned32(0x5000), 0x0020b423);
storeFault.regs[1] = W.fromUnsigned32(0x6000);
storeFault.regs[2] = W.fromUnsigned32(0x1234);
storeFault.step();
eq(storeFault.readCSR(0x342).lo, 15, "store page-fault cause");
eq(W.toHex(storeFault.readCSR(0x343)), "0x0000000000006008", "store page-fault mtval");

/* M-mode bypasses SATP; MPRV applies MPP permissions to data accesses. */
var machine = makeVm(0x5b, 0x13, 3);
eq(W.toHex(machine.translateSv39(W.fromUnsigned32(0x6000), "load")),
    "0x0000000000006000", "M-mode translation bypass");
machine.writeCSR(0x300, W.fromUnsigned32((0 << 11) | (1 << 17)));
var mprvFault = false;
try { machine.translateSv39(W.fromUnsigned32(0x6000), "store"); }
catch (e) { mprvFault = e.rv64TrapCause === 15; }
eq(mprvFault, true, "MPRV applies MPP U-mode store permissions");

/* S-mode cannot access a U page unless SUM is enabled. */
var supervisor = makeVm(0x5b, 0x17, 1);
var sumDenied = false;
try { supervisor.translateSv39(W.fromUnsigned32(0x6000), "load"); }
catch (e2) { sumDenied = e2.rv64TrapCause === 13; }
eq(sumDenied, true, "S-mode SUM=0 denies U page");
supervisor.writeCSR(0x300, W.fromUnsigned32(1 << 18));
eq(W.toHex(supervisor.translateSv39(W.fromUnsigned32(0x6000), "load")),
    "0x0000000000007000", "S-mode SUM=1 permits U data page");

/* SFENCE.VMA is recognized and advances the translation generation. */
var fence = new RV64VM({ ramBase: 0x1000, ramSize: 8192 });
RV64Sv39.install(fence);
fence.loadProgram([0x12000073]);
var generation = fence.tlbGeneration;
fence.step();
eq(fence.tlbGeneration, generation + 1, "SFENCE.VMA invalidation hook");
eq(fence.halted, false, "SFENCE.VMA is not treated as illegal");

/* SFENCE.VMA is illegal in U-mode and blocked in S-mode when TVM is set. */
var userFence = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 0 });
userFence.writeCSR(0x305, W.fromUnsigned32(0x1100));
userFence.loadProgram([0x12000073]);
userFence.step();
eq(userFence.readCSR(0x342).lo, 2, "U-mode SFENCE.VMA illegal-instruction trap");
var tvmFence = new RV64VM({ ramBase: 0x1000, ramSize: 8192, privilege: 1 });
tvmFence.writeCSR(0x300, W.fromUnsigned32(1 << 20));
tvmFence.writeCSR(0x305, W.fromUnsigned32(0x1100));
tvmFence.loadProgram([0x12000073]);
tvmFence.step();
eq(tvmFence.readCSR(0x342).lo, 2, "S-mode TVM blocks SFENCE.VMA");

/* U-mode instruction fetch from a supervisor-only page must fault. */
var userSupervisorPage = makeVm(0x4b, 0x17, 0); // RX, supervisor-only
userSupervisorPage.writeCSR(0x305, W.fromUnsigned32(0x1100));
userSupervisorPage.step();
eq(userSupervisorPage.readCSR(0x342).lo, 12, "U-mode supervisor-page instruction fault");


/* TLB caches translations, but rechecks current access permissions on every hit. */
var cached = makeVm(0x5b, 0x17, 0);
var cachedVa = W.fromUnsigned32(0x4000);
eq(W.toHex(cached.translateSv39(cachedVa, "fetch")),
    "0x0000000000005000", "TLB first translation");
eq(cached.tlbStats.misses, 1, "TLB miss counter");
eq(W.toHex(cached.translateSv39(cachedVa, "load")),
    "0x0000000000005000", "TLB cached translation");
eq(cached.tlbStats.hits, 1, "TLB hit counter");
eq(cached.getTLBEntryCount(), 1, "TLB entry count");

/* Privilege and SUM permissions are rechecked on TLB hits. */
cached.privilege = 1;
var cachedPermissionFault = false;
try { cached.translateSv39(cachedVa, "load"); }
catch (cachedError) { cachedPermissionFault = cachedError.rv64TrapCause === 13; }
eq(cachedPermissionFault, true, "TLB hit rechecks S-mode SUM permission");
cached.writeCSR(0x300, W.fromUnsigned32(1 << 18));
eq(W.toHex(cached.translateSv39(cachedVa, "load")),
    "0x0000000000005000", "TLB hit permits S-mode U-page access with SUM");

/* A remapped PTE remains cached until the matching address/ASID fence. */
cached.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32((6 << 10) | 0x5b));
eq(W.toHex(cached.translateSv39(cachedVa, "load")),
    "0x0000000000005000", "TLB keeps old mapping before fence");
cached.sfenceVMA(cachedVa, 0);
eq(cached.getTLBEntryCount(), 0, "address+ASID fence removes matching entry");
eq(W.toHex(cached.translateSv39(cachedVa, "load")),
    "0x0000000000006000", "TLB walks updated PTE after fence");

/* ASID separation and global mappings. */
var asidVm = makeVm(0x5b, 0x17, 0);
var vaGlobal = W.fromUnsigned32(0x6000);
asidVm.store64(W.fromUnsigned32(0x4030), W.fromUnsigned32((7 << 10) | 0x37)); // G=1
asidVm.writeCSR(0x180, W.create(0x80001000, 2)); // ASID 1
asidVm.translateSv39(cachedVa, "load");
asidVm.translateSv39(vaGlobal, "load");
eq(asidVm.getTLBEntryCount(), 2, "ASID 1 entries cached");
asidVm._setCSR(0x180, W.create(0x80002000, 2)); // model a context switch without SATP-write flush
asidVm.translateSv39(cachedVa, "load");
eq(asidVm.tlbStats.misses, 3, "different ASID does not reuse non-global entry");
asidVm.translateSv39(vaGlobal, "load");
eq(asidVm.tlbStats.hits, 1, "global entry is shared across ASIDs");

/* ASID-specific SFENCE preserves global entries and other ASIDs. */
asidVm.sfenceVMA(null, 1);
eq(asidVm.getTLBEntryCount(), 2, "ASID fence preserves global and ASID 2 entries");
asidVm._setCSR(0x180, W.create(0x80001000, 2));
var missesBeforeAsidFenceCheck = asidVm.tlbStats.misses;
asidVm.translateSv39(cachedVa, "load");
eq(asidVm.tlbStats.misses, missesBeforeAsidFenceCheck + 1,
    "ASID fence removed matching non-global entry");
var hitsBeforeGlobalCheck = asidVm.tlbStats.hits;
asidVm.translateSv39(vaGlobal, "load");
eq(asidVm.tlbStats.hits, hitsBeforeGlobalCheck + 1,
    "ASID fence preserves global entry");

/* VA-only fence invalidates matching translations across ASIDs, including global. */
asidVm._setCSR(0x180, W.create(0x80002000, 2));
asidVm.translateSv39(cachedVa, "load");
asidVm.sfenceVMA(cachedVa, null);
eq(asidVm.getTLBEntryCount(), 1, "VA-only fence removes all ASID copies of that VA");
asidVm.sfenceVMA(null, null);
eq(asidVm.getTLBEntryCount(), 0, "global fence clears every TLB entry");

/* A SATP CSR write invalidates all cached translations. */
asidVm.translateSv39(cachedVa, "load");
eq(asidVm.getTLBEntryCount(), 1, "entry exists before SATP change");
var satpGeneration = asidVm.tlbGeneration;
asidVm.writeCSR(0x180, W.create(0x80003000, 2));
eq(asidVm.getTLBEntryCount(), 0, "SATP change clears TLB");
eq(asidVm.tlbGeneration, satpGeneration + 1, "SATP change advances TLB generation");

/* The instruction decoder passes rs1/rs2 operands to selective SFENCE.VMA. */
var instructionFence = makeVm(0x5b, 0x17, 1);
instructionFence.store64(W.fromUnsigned32(0x4020), W.fromUnsigned32((5 << 10) | 0x4b));
instructionFence.translateSv39(cachedVa, "load");
instructionFence.regs[1] = cachedVa;
instructionFence.regs[2] = W.fromUnsigned32(0);
instructionFence.store32(W.fromUnsigned32(0x5000), 0x12000073 | (1 << 15) | (2 << 20));
instructionFence.pc = W.fromUnsigned32(0x4000);
instructionFence.step();
eq(instructionFence.getTLBEntryCount(), 0, "decoded SFENCE.VMA uses VA and ASID operands");

print("PASS: RV64 Sv39 CPU fetch/load/store integration, page-fault traps, MPRV, privilege checks, and SFENCE.VMA and TLB caching/invalidation");
