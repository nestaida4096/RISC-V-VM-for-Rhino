/*
 * Sv39 page-table walker with a software TLB.
 *
 * Rhino-compatible ES5. Physical accesses remain limited to the RV64 core's
 * current 32-bit bus. Load after rv64-word.js and rv64.js.
 */
(function (root) {
    "use strict";

    function install(vm, options) {
        var W = root.RV64Word;
        options = options || {};
        if (!W || !vm || typeof vm.load64 !== "function" || typeof vm.store64 !== "function") {
            throw new Error("Sv39 requires RV64Word and an initialized RV64VM");
        }
        var physicalLoad64 = vm.load64;
        var physicalStore64 = vm.store64;
        var tlb = [];
        var maxEntries = options.tlbEntries || 256;
        var stats = { hits: 0, misses: 0, invalidations: 0, evictions: 0 };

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
        function ptePPN(pte) {
            return W.create((pte.hi >>> 10) & 0x00000fff,
                ((pte.lo >>> 10) | ((pte.hi & 0x3ff) << 22)) | 0);
        }
        function physicalAddress(ppn, offset) {
            return W.add(W.shiftLeft(ppn, 12), offset);
        }
        function pageOffset(va, shift) {
            var mask = shift === 30 ? 0x3fffffff :
                (shift === 21 ? 0x1fffff : 0xfff);
            return W.and(va, W.fromUnsigned32(mask));
        }
        function ppnMisaligned(ppn, level) {
            var mask = level === 2 ? 0x3ffff : (level === 1 ? 0x1ff : 0);
            return (ppn.lo & mask) !== 0;
        }
        function applySuperpageVPN(ppn, level, va) {
            /*
             * Superpage PPN alignment is checked during the walk. The
             * corresponding VPN bits are already represented by the
             * superpage byte offset, so merging them into PPN here would
             * count those bits twice when physicalAddress adds the offset.
             */
            return W.create(ppn.hi, ppn.lo);
        }
        function pageShift(level) { return level === 2 ? 30 : (level === 1 ? 21 : 12); }
        function virtualBase(va, shift) {
            return W.shiftLeft(W.shiftRightUnsigned(va, shift), shift);
        }
        function findEntry(va, asid) {
            var i, entry, base;
            for (i = tlb.length - 1; i >= 0; i--) {
                entry = tlb[i];
                if (!entry.global && entry.asid !== asid) continue;
                base = virtualBase(va, entry.shift);
                if (W.equal(base, entry.vaBase)) return entry;
            }
            return null;
        }
        function checkPermission(entry, access, effectivePrivilege, status, va) {
            var flags = entry.flags;
            var readable = (flags & 2) !== 0;
            var writable = (flags & 4) !== 0;
            var executable = (flags & 8) !== 0;
            var user = (flags & 16) !== 0;
            var mxr = (status.lo >>> 19) & 1;
            var sum = (status.lo >>> 18) & 1;
            var allowed = access === "fetch" ? executable :
                (access === "load" ? (readable || (mxr && executable)) :
                    (access === "amo" ? (readable && writable) : writable));
            if (!allowed) pageFault(access, va, "PTE permission denied");
            if (effectivePrivilege === 0 && !user) pageFault(access, va, "U-mode access to supervisor page");
            if (effectivePrivilege === 1 && user &&
                (access === "fetch" || !sum)) pageFault(access, va, "S-mode access to user page");
        }
        function updateAccessDirty(entry, access, va) {
            var needed = 0x40 | ((access === "store" || access === "amo") ? 0x80 : 0);
            if ((entry.flags & needed) === needed) return;
            entry.flags |= needed;
            try {
                physicalStore64.call(vm, entry.pteAddress,
                    W.create(entry.pte.hi, (entry.pte.lo & ~255) | entry.flags));
                entry.pte = W.create(entry.pte.hi, (entry.pte.lo & ~255) | entry.flags);
            } catch (updateError) {
                accessFault(access, va, "PTE A/D update failed: " + updateError.message);
            }
        }
        function resolveEntry(entry, va, access, effectivePrivilege, status) {
            var vpn0 = (va.lo >>> 12) & 511;
            var vpn1 = (va.lo >>> 21) & 511;
            var ppn = entry.ppn;
            var finalPpn;
            checkPermission(entry, access, effectivePrivilege, status, va);
            updateAccessDirty(entry, access, va);
            finalPpn = applySuperpageVPN(ppn, entry.level, va);
            try {
                return physicalAddress(finalPpn, pageOffset(va, entry.shift));
            } catch (physicalError) {
                accessFault(access, va, physicalError.message);
            }
        }
        function addEntry(entry) {
            if (tlb.length >= maxEntries) {
                tlb.shift();
                stats.evictions++;
            }
            tlb.push(entry);
        }
        function translate(va, access) {
            var trace = {
                virtualAddress: W.create(va.hi, va.lo),
                access: access,
                privilege: vm.privilege,
                steps: [],
                outcome: "walking"
            };
            vm.lastSv39Walk = trace;
            var satp = vm.readCSR(0x180);
            var mode = (satp.hi >>> 28) & 15;
            var effectivePrivilege = vm.privilege;
            var status = vm.readCSR(0x300);
            var mprv = (status.lo >>> 17) & 1;
            var mpp = (status.lo >>> 11) & 3;
            var asid = (satp.hi >>> 12) & 0xffff;
            var vpn = [
                (va.lo >>> 12) & 511,
                (va.lo >>> 21) & 511,
                ((va.hi & 0x7f) << 2) | ((va.lo >>> 30) & 3)
            ];
            var rootPpn, tablePpn, level, pteAddress, pte, flags, ppn;
            var valid, readable, executable, globalMapping = false;
            var lowerMask, entry, shift, finalBase, offset;
            trace.satp = W.create(satp.hi, satp.lo);
            trace.mode = mode;
            trace.asid = asid;
            trace.effectivePrivilege = effectivePrivilege;
            if (mode === 0) {
                trace.outcome = "bare";
                trace.physicalAddress = W.create(va.hi, va.lo);
                return va;
            }
            if (mode !== 8) {
                trace.outcome = "unsupported-mode";
                pageFault(access, va, "unsupported SATP mode " + mode);
            }
            if (access !== "fetch" && vm.privilege === 3 && mprv) effectivePrivilege = mpp;
            trace.effectivePrivilege = effectivePrivilege;
            if (effectivePrivilege === 3) {
                trace.outcome = "machine-bypass";
                trace.physicalAddress = W.create(va.hi, va.lo);
                return va;
            }
            if (!canonical(va)) {
                trace.outcome = "non-canonical";
                pageFault(access, va, "non-canonical virtual address");
            }

            entry = findEntry(va, asid);
            if (entry) {
                stats.hits++;
                trace.tlb = "hit";
                trace.leafLevel = entry.level;
                trace.pteAddress = W.create(entry.pteAddress.hi, entry.pteAddress.lo);
                trace.pte = W.create(entry.pte.hi, entry.pte.lo);
                trace.flags = entry.flags;
                try {
                    var cachedPhysical = resolveEntry(entry, va, access, effectivePrivilege, status);
                    trace.outcome = "tlb-hit";
                    trace.physicalAddress = W.create(cachedPhysical.hi, cachedPhysical.lo);
                    return cachedPhysical;
                } catch (cachedError) {
                    trace.outcome = "tlb-fault";
                    trace.error = String(cachedError.message || cachedError);
                    throw cachedError;
                }
            }
            trace.tlb = "miss";
            trace.rootPpn = W.create(satp.hi & 0x00000fff, satp.lo);
            stats.misses++;
            rootPpn = W.create(satp.hi & 0x00000fff, satp.lo);
            tablePpn = rootPpn;
            for (level = 2; level >= 0; level--) {
                try {
                    pteAddress = W.add(W.shiftLeft(tablePpn, 12),
                        W.fromUnsigned32(vpn[level] * 8));
                    pte = physicalLoad64.call(vm, pteAddress);
                } catch (walkError) {
                    trace.failedLevel = level;
                    trace.failedPteAddress = W.create(pteAddress.hi, pteAddress.lo);
                    trace.outcome = "page-table-read-fault";
                    trace.error = String(walkError.message || walkError);
                    accessFault(access, va, "page-table read failed: " + walkError.message);
                }
                trace.steps.push({
                    level: level,
                    tablePpn: W.create(tablePpn.hi, tablePpn.lo),
                    pteAddress: W.create(pteAddress.hi, pteAddress.lo),
                    pte: W.create(pte.hi, pte.lo),
                    flags: pte.lo & 255
                });
                flags = pte.lo & 255;
                valid = (flags & 1) !== 0;
                readable = (flags & 2) !== 0;
                executable = (flags & 8) !== 0;
                if (!valid || ((flags & 4) && !readable)) {
                    trace.failedLevel = level;
                    trace.outcome = "invalid-pte";
                    pageFault(access, va,
                        "invalid PTE at level " + level + " address=0x" + W.toHex(pteAddress) +
                        " value=0x" + W.toHex(pte) + " vpn=" + vpn[level] +
                        " flags=0x" + flags.toString(16));
                }
                if (!readable && !executable) {
                    if (level === 0) pageFault(access, va, "non-leaf PTE at level zero");
                    /* U, A and D are reserved and must be zero in non-leaf PTEs. */
                    if (flags & 0xd0) {
                        pageFault(access, va, "reserved U/A/D bits are set in non-leaf PTE");
                    }
                    if ((pte.hi & 0xffc00000) !== 0) {
                        pageFault(access, va, "reserved PTE PPN bits are set");
                    }
                    if (flags & 0x20) globalMapping = true;
                    tablePpn = ptePPN(pte);
                    continue;
                }
                if ((pte.hi & 0xffc00000) !== 0) {
                    pageFault(access, va, "reserved PTE PPN bits are set");
                }
                ppn = ptePPN(pte);
                if (ppnMisaligned(ppn, level)) pageFault(access, va, "misaligned superpage");
                globalMapping = globalMapping || ((flags & 0x20) !== 0);
                shift = pageShift(level);
                entry = {
                    vaBase: virtualBase(va, shift),
                    asid: asid,
                    global: globalMapping,
                    level: level,
                    shift: shift,
                    ppn: ppn,
                    flags: flags,
                    pte: W.create(pte.hi, pte.lo),
                    pteAddress: pteAddress
                };
                trace.leafLevel = level;
                trace.leafPpn = W.create(ppn.hi, ppn.lo);
                trace.flags = flags;
                trace.pteAddress = W.create(pteAddress.hi, pteAddress.lo);
                trace.pte = W.create(pte.hi, pte.lo);
                try {
                    checkPermission(entry, access, effectivePrivilege, status, va);
                    updateAccessDirty(entry, access, va);
                    addEntry(entry);
                    var physical = resolveEntry(entry, va, access, effectivePrivilege, status);
                    trace.outcome = "translated";
                    trace.physicalAddress = W.create(physical.hi, physical.lo);
                    return physical;
                } catch (leafError) {
                    trace.outcome = "leaf-fault";
                    trace.error = String(leafError.message || leafError);
                    throw leafError;
                }
            }
            trace.outcome = "no-leaf";
            pageFault(access, va, "page-table walk found no leaf PTE");
        }

        /*
         * null VA means all virtual addresses; null ASID means all ASIDs.
         * ASID-specific fences deliberately preserve global translations.
         */
        function sfenceVMA(va, asid) {
            var kept = [], i, entry, matchVA, matchASID;
            for (i = 0; i < tlb.length; i++) {
                entry = tlb[i];
                matchVA = va === null || va === undefined ||
                    W.equal(entry.vaBase, virtualBase(va, entry.shift));
                matchASID = asid === null || asid === undefined ||
                    (!entry.global && entry.asid === (asid & 0xffff));
                if (matchVA && matchASID) stats.invalidations++;
                else kept.push(entry);
            }
            tlb = kept;
            vm.tlbGeneration = (vm.tlbGeneration || 0) + 1;
        }
        function flushTLB() {
            stats.invalidations += tlb.length;
            tlb = [];
            vm.tlbGeneration = (vm.tlbGeneration || 0) + 1;
        }

        vm.translateSv39 = translate;
        vm.sfenceVMA = sfenceVMA;
        vm.flushTLB = flushTLB;
        vm.tlbStats = stats;
        vm.getTLBEntryCount = function () { return tlb.length; };
        return vm;
    }

    root.RV64Sv39 = { install: install };
}(this));
