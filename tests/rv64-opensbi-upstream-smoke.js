/*
 * Executes an upstream OpenSBI FW_JUMP ELF in the RV64 interpreter.
 *
 * Build it first with tools/build-opensbi-fw-jump.sh.
 * The test loads a generated Base64 JavaScript image wrapper; emulator
 * runtime modules remain Rhino-compatible ES5.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/rv64-fdt.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");
load("src/rv64-elf.js");
load("src/rv64-opensbi.js");

var W = RV64Word;
function eq(a,b,label){if(a!==b)throw new Error("FAIL "+label+": expected "+b+", got "+a);}
function sameAddress(a,b){return W.equal(a,b);}
function describeTrap(vm, pc) {
    var cause = vm.csrs[0x342] || W.create(0,0);
    var epc = vm.csrs[0x341] || W.create(0,0);
    var value = vm.csrs[0x343] || W.create(0,0);
    return "pc=" + W.toHex(pc) +
        " privilege=" + vm.privilege +
        " mcause=" + W.toHex(cause) +
        " mepc=" + W.toHex(epc) +
        " mtval=" + W.toHex(value);
}
load("dist/opensbi/fw_jump-base64.js");
if (typeof RV64OpenSBIBase64 !== "string" || RV64OpenSBIBase64.length===0) {
    throw new Error("OpenSBI base64 image not found: dist/opensbi/fw_jump-base64.js; rebuild with tools/build-opensbi-fw-jump.sh");
}
function decodeBase64(input) {
    var alphabet="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    var output=[], i, a, b, c, d, n;
    if ((input.length & 3)!==0) throw new Error("Invalid base64 OpenSBI image length");
    for(i=0;i<input.length;i+=4) {
        a=alphabet.indexOf(input.charAt(i));
        b=alphabet.indexOf(input.charAt(i+1));
        c=input.charAt(i+2)==="=" ? 0 : alphabet.indexOf(input.charAt(i+2));
        d=input.charAt(i+3)==="=" ? 0 : alphabet.indexOf(input.charAt(i+3));
        if(a<0||b<0||c<0||d<0) throw new Error("Invalid base64 OpenSBI image data at offset "+i);
        n=(a<<18)|(b<<12)|(c<<6)|d;
        output.push((n>>>16)&255);
        if(input.charAt(i+2)!=="=") output.push((n>>>8)&255);
        if(input.charAt(i+3)!=="=") output.push(n&255);
    }
    return output;
}
var firmwareBytes=decodeBase64(RV64OpenSBIBase64);

var base = W.fromUnsigned32(0x80000000);
var ramSize = 128 * 1024 * 1024;
var vm = new RV64VM({ramBase:base,ramSize:ramSize,hartId:0});
var platform = RV64Platform.install(vm,{hartId:0});
var dtbAddress = W.add(base,W.fromUnsigned32(ramSize - 0x10000));
var dtb = RV64FDT.writeLinuxDTB(vm,dtbAddress,{
    memoryBase:base,
    memorySize:ramSize,
    hartId:0,
    includeSoc:true,
    isa:"rv64imac_zicsr_zifencei",
    bootargs:"console=ttyS0 earlycon=sbi"
});
var nextStage = W.add(base,W.fromUnsigned32(0x200000));
vm.store32(nextStage,0x00100073); // EBREAK sentinel; execution stops before entering it.

var validation = RV64ELF.load(vm,firmwareBytes,{validateOnly:true});
eq(validation.type,2,"upstream firmware is ELF64 ET_EXEC");
eq(validation.machine,243,"upstream firmware targets RISC-V");
if (W.compareUnsigned(validation.entry,base)<0) {
    throw new Error("OpenSBI ELF entry is below guest RAM: "+W.toHex(validation.entry));
}
var firmware = RV64OpenSBI.load(vm,firmwareBytes);
for (bi=0;bi<validation.segments.length;bi++) {
    var loadSegment=validation.segments[bi];
    if (W.compareUnsigned(loadSegment.address,nextStage)<0 &&
        W.compareUnsigned(nextStage,loadSegment.end)<0) {
        throw new Error("OpenSBI PT_LOAD overlaps configured FW_JUMP next-stage address");
    }
}
var boot = RV64OpenSBI.start(vm,firmware,dtbAddress);
eq(boot.privilege,3,"firmware starts in M-mode");
eq(W.toHex(vm.regs[10]),"0x0000000000000000","a0 carries hart 0");
eq(W.toHex(vm.regs[11]),W.toHex(dtbAddress),"a1 carries the DTB address");

var traceStart = W.fromUnsigned32(0x8000c2e0);
var traceEnd = W.fromUnsigned32(0x8000c340);
var pcWindowHistory = [];
var fetchEvents = [];
var csrEvents = [];
var trapTransitions = [];
function inTraceWindow(address) {
    return W.compareUnsigned(address, traceStart) >= 0 &&
        W.compareUnsigned(address, traceEnd) <= 0;
}
function snapshotRegisters() {
    var values = [], ri;
    for (ri = 0; ri < 32; ri++) values.push(W.toHex(vm.regs[ri]));
    return values;
}
function csrSnapshot() {
    var ids = [0x300, 0x302, 0x303, 0x304, 0x305, 0x341, 0x342, 0x343, 0x344, 0x180];
    var values = {}, ci;
    for (ci = 0; ci < ids.length; ci++) {
        values["0x" + ids[ci].toString(16)] =
            W.toHex(vm.csrs[ids[ci]] || W.create(0, 0));
    }
    return values;
}
var pendingInterruptEvents = [];
var originalPendingInterrupt = vm._pendingInterrupt;
vm._pendingInterrupt = function () {
    var watched = inTraceWindow(this.pc);
    var result = originalPendingInterrupt.call(this);
    if (watched) pendingInterruptEvents.push({
        pc: W.toHex(this.pc),
        privilege: this.privilege,
        mstatus: W.toHex(this.csrs[0x300] || W.create(0, 0)),
        mie: W.toHex(this.csrs[0x304] || W.create(0, 0)),
        mip: W.toHex(this.csrs[0x344] || W.create(0, 0)),
        mideleg: W.toHex(this.csrs[0x303] || W.create(0, 0)),
        selectedCause: result
    });
    return result;
};
var originalFetch16 = vm._loadVirtual16;
vm._loadVirtual16 = function (address) {
    var watched = inTraceWindow(address);
    var event = watched ? {
        pc: W.toHex(this.pc),
        address: W.toHex(address),
        privilege: this.privilege,
        satp: W.toHex(this.csrs[0x180] || W.create(0, 0)),
        result: null,
        error: null
    } : null;
    try {
        var result = originalFetch16.call(this, address);
        if (event) {
            event.result = "0x" + (result & 0xffff).toString(16);
            fetchEvents.push(event);
        }
        return result;
    } catch (error) {
        if (event) {
            event.error = String(error && error.message || error);
            fetchEvents.push(event);
        }
        throw error;
    }
};
var originalReadCSR = vm.readCSR;
vm.readCSR = function (number) {
    var watched = inTraceWindow(this.pc);
    var value = originalReadCSR.call(this, number);
    if (watched) csrEvents.push({
        operation: "read",
        pc: W.toHex(this.pc),
        number: "0x" + number.toString(16),
        value: W.toHex(value),
        privilege: this.privilege
    });
    return value;
};
var originalWriteCSR = vm.writeCSR;
vm.writeCSR = function (number, value) {
    var watched = inTraceWindow(this.pc);
    if (watched) csrEvents.push({
        operation: "write-attempt",
        pc: W.toHex(this.pc),
        number: "0x" + number.toString(16),
        value: W.toHex(value),
        privilege: this.privilege
    });
    var result = originalWriteCSR.call(this, number, value);
    if (watched) csrEvents.push({
        operation: "write-complete",
        pc: W.toHex(this.pc),
        number: "0x" + number.toString(16),
        value: W.toHex(this.csrs[number] || W.create(0, 0)),
        privilege: this.privilege
    });
    return result;
};
var originalEnterTrap = vm._enterTrap;
vm._enterTrap = function (cause, value, faultPC, isInterrupt) {
    var watched = inTraceWindow(faultPC) || inTraceWindow(this.pc);
    var before = watched ? {
        pc: W.toHex(this.pc),
        faultPC: W.toHex(faultPC),
        cause: cause,
        value: W.toHex(value || W.create(0, 0)),
        interruptArgument: !!isInterrupt,
        privilegeBefore: this.privilege,
        mstatus: W.toHex(this.csrs[0x300] || W.create(0, 0)),
        mie: W.toHex(this.csrs[0x304] || W.create(0, 0)),
        mip: W.toHex(this.csrs[0x344] || W.create(0, 0)),
        mideleg: W.toHex(this.csrs[0x303] || W.create(0, 0)),
        mtvec: W.toHex(this.csrs[0x305] || W.create(0, 0))
    } : null;
    var result = originalEnterTrap.call(this, cause, value, faultPC, isInterrupt);
    if (before) {
        before.privilegeAfter = this.privilege;
        before.trapPC = W.toHex(this.pc);
        before.mepc = W.toHex(this.csrs[0x341] || W.create(0, 0));
        before.mcause = W.toHex(this.csrs[0x342] || W.create(0, 0));
        before.mtval = W.toHex(this.csrs[0x343] || W.create(0, 0));
        before.lastTrap = this.lastTrap ? {
            cause: this.lastTrap.cause,
            interrupt: this.lastTrap.interrupt,
            delegated: this.lastTrap.delegated,
            from: this.lastTrap.from,
            to: this.lastTrap.to
        } : null;
        trapTransitions.push(before);
    }
    return result;
};
var maxSteps = 10000000;
var firstIllegal = null;
var firstTrap = null;
var executionFault = null;
var trapEvents = [];
var trapCauseCounts = {};
var lastTrapEvent = null;
var steps = 0;
var handedOff = false;
var beforePc, ins16, rawInstruction, beforeTrapCount, trap, trapCause;
function registerHex(index) {
    var value=vm.regs[index]||W.create(0,0);
    return W.toHex(value);
}
function formatTrapEvent(event) {
    return "step="+event.step+
        " pc="+W.toHex(event.pc)+
        " insn=0x"+(event.instruction>>>0).toString(16)+
        " cause="+event.cause+
        " mepc="+W.toHex(event.mepc)+
        " mtval="+W.toHex(event.mtval)+
        " s1="+W.toHex(event.s1)+
        " sp="+W.toHex(event.sp)+
        " s0="+W.toHex(event.s0)+
        " ra="+W.toHex(event.ra)+
        " trapPC="+W.toHex(event.trapPC);
}
for (steps=0; steps<maxSteps; steps++) {
    if (vm.privilege===1 && sameAddress(vm.pc,nextStage)) {
        handedOff=true;
        break;
    }
    beforePc=W.create(vm.pc.hi,vm.pc.lo);
    if (W.compareUnsigned(beforePc,base)<0 ||
        W.compareUnsigned(beforePc,W.add(base,W.fromUnsigned32(ramSize)))>=0) {
        executionFault="PC left guest RAM before firmware handoff: "+W.toHex(beforePc);
        break;
    }
    try {
        ins16=vm.load16(beforePc);
    } catch (fetchError) {
        executionFault="Cannot inspect instruction at "+W.toHex(beforePc)+": "+String(fetchError);
        break;
    }
    rawInstruction=(ins16&3)===3 ? vm.load32(beforePc) : ins16;
    beforeTrapCount=vm.trapCount||0;
    var tracePc = W.create(vm.pc.hi, vm.pc.lo);
    var traceInstruction = rawInstruction;
    var traceRecord = inTraceWindow(tracePc) ? {
        step: steps,
        pc: W.toHex(tracePc),
        instruction: "0x" + (traceInstruction >>> 0).toString(16),
        privilege: vm.privilege,
        registers: snapshotRegisters(),
        csrs: csrSnapshot()
    } : null;
    vm.step();
    if (traceRecord) {
        traceRecord.nextPC = W.toHex(vm.pc);
        traceRecord.privilegeAfter = vm.privilege;
        traceRecord.trapCountAfter = vm.trapCount || 0;
        pcWindowHistory.push(traceRecord);
    }
    if ((vm.trapCount||0)>beforeTrapCount && vm.lastTrap) {
        trap=vm.lastTrap;
        trapCause=trap.cause;
        var delegated=!!trap.delegated;
        var event={
            step:steps,
            pc:beforePc,
            instruction:rawInstruction,
            cause:trapCause,
            mepc:vm.csrs[delegated?0x141:0x341]||W.create(0,0),
            mtval:vm.csrs[delegated?0x143:0x343]||W.create(0,0),
            s1:W.create(vm.regs[9].hi,vm.regs[9].lo),
            sp:W.create(vm.regs[2].hi,vm.regs[2].lo),
            s0:W.create(vm.regs[8].hi,vm.regs[8].lo),
            ra:W.create(vm.regs[1].hi,vm.regs[1].lo),
            trapPC:W.create(vm.pc.hi,vm.pc.lo),
            from:trap.from,
            to:trap.to,
            trapCount:vm.trapCount
        };
        trapEvents.push(event);
        if (trapEvents.length>16) trapEvents.shift();
        trapCauseCounts[trapCause]=(trapCauseCounts[trapCause]||0)+1;
        lastTrapEvent=event;
        if (!firstTrap) firstTrap=event;
        if (!firstIllegal && trapCause===2 && W.equal(event.mepc,beforePc)) {
            firstIllegal={pc:beforePc,instruction:rawInstruction};
        }
    }
    if (vm.privilege===1 && sameAddress(vm.pc,nextStage)) {
        handedOff=true;
        steps++;
        break;
    }
}
print("=== OpenSBI targeted instruction trace 0x8000c2e0..0x8000c340 ===");
print("Instruction history entries=" + pcWindowHistory.length);
for (var hi = 0; hi < pcWindowHistory.length; hi++) {
    var history = pcWindowHistory[hi];
    print("  step=" + history.step + " pc=" + history.pc +
        " insn=" + history.instruction +
        " privilege=" + history.privilege + "->" + history.privilegeAfter +
        " nextPC=" + history.nextPC + " traps=" + history.trapCountAfter);
    print("    x0..x31=" + history.registers.join(","));
    print("    CSRs=" + JSON.stringify(history.csrs));
}
print("Target pending-interrupt checks=" + pendingInterruptEvents.length);
for (var pi = 0; pi < pendingInterruptEvents.length; pi++) {
    print("  " + JSON.stringify(pendingInterruptEvents[pi]));
}
print("Target fetch events=" + fetchEvents.length);
for (var fi = 0; fi < fetchEvents.length; fi++) print("  " + JSON.stringify(fetchEvents[fi]));
print("Target CSR events=" + csrEvents.length);
for (var ci = 0; ci < csrEvents.length; ci++) print("  " + JSON.stringify(csrEvents[ci]));
print("Target trap transitions=" + trapTransitions.length);
for (var ti = 0; ti < trapTransitions.length; ti++) print("  " + JSON.stringify(trapTransitions[ti]));
print("OpenSBI ELF bytes: "+firmwareBytes.length);
print("OpenSBI entry: "+W.toHex(validation.entry));
print("OpenSBI PT_LOAD segments: "+validation.segments.length);
for (bi=0;bi<validation.segments.length;bi++) {
    var seg=validation.segments[bi];
    print("  PT_LOAD["+bi+"] paddr="+W.toHex(seg.address)+
        " vaddr="+W.toHex(seg.virtualAddress)+
        " memsz="+seg.memorySize+" flags=0x"+seg.flags.toString(16));
}
print("DTB address: "+W.toHex(dtbAddress)+" size="+dtb.size);
print("Executed steps: "+steps);
if (handedOff) {
    print("OpenSBI UART output: "+vm.output);
    print("PASS: upstream OpenSBI FW_JUMP initialized the RV64 virt platform and handed off to S-mode");
} else {
    var details=firstTrap ?
        ("first trap "+formatTrapEvent(firstTrap)) : "no trap recorded";
    var illegal=firstIllegal ?
        ("first illegal instruction pc="+W.toHex(firstIllegal.pc)+
         " instruction=0x"+(firstIllegal.instruction>>>0).toString(16)) :
        "no illegal instruction recorded";
    var recentTraps=[], ti;
    for (ti=0;ti<trapEvents.length;ti++) recentTraps.push(formatTrapEvent(trapEvents[ti]));
    throw new Error("OpenSBI did not hand off within "+maxSteps+
        " steps; trapCount="+(vm.trapCount||0)+
        " trapCauseCounts="+JSON.stringify(trapCauseCounts)+
        "; "+details+"; "+illegal+
        "; recent traps=["+recentTraps.join(" | ")+"]"+
        "; last trap="+(lastTrapEvent?formatTrapEvent(lastTrapEvent):"none")+
        "; execution fault="+(executionFault||"none")+
        "; current "+describeTrap(vm,vm.pc)+
        "; UART tail="+vm.output.substring(Math.max(0,vm.output.length-500)));
}
