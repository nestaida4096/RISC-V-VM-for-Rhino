/*
 * RV64 ELF64 loader tests. Run with GraalJsRunner from repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/rv64-elf.js");
var W = RV64Word;
function eq(a,b,label){if(a!==b)throw new Error("FAIL "+label+": expected "+b+", got "+a);}
function throws(fn,label){var failed=false;try{fn();}catch(e){failed=true;}eq(failed,true,label);}
function put16(a,o,v){a[o]=v&255;a[o+1]=(v>>>8)&255;}
function put32(a,o,v){a[o]=v&255;a[o+1]=(v>>>8)&255;a[o+2]=(v>>>16)&255;a[o+3]=(v>>>24)&255;}
function put64(a,o,v){put32(a,o,v.lo);put32(a,o+4,v.hi);}
function makeElf(base){
    var a=new Array(0x104),i;for(i=0;i<a.length;i++)a[i]=0;
    a[0]=0x7f;a[1]=0x45;a[2]=0x4c;a[3]=0x46;a[4]=2;a[5]=1;a[6]=1;
    put16(a,16,2);put16(a,18,243);put32(a,20,1);
    put64(a,24,W.add(base,W.fromUnsigned32(0x2000)));
    put64(a,32,W.fromUnsigned32(64));
    put16(a,52,64);put16(a,54,56);put16(a,56,1);
    put32(a,64,1);put32(a,68,5);
    put64(a,72,W.fromUnsigned32(0x100));
    put64(a,80,W.add(base,W.fromUnsigned32(0x2000)));
    put64(a,88,W.add(base,W.fromUnsigned32(0x2000)));
    put64(a,96,W.fromUnsigned32(4));put64(a,104,W.fromUnsigned32(8));
    put64(a,112,W.fromUnsigned32(0x1000));
    a[0x100]=0x13;a[0x101]=0x05;a[0x102]=0x00;a[0x103]=0x00;
    return a;
}
var base=W.create(2,0x10000000);
var vm=new RV64VM({ramBase:base,ramSize:0x10000});
var image=makeElf(base), result=RV64ELF.load(vm,image);
var segmentAddress=W.add(base,W.fromUnsigned32(0x2000));
eq(W.toHex(result.entry),W.toHex(segmentAddress),"64-bit ELF entry");
eq(result.segments.length,1,"one PT_LOAD segment");
eq(vm.load32(segmentAddress)>>>0,0x00000513,"segment file bytes copied");
eq(vm.load8(W.add(segmentAddress,W.fromUnsigned32(4))),0,"BSS byte zero-filled");
eq(vm.load8(W.add(segmentAddress,W.fromUnsigned32(7))),0,"BSS end zero-filled");
eq(result.segments[0].flags,5,"segment flags retained");

var bad=makeElf(base);put16(bad,18,62);
throws(function(){RV64ELF.load(vm,bad);},"non-RISC-V ELF rejected");
bad=makeElf(base);put64(bad,96,W.fromUnsigned32(9));
throws(function(){RV64ELF.load(vm,bad);},"p_filesz greater than p_memsz rejected");
bad=makeElf(base);put64(bad,88,W.add(base,W.fromUnsigned32(0x20000)));
throws(function(){RV64ELF.load(vm,bad);},"segment outside RAM rejected");
bad=makeElf(base);put32(bad,64,0);
throws(function(){RV64ELF.load(vm,bad);},"ELF without PT_LOAD rejected");
bad=makeElf(base);put64(bad,32,W.create(1,64));
throws(function(){RV64ELF.load(vm,bad);},"program header offset outside host image rejected");
throws(function(){RV64ELF.load(vm,image,{loadBias:W.fromUnsigned32(0x1000)});},"ET_EXEC load bias rejected");
print("PASS: RV64 ELF64 validation, 64-bit PT_LOAD placement, BSS zero-fill, entry point, and malformed-image rejection");
