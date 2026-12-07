/*
 * Minimal ELF64 little-endian RISC-V PT_LOAD loader.
 * Rhino-compatible ES5; requires rv64-word.js and an RV64VM instance.
 * Supports ET_EXEC and ET_DYN (with an explicit optional loadBias).
 */
(function (root) {
    "use strict";

    function loadELF64(vm, bytes, options) {
        options = options || {};
        var W = root.RV64Word;
        if (!W || !vm || typeof vm.store8 !== "function" || !bytes) {
            throw new Error("RV64ELF requires RV64Word, an RV64VM, and image bytes");
        }
        function need(offset, length, label) {
            if (typeof offset !== "number" || typeof length !== "number" ||
                offset < 0 || length < 0 || offset + length > bytes.length ||
                offset + length < offset) {
                throw new Error("ELF64 " + label + " is outside the image");
            }
        }
        function u16(o) {
            need(o, 2, "field");
            return (bytes[o] | (bytes[o + 1] << 8)) >>> 0;
        }
        function u32(o) {
            need(o, 4, "field");
            return (bytes[o] | (bytes[o + 1] << 8) |
                (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0;
        }
        function u64(o) {
            return W.create(u32(o + 4), u32(o));
        }
        function addChecked(a, b, label) {
            var result = W.add(a, b);
            if (W.compareUnsigned(result, a) < 0) throw new Error("ELF64 " + label + " overflows");
            return result;
        }
        function safeIndex(value, label) {
            var high = value.hi >>> 0;
            var result = high * 4294967296 + (value.lo >>> 0);
            if (result > 9007199254740991 || Math.floor(result) !== result) {
                throw new Error("ELF64 " + label + " exceeds host image indexing range");
            }
            return result;
        }
        function fromSafeNumber(value) {
            return W.create(Math.floor(value / 4294967296), value >>> 0);
        }
        function pair(value, label) {
            if (value && typeof value.hi === "number" && typeof value.lo === "number") {
                return W.create(value.hi, value.lo);
            }
            if (typeof value === "number" && value >= 0 && value <= 4294967295 &&
                Math.floor(value) === value) return W.fromUnsigned32(value);
            throw new Error("ELF64 " + label + " must be a 64-bit word pair or unsigned 32-bit number");
        }

        need(0, 64, "header");
        if (bytes[0] !== 0x7f || bytes[1] !== 0x45 ||
            bytes[2] !== 0x4c || bytes[3] !== 0x46 ||
            bytes[4] !== 2 || bytes[5] !== 1 || bytes[6] !== 1) {
            throw new Error("Expected a little-endian ELF64 image");
        }
        var type = u16(16);
        if (type !== 2 && type !== 3) throw new Error("ELF64 must be ET_EXEC or ET_DYN");
        if (u16(18) !== 243) throw new Error("ELF64 machine is not RISC-V");
        if (u32(20) !== 1) throw new Error("Unsupported ELF64 version");
        var entry = u64(24);
        var phoff = safeIndex(u64(32), "program-header offset");
        var ehsize = u16(52);
        var phentsize = u16(54);
        var phnum = u16(56);
        if (ehsize < 64 || phentsize < 56 || phnum === 0) {
            throw new Error("Invalid ELF64 header or program-header table");
        }
        if (phoff + phentsize * phnum > bytes.length ||
            phoff + phentsize * phnum < phoff) {
            throw new Error("ELF64 program-header table is outside the image");
        }

        var bias = options.loadBias === undefined ? W.create(0, 0) :
            pair(options.loadBias, "loadBias");
        if (type === 2 && !W.isZero(bias)) {
            throw new Error("ELF64 ET_EXEC does not accept a loadBias");
        }
        var ramBase = vm.ramBaseWord || pair(vm.ramBase, "RAM base");
        var ramEnd = addChecked(ramBase, W.fromUnsigned32(0), "RAM end");
        var ramSize = vm.ramSize;
        var ramSizeWord = W.create(Math.floor(ramSize / 4294967296),
            ramSize >>> 0);
        ramEnd = addChecked(ramBase, ramSizeWord, "RAM end");

        var segments = [], i, p, flags, offset, vaddr, paddr, filesz, memsz;
        var fileOffset, fileSize, memorySize, loadAddress, virtualAddress, endAddress;
        for (i = 0; i < phnum; i++) {
            p = phoff + i * phentsize;
            if (u32(p) !== 1) continue; // PT_LOAD
            flags = u32(p + 4);
            offset = u64(p + 8);
            vaddr = u64(p + 16);
            paddr = u64(p + 24);
            filesz = u64(p + 32);
            memsz = u64(p + 40);
            if (W.compareUnsigned(filesz, memsz) > 0) {
                throw new Error("ELF64 PT_LOAD p_filesz exceeds p_memsz");
            }
            fileOffset = safeIndex(offset, "segment file offset");
            fileSize = safeIndex(filesz, "segment file size");
            memorySize = safeIndex(memsz, "segment memory size");
            need(fileOffset, fileSize, "segment data");
            virtualAddress = addChecked(vaddr, bias, "virtual segment address");
            loadAddress = W.isZero(paddr) ? virtualAddress :
                addChecked(paddr, bias, "physical segment address");
            endAddress = addChecked(loadAddress, memsz, "segment memory range");
            if (W.compareUnsigned(loadAddress, ramBase) < 0 ||
                W.compareUnsigned(endAddress, ramEnd) > 0) {
                throw new Error("ELF64 PT_LOAD segment is outside guest RAM");
            }
            if (memorySize > 0 && !options.validateOnly) {
                var j;
                for (j = 0; j < fileSize; j++) {
                    vm.store8(W.add(loadAddress, W.fromUnsigned32(j)), bytes[fileOffset + j] & 255);
                }
                for (j = fileSize; j < memorySize; j++) {
                    vm.store8(W.add(loadAddress, W.fromUnsigned32(j)), 0);
                }
            }
            segments.push({
                address: loadAddress,
                virtualAddress: virtualAddress,
                end: endAddress,
                fileSize: fileSize,
                memorySize: memorySize,
                flags: flags
            });
        }
        if (!segments.length) throw new Error("ELF64 contains no PT_LOAD segments");
        entry = addChecked(entry, bias, "entry point");
        var entryInExecutableSegment = false;
        for (i = 0; i < segments.length; i++) {
            if ((segments[i].flags & 1) &&
                W.compareUnsigned(entry, segments[i].virtualAddress) >= 0 &&
                W.compareUnsigned(entry, W.add(segments[i].virtualAddress,
                    fromSafeNumber(segments[i].memorySize))) < 0) {
                entryInExecutableSegment = true;
                break;
            }
        }
        if (!entryInExecutableSegment) {
            throw new Error("ELF64 entry point is not inside an executable PT_LOAD segment");
        }
        return { entry: entry, type: type, machine: 243, segments: segments };
    }

    root.RV64ELF = { load: loadELF64 };
}(this));
