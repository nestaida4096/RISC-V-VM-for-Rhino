load("src/rv64-trace.js");

var batches = [];
var recorder = new RV64TraceRecorder({
    batchSize: 3,
    sink: function (lines) { batches.push(lines.slice(0)); }
});
var i;
for (i = 0; i < 10; i++) {
    recorder.emit("instruction", {pc: i * 4, instruction: 0x13});
}
recorder.emit("trap", {cause: 9});
recorder.flush();

var summary = recorder.summary();
if (summary.emitted !== 11 || summary.flushed !== 11 ||
    summary.pending !== 0 || summary.failed) {
    throw new Error("Unexpected trace summary: " + JSON.stringify(summary));
}
var decoded = [], batchIndex, lineIndex;
for (batchIndex = 0; batchIndex < batches.length; batchIndex++) {
    for (lineIndex = 0; lineIndex < batches[batchIndex].length; lineIndex++) {
        decoded.push(JSON.parse(batches[batchIndex][lineIndex]));
    }
}
if (decoded.length !== 11) throw new Error("Trace event was lost");
for (i = 0; i < decoded.length; i++) {
    if (decoded[i].seq !== i) throw new Error("Non-monotonic sequence at " + i);
}
if (decoded[10].type !== "trap" || decoded[10].data.cause !== 9) {
    throw new Error("Final event mismatch");
}
print("PASS: RV64 append-only trace recorder");
print("events=" + summary.emitted + " batches=" + batches.length);
