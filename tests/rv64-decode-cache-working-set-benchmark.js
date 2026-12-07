/*
 * RV64 decode-cache working-set pressure benchmark.
 *
 * Run from the repository root with GraalJsRunner.
 * Compares instruction working sets smaller than, equal to, and larger than
 * the 4096-slot direct-mapped decode cache. Each workload consists of unique
 * ADDI encodings followed by a backward JAL. This is a synthetic cache-pressure
 * test, not a captured Linux instruction trace.
 *
 * Each mode receives one full-loop warmup and four measured loops. Five paired
 * rounds alternate execution order. No timing threshold is used.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var workingSetSizes = [1024, 4096, 8192];
var rounds = 5;
var ramBase = 0x1000;
var ramSize = 0x20000;

function encI(op, rd, f3, rs1, imm) {
    return (((imm & 4095) << 20) | (rs1 << 15) | (f3 << 12) |
        (rd << 7) | op) | 0;
}

function encJ(op, rd, imm) {
    return (((imm >>> 20 & 1) << 31) | ((imm >>> 1 & 1023) << 21) |
        ((imm >>> 11 & 1) << 20) | ((imm >>> 12 & 255) << 12) |
        (rd << 7) | op) | 0;
}

function buildProgram(instructionCount) {
    var program = [];
    var i;
    for (i = 0; i < instructionCount; i++) {
        /*
         * The immediate provides 4096 encodings per destination register.
         * Alternating x1/x2 creates 8192 distinct encodings without changing
         * the instruction class or introducing data-dependent control flow.
         */
        var immediate = i & 4095;
        var destination = 1 + ((i >>> 12) & 1);
        program.push(encI(0x13, destination, 0, 3, immediate));
    }
    var loopBytes = instructionCount * 4;
    program.push(encJ(0x6f, 0, -loopBytes));
    return program;
}

function runCase(program, loopSteps, cacheEnabled) {
    var vm = new RV64VM({
        ramBase: ramBase,
        ramSize: ramSize,
        decodeCache: cacheEnabled
    });
    vm.loadProgram(program, RV64Word.fromUnsigned32(ramBase));

    var i;
    for (i = 0; i < loopSteps; i++) vm.step();

    var hitsBefore = vm._decodeCacheHits;
    var missesBefore = vm._decodeCacheMisses;
    var measuredSteps = loopSteps * 4;
    var started = Date.now();
    for (i = 0; i < measuredSteps; i++) vm.step();
    var elapsed = Date.now() - started;

    var hits = vm._decodeCacheHits - hitsBefore;
    var misses = vm._decodeCacheMisses - missesBefore;
    var total = hits + misses;
    if (cacheEnabled && total !== measuredSteps) {
        throw new Error("Decode accounting mismatch: expected " + measuredSteps +
            " instructions, observed " + total);
    }
    return {
        vm: vm,
        elapsedMs: elapsed,
        measuredSteps: measuredSteps,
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

function assertSameState(a, b, size, round) {
    var i;
    for (i = 0; i < 32; i++) {
        if (a.vm.regs[i].hi !== b.vm.regs[i].hi ||
            a.vm.regs[i].lo !== b.vm.regs[i].lo) {
            throw new Error("A/B register mismatch: workingSet=" + size +
                " round=" + round + " x" + i);
        }
    }
}

function runWorkingSet(size) {
    var program = buildProgram(size);
    var loopSteps = size + 1;
    var uncachedTimes = [];
    var cachedTimes = [];
    var round, uncached, cached;

    print("");
    print("workingSetInstructions=" + size +
        " cacheSlots=4096 totalLoopInstructions=" + loopSteps);

    for (round = 0; round < rounds; round++) {
        if ((round & 1) === 0) {
            cached = runCase(program, loopSteps, true);
            uncached = runCase(program, loopSteps, false);
        } else {
            uncached = runCase(program, loopSteps, false);
            cached = runCase(program, loopSteps, true);
        }

        assertSameState(uncached, cached, size, round + 1);
        if (cached.hits + cached.misses !== cached.measuredSteps) {
            throw new Error("Incomplete decode-cache measurement: workingSet=" +
                size + " round=" + (round + 1));
        }
        uncachedTimes.push(uncached.elapsedMs);
        cachedTimes.push(cached.elapsedMs);

        print("round=" + (round + 1) +
            " order=" + ((round & 1) === 0 ? "cached-first" : "uncached-first") +
            " uncachedMs=" + uncached.elapsedMs +
            " cachedMs=" + cached.elapsedMs +
            " speedup=" +
            (uncached.elapsedMs / cached.elapsedMs).toFixed(3) + "x" +
            " cacheHitRate=" + cached.hitRate.toFixed(2) + "%" +
            " hits=" + cached.hits +
            " misses=" + cached.misses);
    }

    var uncachedMedian = median(uncachedTimes);
    var cachedMedian = median(cachedTimes);
    print("uncachedMedianMs=" + uncachedMedian);
    print("cachedMedianMs=" + cachedMedian);
    print("medianCachedSpeedup=" +
        (uncachedMedian / cachedMedian).toFixed(3) + "x");
}

print("RV64 decode-cache working-set pressure benchmark");
print("rounds=" + rounds +
    " warmup=one full loop measured=four full loops per mode");
print("instruction encodings are unique within each working set");
var sizeIndex;
for (sizeIndex = 0; sizeIndex < workingSetSizes.length; sizeIndex++) {
    runWorkingSet(workingSetSizes[sizeIndex]);
}
print("");
print("PASS: cached and uncached architectural register states matched");
