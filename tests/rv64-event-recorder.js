/*
 * Append-only RV64 diagnostic event journal.
 * ES5-compatible. The production sink is a buffered Java writer; tests may
 * inject a sink with writeLine/close methods. No ring buffer or event cap.
 */
var RV64EventRecorder = (function () {
    "use strict";

    function create(sink, options) {
        options = options || {};
        if (!sink || typeof sink.writeLine !== "function") {
            throw new Error("RV64 event recorder requires a writeLine sink");
        }
        var sequence = 0;
        var counts = {};
        var closed = false;
        var failed = null;
        var flushEvery = options.flushEvery || 2048;

        function emit(type, data) {
            if (closed) throw new Error("RV64 event recorder is closed");
            if (failed) throw failed;
            var event = {
                seq: sequence,
                type: String(type),
                data: data === undefined ? null : data
            };
            var line;
            try {
                line = JSON.stringify(event);
                sink.writeLine(line);
                sequence++;
                counts[event.type] = (counts[event.type] || 0) + 1;
                if (sequence % flushEvery === 0 && typeof sink.flush === "function") {
                    sink.flush();
                }
            } catch (error) {
                failed = error;
                throw error;
            }
            return event.seq;
        }

        function summary() {
            var result = {};
            Object.keys(counts).sort().forEach(function (key) {
                result[key] = counts[key];
            });
            return {
                events: sequence,
                counts: result,
                failed: !!failed,
                error: failed ? String(failed.message || failed) : null
            };
        }

        function close(extra) {
            if (closed) return summary();
            if (!failed) emit("journal.end", {
                summary: summary(),
                extra: extra === undefined ? null : extra
            });
            if (typeof sink.flush === "function") sink.flush();
            if (typeof sink.close === "function") sink.close();
            closed = true;
            return summary();
        }

        return { emit: emit, summary: summary, close: close };
    }

    function openFile(path, options) {
        var Writer, BufferedWriter, FileWriter, writer;
        if (typeof Java !== "undefined" && Java.type) {
            BufferedWriter = Java.type("java.io.BufferedWriter");
            FileWriter = Java.type("java.io.FileWriter");
        } else if (typeof Packages !== "undefined") {
            BufferedWriter = Packages.java.io.BufferedWriter;
            FileWriter = Packages.java.io.FileWriter;
        } else {
            throw new Error("Java file I/O is unavailable; refusing an incomplete event journal");
        }
        writer = new BufferedWriter(new FileWriter(String(path), false), 1024 * 1024);
        return create({
            writeLine: function (line) {
                writer.write(String(line));
                writer.newLine();
            },
            flush: function () { writer.flush(); },
            close: function () { writer.close(); }
        }, options);
    }

    function openChunkedGzip(pathPrefix, options) {
        var BufferedWriter, OutputStreamWriter, FileOutputStream, GZIPOutputStream;
        if (typeof Java !== "undefined" && Java.type) {
            BufferedWriter = Java.type("java.io.BufferedWriter");
            OutputStreamWriter = Java.type("java.io.OutputStreamWriter");
            FileOutputStream = Java.type("java.io.FileOutputStream");
            GZIPOutputStream = Java.type("java.util.zip.GZIPOutputStream");
        } else if (typeof Packages !== "undefined") {
            BufferedWriter = Packages.java.io.BufferedWriter;
            OutputStreamWriter = Packages.java.io.OutputStreamWriter;
            FileOutputStream = Packages.java.io.FileOutputStream;
            GZIPOutputStream = Packages.java.util.zip.GZIPOutputStream;
        } else {
            throw new Error("Java gzip file I/O is unavailable; refusing an incomplete event journal");
        }
        options = options || {};
        var maxEventsPerFile = options.maxEventsPerFile || 1000000;
        var fileIndex = 0;
        var eventsInFile = 0;
        var writer = null;
        var files = [];
        function openNext() {
            var suffix = ("000000" + (fileIndex + 1)).slice(-6);
            var path = String(pathPrefix) + suffix + ".jsonl.gz";
            writer = new BufferedWriter(new OutputStreamWriter(
                new GZIPOutputStream(new FileOutputStream(path)), "UTF-8"), 1024 * 1024);
            files.push(path);
            fileIndex++;
            eventsInFile = 0;
        }
        function closeCurrent() {
            if (writer) {
                writer.flush();
                writer.close();
                writer = null;
            }
        }
        return create({
            writeLine: function (line) {
                if (!writer) openNext();
                writer.write(String(line));
                writer.newLine();
                eventsInFile++;
                if (eventsInFile >= maxEventsPerFile) closeCurrent();
            },
            flush: function () { if (writer) writer.flush(); },
            close: closeCurrent
        }, options);
    }

    return { create: create, openFile: openFile, openChunkedGzip: openChunkedGzip };
}());
