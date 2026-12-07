/*
 * OpenSBI ELF load and machine-mode reset handoff smoke tests.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/rv64-elf.js");
load("src/rv64-opensbi.js");
var W=RV64Word;
function eq(a,b,label){if(a!==b)throw new Error("FAIL "+label+": expected "+b+", got "+a);}
function throws(fn,label){var failed=false;try{fn();}catch(e){failed=true;}eq(failed,true,label);}
function put16(a,o,v){a[o]=v&255;a[o+1]=(v>>>8)&255;}
function put32(a,o,v){a[o]=v&255;a[o+1]=(v>>>8)&255;a[o+2]=(v>>>16)&255;a[o+3]=(v>>>24)&255;}
function put64(a,o,v){put32(a,o,v.lo);put32(a,o+4,v.hi);}
function makeFirmware(base){
 var a=new Array(0x108),i;for(i=0;i<a.length;i++)a[i]=0;
 a[0]=0x7f;a[1]=0x45;a[2]=0x4c;a[3]=0x46;a[4]=2;a[5]=1;a[6]=1;
 put16(a,16,2);put16(a,18,243);put32(a,20,1);
 put64(a,24,W.add(base,W.fromUnsigned32(0x4000)));
 put64(a,32,W.fromUnsigned32(64));
 put16(a,52,64);put16(a,54,56);put16(a,56,1);
 put32(a,64,1);put32(a,68,5);
 put64(a,72,W.fromUnsigned32(0x100));
 put64(a,80,W.add(base,W.fromUnsigned32(0x4000)));
 put64(a,88,W.add(base,W.fromUnsigned32(0x4000)));
 put64(a,96,W.fromUnsigned32(8));put64(a,104,W.fromUnsigned32(8));
 put64(a,112,W.fromUnsigned32(0x1000));
 put32(a,0x100,0x02a00293); // addi x5,x0,42
 put32(a,0x104,0x00100073); // ebreak
 return a;
}
var base=W.fromUnsigned32(0x80000000);
var vm=new RV64VM({ramBase:base,ramSize:0x20000,hartId:2});
var bytes=makeFirmware(base);
var validated=RV64OpenSBI.load(vm,bytes,{validateOnly:true});
eq(validated.loaded,false,"validation-only load does not mutate RAM");
eq(W.toHex(vm.pc),W.toHex(base),"validation-only does not change reset PC");
var firmware=RV64OpenSBI.load(vm,bytes);
eq(firmware.loaded,true,"firmware ELF loaded");
eq(W.toHex(firmware.physicalEntry),W.toHex(W.add(base,W.fromUnsigned32(0x4000))),
 "physical firmware entry resolved");
eq(vm.load32(firmware.physicalEntry)>>>0,0x02a00293,"firmware bytes copied to RAM");
var dtb=W.add(base,W.fromUnsigned32(0x10000));
var handoff=RV64OpenSBI.start(vm,firmware,dtb);
eq(handoff.privilege,3,"firmware starts in M-mode");
eq(W.toHex(vm.pc),W.toHex(firmware.physicalEntry),"PC starts at firmware ELF entry");
eq(W.toHex(vm.regs[10]),"0x0000000000000002","a0 receives hart ID");
eq(W.toHex(vm.regs[11]),W.toHex(dtb),"a1 receives DTB physical address");
eq(W.toHex(vm.readCSR(0x180)),"0x0000000000000000","SATP starts Bare");
vm.run(1);
eq(vm.regs[5].lo,42,"firmware instructions execute in RV64VM");
eq(vm.privilege,3,"firmware remains in M-mode before its handoff");
throws(function(){RV64OpenSBI.start(vm,firmware,W.add(dtb,W.fromUnsigned32(1)));},
 "unaligned DTB address rejected");
throws(function(){RV64OpenSBI.load(vm,bytes,{reservedRanges:[{
 start:W.add(base,W.fromUnsigned32(0x4000)),
 end:W.add(base,W.fromUnsigned32(0x5000))
}]});},"firmware overlap with reserved guest memory rejected");
var bad=makeFirmware(base);put16(bad,16,3);
throws(function(){RV64OpenSBI.load(vm,bad);},"ET_DYN firmware rejected without relocation support");
print("PASS: OpenSBI ELF64 validation/loading, reserved-range checks, M-mode reset state, a0/a1 handoff, and firmware instruction execution");
