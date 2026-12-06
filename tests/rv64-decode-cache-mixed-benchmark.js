/*
 * RV64 decode-cache repeatability and mixed-workload benchmark.
 *
 * Run from the repository root with GraalJsRunner.
 * Five paired rounds alternate execution order to reduce order/JIT bias.
 * Each mode gets its own VM and equal warmup/measured instruction counts.
 * The workload mixes integer ALU, shifts, loads, stores, a conditional branch,
 * and a backward jump. It is synthetic, not a captured Linux instruction trace.
 * No timing threshold is used because host/JVM configurations vary.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var warmupSteps = 10000;
var measuredSteps = 150000;
var rounds = 5;
var ramBase = 0x1000;
var dataBase = 0x4000;

function encI(op, rd, f3, rs1, imm) {
    return (((imm & 4095) << 20) | (rs1 << 15) | (f3 << 12) |
        (rd << 7) | op) | 0;
}
function encR(op, rd, f3, rs1, rs2, f7) {
    return ((f7 << 25) | (rs2 << 20) | (rs1 << 15) |
        (f3 << 12) | (rd << 7) | op) | 0;
}
function encS(op, f3, rs1, rs2, imm) {
    return (((imm >>> 5) << 25) | (rs2 << 20) | (rs1 << 15) |
        (f3 << 12) | ((imm & 31) << 7) | op) | 0;
}
function encB(op, f3, rs1, rs2, imm) {
    return (((imm >>> 12 & 1) << 31) | ((imm >>> 5 & 63) << 25) |
        (rs2 << 20) | (rs1 << 15) | (f3 << 12) |
        ((imm >>> 1 & 15) << 8) | ((imm >>> 11 & 1) << 7) | op) | 0;
}
function encU(op, rd, imm) {
    return ((imm & 0xfffff000) | (rd << 7) | op) | 0;
}
function encJ(op, rd, imm) {
    return (((imm >>> 20 & 1) << 31) | ((imm >>> 1 & 1023) << 21) |
        ((imm >>> 11 & 1) << 20) | ((imm >>> 12 & 255) << 12) |
        (rd << 7) | op) | 0;
}

/* 18-instruction loop: data accesses stay inside the VM's RAM. */
var program = [
    encU(0x37, 20, dataBase),       // lui   x20,0x4       ; data base 0x4000
    encI(0x13, 1, 0, 0, 1),        // addi  x1,x0,1
    encI(0x13, 2, 0, 0, 2),        // addi  x2,x0,2
    encR(0x33, 3, 0, 1, 2, 0),     // add   x3,x1,x2
    encR(0x33, 4, 0, 3, 1, 0x20),  // sub   x4,x3,x1
    encR(0x33, 5, 4, 3, 4, 0),     // xor   x5,x3,x4
    encR(0x33, 6, 6, 5, 1, 0),     // or    x6,x5,x1
    encR(0x33, 7, 7, 6, 3, 0),     // and   x7,x6,x3
    encI(0x13, 8, 1, 7, 3),        // slli  x8,x7,3
    encI(0x13, 9, 5, 8, 1),        // srli  x9,x8,1
    encS(0x23, 2, 20, 3, 0),       // sw    x3,0(x20)
    encI(0x03, 10, 2, 20, 0),      // lw    x10,0(x20)
    encI(0x13, 10, 0, 10, 1),      // addi  x10,x10,1
    encS(0x23, 2, 20, 10, 4),      // sw    x10,4(x20)
    encI(0x03, 11, 2, 20, 4),      // lw    x11,4(x20)
    encB(0x63, 1, 11, 10, 8),      // bne   x11,x10,+8  ; not taken
    encI(0x13, 12, 0, 12, 1),      // addi  x12,x12,1
    encJ(0x6f, 0, -68)             // jal   x0,-68       ; repeat all 18
];

function runCase(cacheEnabled) {
    var vm = new RV64VM({
        ramBase: ramBase,
        ramSize: 0x10000,
        decodeCache: cacheEnabled
    });
    vm.loadProgram(program, RV64Word.fromUnsigned32(ramBase));

    var i;
    for (i = 0; i < warmupSteps; i++) vm.step();

    var hitsBefore = vm._decodeCacheHits;
    var missesBefore = vm._decodeCacheMisses;
    var started = Date.now();
    for (i = 0; i < measuredSteps; i++) vm.step();
    var elapsed = Date.now() - started;

    var hits = vm._decodeCacheHits - hitsBefore;
    var misses = vm._decodeCacheMisses - missesBefore;
    var total = hits + misses;
    return {
        vm: vm,
        elapsedMs: elapsed,
        mips: elapsed > 0 ? measuredSteps / elapsed / 1000 : 0,
        hits: hits,
        misses: misses,
        hitRate: total > 0 ? hits * 100 / total : 0
    };
}

function median(values) {
    var sorted = values.slice(0).sort(function (a, b) { return a - b; });
    var middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] :
        (sorted[middle - 1] + sorted[middle]) / 2;
}

function assertExpectedState(result, round) {
    var expected = {
        1: 1, 2: 2, 3: 3, 4: 2, 5: 1, 6: 1, 7: 1,
        8: 8, 9: 4, 10: 4, 11: 4, 12: 8888, 20: dataBase
    };
    var index;
    for (index in expected) {
        if (expected.hasOwnProperty(index) &&
            result.vm.regs[index].hi !== 0 &&
            index !== "20") {
            throw new Error("Unexpected high register word in round " + round +
                " at x" + index);
        }
        if (expected.hasOwnProperty(index) &&
            result.vm.regs[index].lo !== expected[index]) {
            throw new Error("Unexpected register value in round " + round +
                " at x" + index + ": expected " + expected[index] +
                ", got " + result.vm.regs[index].lo);
        }
    }
    var data = RV64Word.fromUnsigned32(dataBase);
    if (result.vm.load32(data) !== 3 ||
        result.vm.load32(RV64Word.add(data, RV64Word.fromUnsigned32(4))) !== 4) {
        throw new Error("Unexpected workload memory result in round " + round);
    }
}

function assertSameState(a, b, round) {
    var registers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20];
    var i, index;
    for (i = 0; i < registers.length; i++) {
        index = registers[i];
        if (a.vm.regs[index].hi !== b.vm.regs[index].hi ||
            a.vm.regs[index].lo !== b.vm.regs[index].lo) {
            throw new Error("A/B state mismatch in round " + round +
                " at x" + index);
        }
    }
    var data = RV64Word.fromUnsigned32(dataBase);
    if (a.vm.load32(data) !== b.vm.load32(data) ||
        a.vm.load32(RV64Word.add(data, RV64Word.fromUnsigned32(4))) !==
            b.vm.load32(RV64Word.add(data, RV64Word.fromUnsigned32(4)))) {
        throw new Error("A/B memory mismatch in round " + round);
    }
}

var uncachedTimes = [];
var cachedTimes = [];
var lastUncached, lastCached;
var round, uncached, cached;

print("RV64 decode-cache mixed-workload repeatability benchmark");
print("workload=18-instruction loop: ALU, shifts, load/store, branch, jump");
print("rounds=" + rounds + " warmupStepsPerMode=" + warmupSteps +
    " measuredStepsPerMode=" + measuredSteps);

for (round = 0; round < rounds; round++) {
    if ((round & 1) === 0) {
        cached = runCase(true);
        uncached = runCase(false);
    } else {
        uncached = runCase(false);
        cached = runCase(true);
    }
    assertSameState(uncached, cached, round + 1);
    assertExpectedState(uncached, round + 1);
    assertExpectedState(cached, round + 1);
    uncachedTimes.push(uncached.elapsedMs);
    cachedTimes.push(cached.elapsedMs);
    lastUncached = uncached;
    lastCached = cached;
    print("round=" + (round + 1) +
        " order=" + ((round & 1) === 0 ? "cached-first" : "uncached-first") +
        " uncachedMs=" + uncached.elapsedMs +
        " cachedMs=" + cached.elapsedMs +
        " speedup=" + (uncached.elapsedMs / cached.elapsedMs).toFixed(3) + "x" +
        " cacheHitRate=" + cached.hitRate.toFixed(2) + "%");
}

var medianUncached = median(uncachedTimes);
var medianCached = median(cachedTimes);
print("uncachedMedianMs=" + medianUncached);
print("cachedMedianMs=" + medianCached);
print("medianCachedSpeedup=" + (medianUncached / medianCached).toFixed(3) + "x");
print("finalRegisters x1=" + lastCached.vm.regs[1].lo +
    " x3=" + lastCached.vm.regs[3].lo +
    " x10=" + lastCached.vm.regs[10].lo +
    " x12=" + lastCached.vm.regs[12].lo);
print("PASS: all rounds produced identical register and memory state");
