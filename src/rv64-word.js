/*
 * RV64 64-bit word primitives for Rhino-compatible ES5 JavaScript.
 *
 * A word is represented as { hi: signed 32-bit, lo: signed 32-bit }.
 * No BigInt, typed-array dependency, Java interop, or host-specific API.
 * This module is the arithmetic foundation for the RV64 CPU and Sv39 MMU.
 */
(function (root) {
    "use strict";

    function word(hi, lo) {
        return { hi: hi | 0, lo: lo | 0 };
    }

    function fromSigned32(value) {
        value |= 0;
        return word(value < 0 ? -1 : 0, value);
    }

    function fromUnsigned32(value) {
        return word(0, value | 0);
    }

    function add(a, b) {
        var low = (a.lo >>> 0) + (b.lo >>> 0);
        return word((a.hi + b.hi + (low >= 4294967296 ? 1 : 0)) | 0, low | 0);
    }

    function subtract(a, b) {
        var al = a.lo >>> 0;
        var bl = b.lo >>> 0;
        return word((a.hi - b.hi - (al < bl ? 1 : 0)) | 0, (al - bl) | 0);
    }

    function negate(a) {
        return add(word(~a.hi, ~a.lo), word(0, 1));
    }

    function bitAnd(a, b) {
        return word(a.hi & b.hi, a.lo & b.lo);
    }

    function bitOr(a, b) {
        return word(a.hi | b.hi, a.lo | b.lo);
    }

    function bitXor(a, b) {
        return word(a.hi ^ b.hi, a.lo ^ b.lo);
    }

    function bitNot(a) {
        return word(~a.hi, ~a.lo);
    }

    function shiftLeft(a, amount) {
        var n = amount & 63;
        if (n === 0) return word(a.hi, a.lo);
        if (n < 32) {
            return word((a.hi << n) | (a.lo >>> (32 - n)), a.lo << n);
        }
        return word(a.lo << (n - 32), 0);
    }

    function shiftRightUnsigned(a, amount) {
        var n = amount & 63;
        if (n === 0) return word(a.hi, a.lo);
        if (n < 32) {
            return word(a.hi >>> n, (a.lo >>> n) | (a.hi << (32 - n)));
        }
        return word(0, a.hi >>> (n - 32));
    }

    function shiftRightSigned(a, amount) {
        var n = amount & 63;
        if (n === 0) return word(a.hi, a.lo);
        if (n < 32) {
            return word(a.hi >> n, (a.lo >>> n) | (a.hi << (32 - n)));
        }
        return word(a.hi < 0 ? -1 : 0, a.hi >> (n - 32));
    }

    function compareUnsigned(a, b) {
        var ah = a.hi >>> 0, bh = b.hi >>> 0;
        var al, bl;
        if (ah < bh) return -1;
        if (ah > bh) return 1;
        al = a.lo >>> 0;
        bl = b.lo >>> 0;
        return al < bl ? -1 : (al > bl ? 1 : 0);
    }

    function compareSigned(a, b) {
        if (a.hi < b.hi) return -1;
        if (a.hi > b.hi) return 1;
        return compareUnsigned(word(0, a.lo), word(0, b.lo));
    }

    function equal(a, b) {
        return a.hi === b.hi && a.lo === b.lo;
    }

    function isZero(a) {
        return a.hi === 0 && a.lo === 0;
    }

    function hex32(value) {
        var text = (value >>> 0).toString(16);
        return ("00000000" + text).slice(-8);
    }

    function toHex(a) {
        return "0x" + hex32(a.hi) + hex32(a.lo);
    }

    root.RV64Word = {
        create: word,
        fromSigned32: fromSigned32,
        fromUnsigned32: fromUnsigned32,
        add: add,
        subtract: subtract,
        negate: negate,
        and: bitAnd,
        or: bitOr,
        xor: bitXor,
        not: bitNot,
        shiftLeft: shiftLeft,
        shiftRightUnsigned: shiftRightUnsigned,
        shiftRightSigned: shiftRightSigned,
        compareUnsigned: compareUnsigned,
        compareSigned: compareSigned,
        equal: equal,
        isZero: isZero,
        toHex: toHex
    };
}(this));
