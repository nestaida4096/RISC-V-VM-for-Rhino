/*
 * RV64 Linux image assembly tests.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/sv39.js");
load("src/rv64-elf.js");
load("src/rv64-fdt.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");
load("src/rv64-linux-machine.js");
var W=RV64Word;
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
function be32(a,o){return (((a[o]<<24)>>>0)|(a[o+1]<<16)|(a[o+2]<<8)|a[o+3])>>>0;}
function containsAscii(a,text){
    var i,j,ok;
    for(i=0;i<=a.length-text.length;i++){
        ok=true;
        for(j=0;j<text.length;j++)if(a[i+j]!==text.charCodeAt(j)){ok=false;break;}
        if(ok)return true;
    }
    return false;
}
var base=W.create(0x00000002,0x10000000);
var machine=RV64LinuxMachine.create({ramBase:base,ramSize:0x04000000});
var initrd=[0x49,0x4e,0x49,0x54,0x52,0x44];
var prepared=machine.prepare(makeElf(base),initrd,{
    bootargs:"rdinit=/init"
});
eq(W.toHex(prepared.kernelEntry),W.toHex(W.add(base,W.fromUnsigned32(0x2000))),"kernel ELF entry");
eq(prepared.segments.length,1,"kernel PT_LOAD segment count");
eq(machine.vm.load8(prepared.initrdStart),0x49,"initrd first byte copied");
eq(machine.vm.load8(W.add(prepared.initrdStart,W.fromUnsigned32(5))),0x44,"initrd final byte copied");
eq(be32([
    machine.vm.load8(prepared.dtbAddress),
    machine.vm.load8(W.add(prepared.dtbAddress,W.fromUnsigned32(1))),
    machine.vm.load8(W.add(prepared.dtbAddress,W.fromUnsigned32(2))),
    machine.vm.load8(W.add(prepared.dtbAddress,W.fromUnsigned32(3)))
],0),0xd00dfeed,"DTB copied at returned address");
eq(prepared.firmwareHandoffRequired,true,"firmware handoff explicitly required");
var dtbBytes=[];
for(var di=0;di<prepared.dtbSize;di++)dtbBytes.push(machine.vm.load8(W.add(prepared.dtbAddress,W.fromUnsigned32(di))));
eq(containsAscii(dtbBytes,"serial@0000000010000000"),true,"DTB advertises mapped NS16550A");
eq(containsAscii(dtbBytes,"clint@0000000002000000"),true,"DTB advertises mapped CLINT");
eq(containsAscii(dtbBytes,"plic@000000000c000000"),true,"DTB advertises mapped PLIC");
eq(machine.vm.mmioDevices.length,3,"virt platform maps UART, CLINT, and PLIC");
eq(machine.platform.addresses.uart,0x10000000,"UART platform address");
eq(machine.platform.addresses.clint,0x02000000,"CLINT platform address");
eq(machine.platform.addresses.plic,0x0c000000,"PLIC platform address");
eq(prepared.privilegeAtReturn,3,"image preparation does not fake firmware privilege transition");
var sentinelAddress=W.add(base,W.fromUnsigned32(0x3000));
machine.vm.store8(sentinelAddress,0x5a);
throws(function(){
    machine.prepare(makeElf(base),[1,2,3],{
        initrdAddress:W.add(base,W.fromUnsigned32(0x2000))
    });
},"initrd/kernel overlap rejected");
eq(machine.vm.load8(sentinelAddress),0x5a,
    "overlap validation leaves guest RAM unchanged");
throws(function(){
    machine.prepare(makeElf(base),[],{
        dtbAddress:W.add(base,W.fromUnsigned32(0x2000))
    });
},"DTB/kernel overlap rejected");
throws(function(){
    RV64LinuxMachine.create({ramBase:base,ramSize:0x04000000,
        hartId:0,platform:{hartId:1}});
},"VM/platform hart identity mismatch rejected");
print("PASS: RV64 Linux image assembly, high-address ELF/initrd/DTB placement, overlap checks, and explicit firmware handoff boundary");
