/*
 * Append-only RV64 diagnostic event stream.
 *
 * Events are assigned a monotonically increasing sequence number and sent
 * to a caller-provided sink in bounded batches. No event-count limit,
 * sampling, ring buffer, or silent eviction is used here.
 * ES5 only; the sink owns durable storage and error handling.
 */
(function (root) {
    "use strict";

    function RV64TraceRecorder(options) {
        options = options || {};
        if (typeof options.sink !== "function") {
            throw new Error("RV64TraceRecorder requires a sink function");
        }
        this.sink = options.sink;
        this.batchSize = options.batchSize || 128;
        if (this.batchSize < 1) this.batchSize = 128;
        this.sequence = 0;
        this.emitted = 0;
        this.flushed = 0;
        this.failed = false;
        this.failure = null;
        this.batch = [];
    }

    RV64TraceRecorder.prototype.emit = function (type, data) {
        if (this.failed) throw this.failure;
        var event = {
            seq: this.sequence++,
            type: String(type),
            data: data === undefined ? null : data
        };
        this.batch.push(JSON.stringify(event));
        this.emitted++;
        if (this.batch.length >= this.batchSize) this.flush();
        return event.seq;
    };

    RV64TraceRecorder.prototype.flush = function () {
        if (this.failed) throw this.failure;
        if (!this.batch.length) return;
        var lines = this.batch;
        this.batch = [];
        try {
            this.sink(lines);
            this.flushed += lines.length;
        } catch (error) {
            this.failed = true;
            this.failure = error;
            throw error;
        }
    };

    RV64TraceRecorder.prototype.summary = function () {
        return {
            emitted: this.emitted,
            flushed: this.flushed,
            pending: this.batch.length,
            failed: this.failed,
            sequenceNext: this.sequence
        };
    };

    root.RV64TraceRecorder = RV64TraceRecorder;
}(this));
