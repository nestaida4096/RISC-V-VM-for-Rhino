/*
 * End-to-end synthetic firmware handoff test.
 * Exercises the same CPU trap/privilege path used by real OpenSBI; it is not
 * a substitute for testing an upstream OpenSBI binary.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/rv64-elf.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");
load("src/rv64-opensbi.js");
var W=RV64Word;
function eq(a,b,label){if(a!==b)throw new Error("FAIL "+label+": expected "+b+", got "+a);}
function put16(a,o,v){a[o]=v&255;a[o+1]=(v>>>8)&255;}
function put32(a,o,v){a[o]=v&255;a[o+1]=(v>>>8)&255;a[o+2]=(v>>>16)&255;a[o+3]=(v>>>24)&255;}
function put64(a,o,v){put32(a,o,v.lo);put32(a,o+4,v.hi);}
function firmwareELF(base){
 var a=new Array(0x118),i,code=[0x800012b7,0x02029293,0x0202d293,0x34129073,0x00001337,0x80030313,0x30031073,0x30200073];
 for(i=0;i<a.length;i++)a[i]=0;
 a[0]=0x7f;a[1]=0x45;a[2]=0x4c;a[3]=0x46;a[4]=2;a[5]=1;a[6]=1;
 put16(a,16,2);put16(a,18,243);put32(a,20,1);
 put64(a,24,W.add(base,W.fromUnsigned32(0x4000)));
 put64(a,32,W.fromUnsigned32(64));
 put16(a,52,64);put16(a,54,56);put16(a,56,1);
 put32(a,64,1);put32(a,68,5);
 put64(a,72,W.fromUnsigned32(0x100));
 put64(a,80,W.add(base,W.fromUnsigned32(0x4000)));
 put64(a,88,W.add(base,W.fromUnsigned32(0x4000)));
 put64(a,96,W.fromUnsigned32(32));put64(a,104,W.fromUnsigned32(32));
 put64(a,112,W.fromUnsigned32(0x1000));
 for(i=0;i<code.length;i++)put32(a,0x100+i*4,code[i]);
 return a;
}
var base=W.fromUnsigned32(0x80000000);
var vm=new RV64VM({ramBase:base,ramSize:0x20000,hartId:0});
var platform=RV64Platform.install(vm,{});
var machine={vm:vm,platform:platform};
var kernelEntry=W.add(base,W.fromUnsigned32(0x1000));
/* Kernel payload is already represented by its reserved PT_LOAD range here.
 * The three instructions exercise the guest-visible UART from S-mode. */
vm.store32(kernelEntry,0x100003b7);                 // lui x7,0x10000
vm.store32(W.add(kernelEntry,W.fromUnsigned32(4)),0x04100413); // addi x8,x0,65
vm.store32(W.add(kernelEntry,W.fromUnsigned32(8)),0x00838023); // sb x8,0(x7)
var dtb=W.add(base,W.fromUnsigned32(0x18000));
vm.store32(dtb,0xedfe0dd0);
var bootInfo={
 kernelEntry:kernelEntry,
 segments:[{address:kernelEntry,end:W.add(kernelEntry,W.fromUnsigned32(12))}],
 initrdStart:null,initrdEnd:null,dtbAddress:dtb,dtbSize:4
};
var boot=RV64OpenSBI.launchLinux(machine,firmwareELF(base),bootInfo);
eq(vm.privilege,3,"firmware starts in M-mode");
var result=RV64OpenSBI.run(boot,11);
eq(vm.privilege,1,"firmware MRET transfers control to S-mode");
eq(W.toHex(vm.pc),W.toHex(W.add(kernelEntry,W.fromUnsigned32(12))),
 "S-mode kernel executed three instructions");
eq(vm.output,"A","S-mode kernel writes through MMIO UART");
eq(result.steps,11,"firmware and kernel execute in one VM run loop");
print("PASS: integrated firmware/kernel memory reservations, M-mode firmware execution, MRET to S-mode, and S-mode MMIO UART output");
