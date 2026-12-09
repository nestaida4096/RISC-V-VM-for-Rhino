load("tests/rv64-event-recorder.js");

var lines = [];
var flushes = 0;
var closed = false;
var recorder = RV64EventRecorder.create({
    writeLine: function (line) { lines.push(line); },
    flush: function () { flushes++; },
    close: function () { closed = true; }
}, { flushEvery: 2 });

for (var i = 0; i < 10000; i++) {
    recorder.emit("instruction", { pc: i, privilege: 3 });
}
recorder.emit("trap", { cause: 9, pc: "0x80000000" });
var beforeClose = recorder.summary();
if (beforeClose.events !== 10001) throw new Error("event count mismatch");
if (beforeClose.counts.instruction !== 10000) throw new Error("instruction count mismatch");
if (beforeClose.counts.trap !== 1) throw new Error("trap count mismatch");
if (lines.length !== 10001) throw new Error("event was dropped");
var end = recorder.close({ reason: "smoke" });
if (!closed) throw new Error("sink was not closed");
if (lines.length !== 10002) throw new Error("end record missing");
if (JSON.parse(lines[0]).seq !== 0) throw new Error("first sequence mismatch");
if (JSON.parse(lines[10000]).seq !== 10000) throw new Error("last sequence mismatch");
if (JSON.parse(lines[10001]).type !== "journal.end") throw new Error("end type mismatch");
if (end.events !== 10002) throw new Error("closed count mismatch");
print("RV64 event recorder smoke: PASS events=" + end.events + " flushes=" + flushes);
