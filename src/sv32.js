/*
 * Sv32 two-level page-table address translation.
 *
 * Load after rv32.js and rv32-privileged.js. The base core's instruction fetch
 * must use fetch32(); data accesses are translated by the wrapped load/store
 * methods. TLB entries are invalidated by SATP writes and SFENCE.VMA.
 */
(function (root) {
    "use strict";

    function install(vm) {
        var oldLoad8 = vm.load8, oldLoad16 = vm.load16, oldLoad32 = vm.load32;
        var oldStore8 = vm.store8, oldStore16 = vm.store16, oldStore32 = vm.store32;
        var oldFetch = vm.fetch32;
        vm.tlb = {};
        function pageFault(access, va) {
            if (vm._takeTrap) vm._takeTrap(access === "fetch" ? 12 :
                (access === "load" ? 13 : 15), va, false);
            var fault = new Error("Sv32 " + access + " page fault at 0x" + (va >>> 0).toString(16));
            fault.rv32PageFault = true;
            throw fault;
        }
        function translate(va, access) {
            va >>>= 0;
            if (!vm.csrs || !(vm.csrs.satp & 0x80000000)) return va;
            var effectivePrivilege = vm.privilege;
            if (access !== "fetch" && vm.privilege === 3 &&
                (vm.csrs.mstatus & (1 << 17))) {
                effectivePrivilege = (vm.csrs.mstatus >>> 11) & 3;
            }
            if (effectivePrivilege === 3) return va;
            var vpn = va >>> 12;
            var permissionMode = (vm.csrs.mstatus >>> 18) & 3;
            var accessIndex = access === "fetch" ? 0 :
                (access === "load" ? 1 : (access === "store" ? 2 : 3));
            var key = vpn * 64 + accessIndex * 16 +
                effectivePrivilege * 4 + permissionMode;
            var cached = vm.tlb[key];
            if (cached !== undefined) return (cached | (va & 4095)) >>> 0;
            var satp = vm.csrs.satp >>> 0;
            var rootPpn = satp & 0x003fffff;
            if (rootPpn > 0x000fffff) {
                return markAccessFault(new Error("Sv32 root page table exceeds 32-bit physical bus"),
                    access === "fetch" ? 1 : (access === "load" ? 5 : 7), va);
            }
            var rootPteAddress = ((rootPpn << 12) + (((va >>> 22) & 1023) * 4)) >>> 0;
            var pteAddress = rootPteAddress;
            var pte;
            try { pte = oldLoad32.call(vm, pteAddress) >>> 0; }
            catch (walkError) {
                return markAccessFault(walkError, access === "fetch" ? 1 :
                    (access === "load" ? 5 : 7), va);
            }
            if (!(pte & 1)) return pageFault(access, va);
            var ppn = pte >>> 10;
            var leaf = (pte & 0x0e) !== 0;
            var level = 1;
            if (!leaf) {
                // Sv32 non-leaf PTEs must not set U, A, or D.
                if (pte & 0x000000d0) return pageFault(access, va);
                if (ppn > 0x000fffff) {
                    return markAccessFault(new Error("Sv32 second-level page table exceeds 32-bit physical bus"),
                        access === "fetch" ? 1 : (access === "load" ? 5 : 7), va);
                }
                var nextPteAddress = (((ppn << 12) + (((va >>> 12) & 1023) * 4)) >>> 0);
                pteAddress = nextPteAddress;
                try { pte = oldLoad32.call(vm, nextPteAddress) >>> 0; }
                catch (walkError2) {
                    return markAccessFault(walkError2, access === "fetch" ? 1 :
                        (access === "load" ? 5 : 7), va);
                }
                if (!(pte & 1)) return pageFault(access, va);
                ppn = pte >>> 10;
                leaf = (pte & 0x0e) !== 0;
                level = 0;
            }
            if (!leaf || ((pte & 4) && !(pte & 2))) return pageFault(access, va);
            var user = (pte & 0x10) !== 0;
            var readable = (pte & 2) !== 0;
            var writable = (pte & 4) !== 0;
            var executable = (pte & 8) !== 0;
            var validAccess = access === "fetch" ? executable :
                (access === "load" ? (readable || ((vm.csrs.mstatus & (1 << 19)) && executable)) :
                    (access === "amo" ? (readable && writable) : (writable && readable)));
            if (!validAccess) return pageFault(access, va);
            if (effectivePrivilege === 0 && !user) return pageFault(access, va);
            if (effectivePrivilege === 1 && user &&
                (access === "fetch" || !(vm.csrs.mstatus & (1 << 18)))) return pageFault(access, va);
            if (level === 1) {
                if (ppn & 1023) return pageFault(access, va);
                ppn = (ppn & ~1023) | ((va >>> 12) & 1023);
            }
            if (!(pte & 0x40) ||
                ((access === "store" || access === "amo") && !(pte & 0x80))) {
                pte |= 0x40;
                if (access === "store" || access === "amo") pte |= 0x80;
                try { oldStore32.call(vm, pteAddress, pte); }
                catch (updateError) {
                    return markAccessFault(updateError, access === "fetch" ? 1 :
                        (access === "load" ? 5 : 7), va);
                }
            }
            if (ppn > 0x000fffff) {
                return markAccessFault(new Error("Sv32 translation exceeds 32-bit physical bus"),
                    access === "fetch" ? 1 : (access === "load" ? 5 : 7), va);
            }
            var physicalPage = ((ppn << 12) >>> 0);
            vm.tlb[key] = physicalPage;
            return (physicalPage | (va & 4095)) >>> 0;
        }
        function alignmentFault(cause, address) {
            var error = new Error("Misaligned guest address 0x" + (address >>> 0).toString(16));
            error.rv32MisalignedFault = cause;
            error.rv32FaultAddress = address >>> 0;
            throw error;
        }
        function markAccessFault(error, cause, address) {
            error.rv32AccessFault = cause;
            error.rv32FaultAddress = address >>> 0;
            throw error;
        }
        vm.fetch16 = function (va) {
            if (va & 1) return alignmentFault(0, va);
            var pa = translate(va, "fetch");
            try { return oldLoad16.call(vm, pa); }
            catch (error) { return markAccessFault(error, 1, va); }
        };
        vm.fetch32 = function (va) {
            if (va & 1) return alignmentFault(0, va);
            var low = vm.fetch16(va);
            var high = vm.fetch16((va + 2) >>> 0);
            return (low | (high << 16)) | 0;
        };
        vm.load8 = function (a) {
            var pa = translate(a, "load");
            try { return oldLoad8.call(vm, pa); }
            catch (error) { return markAccessFault(error, 5, a); }
        };
        vm.load16 = function (a) {
            if (a & 1) return alignmentFault(4, a);
            var pa = translate(a, "load");
            try { return oldLoad16.call(vm, pa); }
            catch (error) { return markAccessFault(error, 5, a); }
        };
        vm.load32 = function (a) {
            if (a & 3) return alignmentFault(4, a);
            var pa = translate(a, "load");
            try { return oldLoad32.call(vm, pa); }
            catch (error) { return markAccessFault(error, 5, a); }
        };
        vm.store8 = function (a, v) {
            var pa = translate(a, "store");
            if (vm.reservation !== undefined && vm.reservation === pa) vm.reservation = -1;
            try { return oldStore8.call(vm, pa, v); }
            catch (error) { return markAccessFault(error, 7, a); }
        };
        vm.store16 = function (a, v) {
            if (a & 1) return alignmentFault(6, a);
            var pa = translate(a, "store");
            if (vm.reservation !== undefined && vm.reservation >= pa && vm.reservation < pa + 2) vm.reservation = -1;
            try { return oldStore16.call(vm, pa, v); }
            catch (error) { return markAccessFault(error, 7, a); }
        };
        vm.store32 = function (a, v) {
            if (a & 3) return alignmentFault(6, a);
            var pa = translate(a, "store");
            if (vm.reservation !== undefined && vm.reservation >= pa && vm.reservation < pa + 4) vm.reservation = -1;
            try { return oldStore32.call(vm, pa, v); }
            catch (error) { return markAccessFault(error, 7, a); }
        };
        vm.translateAddress = translate;
        vm.flushTLB = function () { vm.tlb = {}; };
        return vm;
    }
    root.RV32Sv32 = { install: install };
}(this));
