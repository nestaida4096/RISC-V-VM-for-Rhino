/*
 * Initial Sv39 page-table walker for RV64.
 *
 * This module exposes translation independently first. Physical accesses are
 * intentionally constrained to the current RV64 core's 32-bit RAM bus.
 * Load after rv64-word.js and rv64.js.
 */
(function (root) {
    "use strict";

    function install(vm) {
        var W = root.RV64Word;
        if (!W || !vm || typeof vm.load64 !== "function" || typeof vm.store64 !== "function") {
            throw new Error("Sv39 requires RV64Word and an initialized RV64VM");
        }
        var physicalLoad64 = vm.load64;
        var physicalStore64 = vm.store64;

        function pageFault(access, va, reason) {
            var cause = access === "fetch" ? 12 : (access === "load" ? 13 : 15);
            var error = new Error("Sv39 page fault (" + access + "): " + reason);
            error.rv64PageFault = true;
            error.rv64TrapCause = cause;
            error.rv64FaultAddress = va;
            throw error;
        }
        function accessFault(access, va, reason) {
            var cause = access === "fetch" ? 1 : (access === "load" ? 5 : 7);
            var error = new Error("Sv39 access fault (" + access + "): " + reason);
            error.rv64AccessFault = true;
            error.rv64TrapCause = cause;
            error.rv64FaultAddress = va;
            throw error;
        }
        function canonical(va) {
            var sign = (va.hi >>> 6) & 1;
            var upper = va.hi >>> 7;
            return sign ? upper === 0x01ffffff : upper === 0;
        }
        function physicalAddress(ppn, offset) {
            if (ppn < 0 || ppn > 0xfffff) throw new Error("physical PPN exceeds 32-bit bus");
            return W.fromUnsigned32(ppn * 4096 + offset);
        }
        function translate(va, access) {
            var satp = vm.readCSR(0x180);
            var mode = (satp.hi >>> 28) & 15;
            var effectivePrivilege = vm.privilege;
            var status = vm.readCSR(0x300);
            var mprv = (status.lo >>> 17) & 1;
            var mpp = (status.lo >>> 11) & 3;
            var vpn = [
                (va.lo >>> 12) & 511,
                (va.lo >>> 21) & 511,
                ((va.hi & 0x7f) << 1) | ((va.lo >>> 30) & 1)
            ];
            var rootPpn, tablePpn, level, pteAddress, pte, flags, ppn;
            var valid, readable, writable, executable, user, mxr, sum;
            var allowed, lowerMask, finalPpn, offset;
            if (mode === 0) return va;
            if (mode !== 8) pageFault(access, va, "unsupported SATP mode " + mode);
            if (access !== "fetch" && vm.privilege === 3 && mprv) effectivePrivilege = mpp;
            if (effectivePrivilege === 3) return va;
            if (!canonical(va)) pageFault(access, va, "non-canonical virtual address");
            if ((satp.hi & 0xfff) !== 0 || (satp.lo >>> 20) !== 0) {
                accessFault(access, va, "root page table is outside the 32-bit physical bus");
            }
            rootPpn = satp.lo >>> 0;
            tablePpn = rootPpn;
            for (level = 2; level >= 0; level--) {
                try {
                    pteAddress = W.fromUnsigned32(tablePpn * 4096 + vpn[level] * 8);
                    pte = physicalLoad64.call(vm, pteAddress);
                } catch (walkError) {
                    accessFault(access, va, "page-table read failed: " + walkError.message);
                }
                flags = pte.lo & 255;
                valid = (flags & 1) !== 0;
                readable = (flags & 2) !== 0;
                writable = (flags & 4) !== 0;
                executable = (flags & 8) !== 0;
                user = (flags & 16) !== 0;
                if (!valid || (writable && !readable)) pageFault(access, va, "invalid PTE");
                if (!readable && !executable) {
                    if (level === 0) pageFault(access, va, "non-leaf PTE at level zero");
                    if ((pte.hi !== 0) || ((pte.lo >>> 30) !== 0)) {
                        accessFault(access, va, "next-level page table exceeds 32-bit physical bus");
                    }
                    tablePpn = (pte.lo >>> 10) & 0xfffff;
                    continue;
                }
                if ((pte.hi !== 0) || ((pte.lo >>> 30) !== 0)) {
                    accessFault(access, va, "leaf physical page exceeds 32-bit bus");
                }
                ppn = (pte.lo >>> 10) & 0xfffff;
                lowerMask = level === 2 ? 0x3ffff : (level === 1 ? 0x1ff : 0);
                if ((ppn & lowerMask) !== 0) pageFault(access, va, "misaligned superpage");
                mxr = (status.lo >>> 19) & 1;
                sum = (status.lo >>> 18) & 1;
                allowed = access === "fetch" ? executable :
                    (access === "load" ? (readable || (mxr && executable)) : writable);
                if (!allowed) pageFault(access, va, "PTE permission denied");
                if (effectivePrivilege === 0 && !user) pageFault(access, va, "U-mode access to supervisor page");
                if (effectivePrivilege === 1 && user &&
                    (access === "fetch" || !sum)) pageFault(access, va, "S-mode access to user page denied");
                if (!(flags & 0x40) || (access === "store" && !(flags & 0x80))) {
                    flags |= 0x40;
                    if (access === "store") flags |= 0x80;
                    pte = W.create(pte.hi, pte.lo | flags);
                    try { physicalStore64.call(vm, pteAddress, pte); }
                    catch (updateError) {
                        accessFault(access, va, "PTE A/D update failed: " + updateError.message);
                    }
                }
                finalPpn = ppn;
                if (level >= 1) finalPpn |= vpn[0];
                if (level === 2) finalPpn = (ppn & ~0x3ffff) |
                    (vpn[1] << 9) | vpn[0];
                else if (level === 1) finalPpn = (ppn & ~0x1ff) | vpn[0];
                offset = va.lo & 4095;
                try { return physicalAddress(finalPpn, offset); }
                catch (physicalError) { accessFault(access, va, physicalError.message); }
            }
            pageFault(access, va, "page-table walk found no leaf PTE");
        }

        vm.translateSv39 = translate;
        if (typeof vm.flushTLB !== "function") {
            vm.flushTLB = function () { vm.tlbGeneration = (vm.tlbGeneration || 0) + 1; };
        }
        return vm;
    }

    root.RV64Sv39 = { install: install };
}(this));
