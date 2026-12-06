/*
 * RV64 decode-cache throughput benchmark.
 *
 * Run from the repository root:
 *   java -cp "target/classes:target/graaljs/lib/*" GraalJsRunner tests/rv64-decode-cache-benchmark.js
 *
 * This reports the warmed-cache throughput and cache hit ratio. It deliberately
 * has no pass/fail timing threshold because host JVM/GraalJS configurations vary.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var vm = new RV64VM({ ramBase: 0x1000, ramSize: 0x10000 });
vm.loadProgram([
    0x00108093, // addi x1,x1,1
    0x00208113, // addi x2,x1,2
    0x002081b3, // add x3,x1,x2
    0xffdff06f  // jal x0,-12
]);

var warmupSteps = 20000;
var measuredSteps = 500000;
var i;
for (i = 0; i < warmupSteps; i++) vm.step();

/* Exclude warm-up cache activity from the reported measured interval. */
var hitsBefore = vm._decodeCacheHits;
var missesBefore = vm._decodeCacheMisses;
var stepsBefore = vm.steps;
var started = Date.now();
for (i = 0; i < measuredSteps; i++) vm.step();
var elapsed = Date.now() - started;
var hits = vm._decodeCacheHits - hitsBefore;
var misses = vm._decodeCacheMisses - missesBefore;
var total = hits + misses;
var mips = elapsed > 0 ? (measuredSteps / elapsed / 1000) : 0;
var hitRate = total > 0 ? (hits * 100 / total) : 0;

print("RV64 decode-cache benchmark");
print("warmupSteps=" + warmupSteps);
print("measuredSteps=" + measuredSteps);
print("elapsedMs=" + elapsed);
print("throughputMIPS=" + mips.toFixed(3));
print("decodeHits=" + hits);
print("decodeMisses=" + misses);
print("decodeHitRatePercent=" + hitRate.toFixed(3));
print("finalRegisters x1=" + vm.regs[1].lo + " x2=" + vm.regs[2].lo +
    " x3=" + vm.regs[3].lo);
print("NOTE: Compare runs on the same host/JVM settings; this is a warmed-cache measurement, not a before/after speedup claim.");
