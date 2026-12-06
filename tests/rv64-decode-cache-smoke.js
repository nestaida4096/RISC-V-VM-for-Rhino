/*
 * RV64 instruction decode-cache regression tests.
 * Run from the repository root with GraalJsRunner.
 */
load("src/rv64-word.js");
load("src/rv64.js");

var W = RV64Word;
function assertEqual(actual, expected, label) {
    if (actual !== expected) {
        throw new Error("FAIL " + label + ": expected " + expected + ", got " + actual);
    }
}

/* A tight loop repeatedly executes the same two instruction encodings. */
var loop = new RV64VM({ ramBase: 0x1000, ramSize: 0x10000 });
loop.loadProgram([
    0x00108093, // addi x1,x1,1
    0xffdff06f  // jal x0,-4
]);
var i;
for (i = 0; i < 100; i++) loop.step();
assertEqual(loop.regs[1].lo, 50, "cached loop execution result");
assertEqual(loop._decodeCacheMisses, 2, "one initial decode per loop instruction");
assertEqual(loop._decodeCacheHits, 98, "loop instruction decodes reused");
assertEqual(loop._decodeCacheSize, 2, "only two loop entries retained");

/* The benchmark-only bypass must execute the same instruction semantics without caching. */
var uncached = new RV64VM({ ramBase: 0x1000, ramSize: 0x10000, decodeCache: false });
uncached.loadProgram([0x00100093]); // addi x1,x0,1
uncached.step();
uncached.pc = W.fromUnsigned32(0x1000);
uncached.step();
assertEqual(uncached.regs[1].lo, 1, "cache-disabled execution result");
assertEqual(uncached._decodeCacheHits, 0, "cache-disabled mode records no hits");
assertEqual(uncached._decodeCacheSize, 0, "cache-disabled mode stores no entries");

/* Rewriting an instruction at the same address must select a different decode key. */
var rewrite = new RV64VM({ ramBase: 0x1000, ramSize: 0x10000 });
rewrite.store32(W.fromUnsigned32(0x1000), 0x00100093); // addi x1,x0,1
rewrite.step();
rewrite.store32(W.fromUnsigned32(0x1000), 0x00200093); // addi x1,x0,2
rewrite.pc = W.fromUnsigned32(0x1000);
rewrite.step();
assertEqual(rewrite.regs[1].lo, 2, "modified instruction uses its new decode");
assertEqual(rewrite._decodeCacheMisses, 2, "modified encoding creates a separate cache entry");

/* Compressed instructions use their 16-bit encoding as the cache key. */
var compressed = new RV64VM({ ramBase: 0x1000, ramSize: 0x10000 });
compressed.store16(W.fromUnsigned32(0x1000), 0x0001); // C.NOP
compressed.step();
compressed.pc = W.fromUnsigned32(0x1000);
compressed.step();
assertEqual(compressed._decodeCacheMisses, 1, "compressed instruction decoded once");
assertEqual(compressed._decodeCacheHits, 1, "compressed decode reused");

/* Direct-mapped slot collisions must compare the complete instruction signature. */
var collision = new RV64VM({ ramBase: 0x1000, ramSize: 0x10000 });
collision.loadProgram([
    0x00100093, // addi x1,x0,1
    0x00180013  // addi x0,x16,1; same 4096-slot hash as the first encoding
]);
collision.step();
collision.step();
collision.pc = W.fromUnsigned32(0x1000);
collision.step();
assertEqual(collision.regs[1].lo, 1, "colliding cache entries preserve instruction identity");
assertEqual(collision._decodeCacheMisses, 3, "a replaced direct-mapped entry is decoded again");
assertEqual(collision._decodeCacheHits, 0, "colliding instructions are never mistaken for hits");
assertEqual(collision._decodeCacheSize, 1, "direct-mapped cache occupancy counts populated slots");
assertEqual(collision._decodeCache.length, 4096, "direct-mapped cache has a fixed 4096-slot capacity");

print("PASS: RV64 decode cache reuse, self-modifying code safety, and compressed instructions");
