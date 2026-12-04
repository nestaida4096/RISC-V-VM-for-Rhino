/*
 * Flattened Device Tree (FDT) writer for the Rhino RISC-V VM.
 *
 * Pure ES5 JavaScript. No Java interop, filesystem, Node.js, or dependencies.
 * Produces a DTB byte array and can copy it into RV32VM RAM.
 */
(function (root) {
    "use strict";

    var FDT_MAGIC = 0xd00dfeed;
    var FDT_BEGIN_NODE = 1;
    var FDT_END_NODE = 2;
    var FDT_PROP = 3;
    var FDT_END = 9;

    function be32(out, value) {
        out.push((value >>> 24) & 255);
        out.push((value >>> 16) & 255);
        out.push((value >>> 8) & 255);
        out.push(value & 255);
    }

    function align4(out) {
        while ((out.length & 3) !== 0) out.push(0);
    }

    function utf8(text) {
        var out = [];
        var i, c, c2, c3;
        for (i = 0; i < text.length; i++) {
            c = text.charCodeAt(i);
            if (c < 128) out.push(c);
            else if (c < 2048) {
                out.push(192 | (c >> 6), 128 | (c & 63));
            } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
                c2 = text.charCodeAt(++i);
                c = 0x10000 + (((c - 0xd800) << 10) | (c2 - 0xdc00));
                out.push(240 | (c >> 18), 128 | ((c >> 12) & 63),
                    128 | ((c >> 6) & 63), 128 | (c & 63));
            } else {
                c3 = c;
                out.push(224 | (c3 >> 12), 128 | ((c3 >> 6) & 63), 128 | (c3 & 63));
            }
        }
        return out;
    }

    function cstring(text) {
        var bytes = utf8(text);
        bytes.push(0);
        return bytes;
    }

    function cells32(values) {
        var out = [];
        var i;
        for (i = 0; i < values.length; i++) be32(out, values[i]);
        return out;
    }

    function FDTBuilder() {
        this.structure = [];
        this.strings = [];
        this.stringOffsets = {};
    }

    FDTBuilder.prototype._nameOffset = function (name) {
        if (this.stringOffsets[name] !== undefined) return this.stringOffsets[name];
        var offset = this.strings.length;
        var bytes = cstring(name);
        var i;
        for (i = 0; i < bytes.length; i++) this.strings.push(bytes[i]);
        this.stringOffsets[name] = offset;
        return offset;
    };

    FDTBuilder.prototype.beginNode = function (name) {
        be32(this.structure, FDT_BEGIN_NODE);
        var bytes = cstring(name);
        var i;
        for (i = 0; i < bytes.length; i++) this.structure.push(bytes[i]);
        align4(this.structure);
    };

    FDTBuilder.prototype.endNode = function () {
        be32(this.structure, FDT_END_NODE);
    };

    FDTBuilder.prototype.property = function (name, bytes) {
        be32(this.structure, FDT_PROP);
        be32(this.structure, bytes.length);
        be32(this.structure, this._nameOffset(name));
        var i;
        for (i = 0; i < bytes.length; i++) this.structure.push(bytes[i] & 255);
        align4(this.structure);
    };

    FDTBuilder.prototype.string = function (name, value) {
        this.property(name, cstring(value));
    };

    FDTBuilder.prototype.stringList = function (name, values) {
        var bytes = [], i, part;
        for (i = 0; i < values.length; i++) {
            part = cstring(values[i]);
            bytes = bytes.concat(part);
        }
        this.property(name, bytes);
    };

    FDTBuilder.prototype.u32 = function (name, value) {
        this.property(name, cells32([value]));
    };

    FDTBuilder.prototype.u32Array = function (name, values) {
        this.property(name, cells32(values));
    };

    FDTBuilder.prototype.finish = function () {
        be32(this.structure, FDT_END);

        var reserve = [];
        be32(reserve, 0);
        be32(reserve, 0);
        be32(reserve, 0);
        be32(reserve, 0);

        var headerSize = 40;
        var offReserve = headerSize;
        var offStruct = offReserve + reserve.length;
        var offStrings = offStruct + this.structure.length;
        var total = offStrings + this.strings.length;
        var out = [];

        be32(out, FDT_MAGIC);
        be32(out, total);
        be32(out, offStruct);
        be32(out, offStrings);
        be32(out, offReserve);
        be32(out, 17);       // version
        be32(out, 16);       // last compatible version
        be32(out, 0);        // boot CPU ID
        be32(out, this.strings.length);
        be32(out, this.structure.length);

        var i;
        for (i = 0; i < reserve.length; i++) out.push(reserve[i]);
        for (i = 0; i < this.structure.length; i++) out.push(this.structure[i]);
        for (i = 0; i < this.strings.length; i++) out.push(this.strings[i]);
        return out;
    };

    function createLinuxDTB(options) {
        options = options || {};
        var memoryBase = options.memoryBase === undefined ? 0x80000000 : options.memoryBase;
        var memorySize = options.memorySize === undefined ? 32 * 1024 * 1024 : options.memorySize;
        var uartBase = options.uartBase === undefined ? 0x10000000 : options.uartBase;
        var uartSize = options.uartSize === undefined ? 0x100 : options.uartSize;
        var clintBase = options.clintBase === undefined ? 0x02000000 : options.clintBase;
        var clintSize = options.clintSize === undefined ? 0x10000 : options.clintSize;
        var plicBase = options.plicBase === undefined ? 0x0c000000 : options.plicBase;
        var plicSize = options.plicSize === undefined ? 0x400000 : options.plicSize;
        var clockHz = options.clockHz || 10000000;
        var b = new FDTBuilder();

        b.beginNode("");
        b.u32("#address-cells", 1);
        b.u32("#size-cells", 1);
        b.string("compatible", "riscv-virtio");
        b.string("model", "Rhino RV32 Linux virtual machine");

        b.beginNode("aliases");
        b.string("serial0", "/soc/serial@" + (uartBase >>> 0).toString(16));
        b.endNode();

        b.beginNode("chosen");
        b.string("bootargs", options.bootargs || "console=ttyS0 earlycon=sbi");
        b.string("stdout-path", "/soc/serial@" + (uartBase >>> 0).toString(16) + ":115200n8");
        if (options.initrdStart !== undefined && options.initrdEnd !== undefined) {
            b.u32("linux,initrd-start", options.initrdStart);
            b.u32("linux,initrd-end", options.initrdEnd);
        }
        b.endNode();

        b.beginNode("memory@" + (memoryBase >>> 0).toString(16));
        b.string("device_type", "memory");
        b.u32Array("reg", [memoryBase, memorySize]);
        b.endNode();

        b.beginNode("cpus");
        b.u32("#address-cells", 1);
        b.u32("#size-cells", 0);
        b.u32("timebase-frequency", clockHz);
        b.beginNode("cpu@0");
        b.u32("phandle", 1);
        b.u32("reg", 0);
        b.string("device_type", "cpu");
        b.string("compatible", "riscv");
        b.string("status", "okay");
        b.string("riscv,isa", options.isa || "rv32imac_zicntr_zicsr_zifencei");
        b.string("riscv,isa-base", "rv32i");
        b.stringList("riscv,isa-extensions", [
            "i", "m", "a", "c", "zicntr", "zicsr", "zifencei"
        ]);
        b.string("mmu-type", "riscv,sv32");
        b.beginNode("interrupt-controller");
        b.u32("#interrupt-cells", 1);
        b.string("compatible", "riscv,cpu-intc");
        b.property("interrupt-controller", []);
        b.u32("phandle", 2);
        b.endNode();
        b.endNode();
        b.endNode();

        b.beginNode("soc");
        b.string("compatible", "simple-bus");
        b.u32("#address-cells", 1);
        b.u32("#size-cells", 1);
        b.property("ranges", []);

        b.beginNode("clint@" + (clintBase >>> 0).toString(16));
        b.stringList("compatible", ["sifive,clint0", "riscv,clint0"]);
        b.u32Array("reg", [clintBase, clintSize]);
        b.u32Array("interrupts-extended", [2, 3, 2, 7]);
        b.endNode();

        b.beginNode("plic@" + (plicBase >>> 0).toString(16));
        b.string("compatible", "sifive,plic-1.0.0");
        b.u32Array("reg", [plicBase, plicSize]);
        b.u32("#address-cells", 0);
        b.u32("#interrupt-cells", 1);
        b.property("interrupt-controller", []);
        b.u32("riscv,ndev", 31);
        b.u32("phandle", 3);
        b.u32Array("interrupts-extended", [2, 11, 2, 9]);
        b.endNode();

        b.beginNode("serial@" + (uartBase >>> 0).toString(16));
        b.string("compatible", "ns16550a");
        b.u32Array("reg", [uartBase, uartSize]);
        b.u32("clock-frequency", 3686400);
        b.u32("current-speed", 115200);
        b.u32("reg-shift", 0);
        b.u32("reg-io-width", 1);
        b.string("status", "okay");
        b.u32("interrupt-parent", 3);
        b.u32("interrupts", 10);
        b.endNode();

        b.endNode();
        b.endNode();
        return b.finish();
    }

    function writeLinuxDTB(vm, address, options) {
        var bytes = createLinuxDTB(options);
        var i;
        for (i = 0; i < bytes.length; i++) vm.store8((address + i) >>> 0, bytes[i]);
        return { address: address >>> 0, size: bytes.length, bytes: bytes };
    }

    root.RV32FDT = {
        Builder: FDTBuilder,
        createLinuxDTB: createLinuxDTB,
        writeLinuxDTB: writeLinuxDTB
    };
}(this));
