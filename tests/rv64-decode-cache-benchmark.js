/*
 * RV64 decode-cache A/B throughput benchmark.
 *
 * Run from the repository root with GraalJsRunner.
 * Both modes use the same instruction stream and run in the same JVM process.
 * No timing threshold is used because host/JVM configurations vary.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var warmupSteps = 20000;
var measuredSteps = 500000;

function runCase(cacheEnabled) {
    var vm = new RV64VM({
        ramBase: 0x1000,
        ramSize: 0x10000,
        decodeCache: cacheEnabled
    });
    vm.loadProgram([
        0x00108093, // addi x1,x1,1
        0x00208113, // addi x2,x1,2
        0x002081b3, // add x3,x1,x2
        0xffdff06f  // jal x0,-12
    ]);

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

/* Alternate execution order between runs manually if investigating JIT warm-up bias. */
var uncached = runCase(false);
var cached = runCase(true);

if (uncached.vm.regs[1].lo !== cached.vm.regs[1].lo ||
    uncached.vm.regs[2].lo !== cached.vm.regs[2].lo ||
    uncached.vm.regs[3].lo !== cached.vm.regs[3].lo) {
    throw new Error("A/B benchmark result mismatch");
}

print("RV64 decode-cache A/B benchmark");
print("warmupStepsPerMode=" + warmupSteps);
print("measuredStepsPerMode=" + measuredSteps);
print("uncached elapsedMs=" + uncached.elapsedMs +
    " throughputMIPS=" + uncached.mips.toFixed(3) +
    " decodeMisses=" + uncached.misses);
print("cached elapsedMs=" + cached.elapsedMs +
    " throughputMIPS=" + cached.mips.toFixed(3) +
    " decodeHits=" + cached.hits +
    " decodeMisses=" + cached.misses +
    " hitRatePercent=" + cached.hitRate.toFixed(3));
print("cachedSpeedup=" + (uncached.elapsedMs > 0 ?
    (uncached.elapsedMs / cached.elapsedMs).toFixed(3) + "x" : "unavailable"));
print("finalRegisters x1=" + cached.vm.regs[1].lo +
    " x2=" + cached.vm.regs[2].lo + " x3=" + cached.vm.regs[3].lo);
