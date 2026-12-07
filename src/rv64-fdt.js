/*
 * RV64 Linux Flattened Device Tree writer.
 * Emits 64-bit address/size cells without changing the RV32FDT implementation.
 * Rhino-compatible ES5; requires rv64-word.js.
 */
(function (root) {
    "use strict";
    var MAGIC = 0xd00dfeed, BEGIN_NODE = 1, END_NODE = 2, PROP = 3, END = 9;
    var W = null;

    function be32(out, value) {
        out.push((value >>> 24) & 255, (value >>> 16) & 255,
            (value >>> 8) & 255, value & 255);
    }
    function align4(out) { while (out.length & 3) out.push(0); }
    function utf8(value) {
        var out = [], i, c, d;
        for (i = 0; i < value.length; i++) {
            c = value.charCodeAt(i);
            if (c < 128) out.push(c);
            else if (c < 2048) out.push(192 | (c >> 6), 128 | (c & 63));
            else if (c >= 0xd800 && c <= 0xdbff && i + 1 < value.length) {
                d = value.charCodeAt(++i);
                c = 0x10000 + (((c - 0xd800) << 10) | (d - 0xdc00));
                out.push(240 | (c >> 18), 128 | ((c >> 12) & 63),
                    128 | ((c >> 6) & 63), 128 | (c & 63));
            } else out.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
        }
        return out;
    }
    function cstring(value) { var a = utf8(value); a.push(0); return a; }
    function word(value, label) {
        if (value && typeof value.hi === "number" && typeof value.lo === "number") {
            return W.create(value.hi, value.lo);
        }
        if (typeof value === "number" && value >= 0 &&
            value <= 4294967295 && Math.floor(value) === value) return W.fromUnsigned32(value);
        throw new Error("RV64FDT " + label + " must be a 64-bit word pair or unsigned 32-bit number");
    }
    function hex(value) { return W.toHex(value).substring(2); }
    function cell32(value) { var out = []; be32(out, value); return out; }
    function cells64(value) {
        var v = word(value, "cell value"), out = [];
        be32(out, v.hi); be32(out, v.lo);
        return out;
    }
    function Builder() {
        this.structure = [];
        this.strings = [];
        this.offsets = {};
    }
    Builder.prototype.nameOffset = function (name) {
        if (this.offsets[name] !== undefined) return this.offsets[name];
        var offset = this.strings.length, bytes = cstring(name), i;
        for (i = 0; i < bytes.length; i++) this.strings.push(bytes[i]);
        this.offsets[name] = offset;
        return offset;
    };
    Builder.prototype.begin = function (name) {
        be32(this.structure, BEGIN_NODE);
        var bytes = cstring(name), i;
        for (i = 0; i < bytes.length; i++) this.structure.push(bytes[i]);
        align4(this.structure);
    };
    Builder.prototype.end = function () { be32(this.structure, END_NODE); };
    Builder.prototype.property = function (name, bytes) {
        be32(this.structure, PROP); be32(this.structure, bytes.length);
        be32(this.structure, this.nameOffset(name));
        var i;
        for (i = 0; i < bytes.length; i++) this.structure.push(bytes[i] & 255);
        align4(this.structure);
    };
    Builder.prototype.string = function (name, value) { this.property(name, cstring(value)); };
    Builder.prototype.u32 = function (name, value) {
        var a = []; be32(a, value); this.property(name, a);
    };
    Builder.prototype.u64 = function (name, value) { this.property(name, cells64(value)); };
    Builder.prototype.reg = function (name, address, size) {
        this.property(name, cells64(address).concat(cells64(size)));
    };
    Builder.prototype.finish = function () {
        be32(this.structure, END);
        var reserve = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0], offReserve = 40;
        var offStruct = offReserve + reserve.length;
        var offStrings = offStruct + this.structure.length;
        var total = offStrings + this.strings.length, out = [], i;
        be32(out, MAGIC); be32(out, total); be32(out, offStruct);
        be32(out, offStrings); be32(out, offReserve);
        be32(out, 17); be32(out, 16); be32(out, 0);
        be32(out, this.strings.length); be32(out, this.structure.length);
        for (i = 0; i < reserve.length; i++) out.push(reserve[i]);
        for (i = 0; i < this.structure.length; i++) out.push(this.structure[i]);
        for (i = 0; i < this.strings.length; i++) out.push(this.strings[i]);
        return out;
    };

    function createLinuxDTB(options) {
        options = options || {};
        W = root.RV64Word;
        if (!W) throw new Error("Load rv64-word.js before rv64-fdt.js");
        var memoryBase = word(options.memoryBase === undefined ? 0x80000000 : options.memoryBase, "memoryBase");
        var memorySize = word(options.memorySize === undefined ? 128 * 1024 * 1024 : options.memorySize, "memorySize");
        var uartBase = word(options.uartBase === undefined ? 0x10000000 : options.uartBase, "uartBase");
        var uartSize = word(options.uartSize === undefined ? 0x100 : options.uartSize, "uartSize");
        var clintBase = word(options.clintBase === undefined ? 0x02000000 : options.clintBase, "clintBase");
        var clintSize = word(options.clintSize === undefined ? 0x10000 : options.clintSize, "clintSize");
        var plicBase = word(options.plicBase === undefined ? 0x0c000000 : options.plicBase, "plicBase");
        var plicSize = word(options.plicSize === undefined ? 0x400000 : options.plicSize, "plicSize");
        var clockHz = options.clockHz || 10000000;
        var hartId = options.hartId || 0;
        var b = new Builder(), memoryName = "memory@" + hex(memoryBase);
        var uartName = "serial@" + hex(uartBase);
        var clintName = "clint@" + hex(clintBase);
        var plicName = "plic@" + hex(plicBase);
        var includeSoc = options.includeSoc !== false;

        b.begin("");
        b.u32("#address-cells", 2); b.u32("#size-cells", 2);
        b.string("compatible", "riscv-virtio");
        b.string("model", "Rhino RV64 Linux virtual machine");
        if (includeSoc) {
            b.begin("aliases"); b.string("serial0", "/soc/" + uartName); b.end();
        }
        b.begin("chosen");
        b.string("bootargs", options.bootargs || (includeSoc ? "console=ttyS0 earlycon=sbi" : "" ));
        if (includeSoc) b.string("stdout-path", "/soc/" + uartName + ":115200n8");
        if (options.initrdStart !== undefined && options.initrdEnd !== undefined) {
            b.u64("linux,initrd-start", options.initrdStart);
            b.u64("linux,initrd-end", options.initrdEnd);
        }
        b.end();
        b.begin(memoryName); b.string("device_type", "memory");
        b.reg("reg", memoryBase, memorySize); b.end();

        b.begin("cpus"); b.u32("#address-cells", 1); b.u32("#size-cells", 0);
        b.u32("timebase-frequency", clockHz);
        b.begin("cpu@" + (hartId >>> 0).toString(16));
        b.u32("phandle", 1); b.u32("reg", hartId);
        b.string("device_type", "cpu"); b.string("compatible", "riscv");
        b.string("status", "okay");
        b.string("riscv,isa", options.isa || "rv64imac_zicsr_zifencei");
        b.string("riscv,isa-base", "rv64i");
        b.string("riscv,mmu", "riscv,sv39");
        b.string("mmu-type", "riscv,sv39");
        b.begin("interrupt-controller");
        b.u32("#interrupt-cells", 1); b.string("compatible", "riscv,cpu-intc");
        b.property("interrupt-controller", []); b.u32("phandle", 2); b.end();
        b.end(); b.end();

        if (includeSoc) {
        b.begin("soc"); b.string("compatible", "simple-bus");
        b.u32("#address-cells", 2); b.u32("#size-cells", 2);
        b.property("ranges", []);
        b.begin(clintName); b.string("compatible", "sifive,clint0");
        b.reg("reg", clintBase, clintSize);
        var hartCell = []; be32(hartCell, 2);
        b.property("interrupts-extended", hartCell.concat(cell32(3), hartCell, cell32(7)));
        b.end();
        b.begin(plicName); b.string("compatible", "sifive,plic-1.0.0");
        b.reg("reg", plicBase, plicSize);
        b.u32("#interrupt-cells", 1); b.property("interrupt-controller", []);
        b.u32("riscv,ndev", 31); b.u32("phandle", 3);
        b.property("interrupts-extended", hartCell.concat(cell32(11), hartCell, cell32(9)));
        b.end();
        b.begin(uartName); b.string("compatible", "ns16550a");
        b.reg("reg", uartBase, uartSize); b.u32("clock-frequency", 3686400);
        b.u32("current-speed", 115200); b.u32("reg-shift", 0);
        b.u32("reg-io-width", 1); b.string("status", "okay");
        b.u32("interrupt-parent", 3); b.u32("interrupts", 10); b.end();
        b.end(); b.end();
        }
        return b.finish();
    }

    function writeLinuxDTB(vm, address, options) {
        W = root.RV64Word;
        var base = word(address, "DTB address");
        var bytes = createLinuxDTB(options), i;
        for (i = 0; i < bytes.length; i++) vm.store8(W.add(base, W.fromUnsigned32(i)), bytes[i]);
        return { address: base, size: bytes.length, bytes: bytes };
    }
    root.RV64FDT = { Builder: Builder, createLinuxDTB: createLinuxDTB, writeLinuxDTB: writeLinuxDTB };
}(this));
