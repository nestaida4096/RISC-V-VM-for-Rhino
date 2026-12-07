/*
 * RV64 virt platform smoke tests: generic MMIO, NS16550A, CLINT, PLIC and wiring.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");
var W=RV64Word;
function eq(a,b,label){if(a!==b)throw new Error("FAIL "+label+": expected "+b+", got "+a);}
function addr(n){return W.fromUnsigned32(n);}
function bit(value,n){return (value>>>n)&1;}

var vm=new RV64VM({ramBase:0x80000000,ramSize:0x20000});
var tx="";
var platform=RV64Platform.install(vm,{onTransmit:function(ch){tx+=ch;}});
eq(vm.mmioDevices.length,3,"three MMIO devices mapped");
eq(vm.load32(addr(0x0c000000)),0,"PLIC priority zero initialized");
vm.store32(addr(0x0c000000),7);
eq(vm.load32(addr(0x0c000000)),0,"PLIC source-zero priority remains hardwired zero");
var overlapRejected=false, overlapVm=new RV64VM({ramBase:0x80000000,ramSize:4096});
try{
 overlapVm.mapMMIO(0x1000,0x100,{read:function(){return 0;},write:function(){}});
 overlapVm.mapMMIO(0x1080,0x100,{read:function(){return 0;},write:function(){}});
}catch(overlapError){overlapRejected=true;}
eq(overlapRejected,true,"overlapping MMIO mappings are rejected");

/* 16550 receive interrupt reaches PLIC MEIP and supports claim/complete. */
vm.store32(addr(0x0c000000+40),3);       // priority[source 10]
vm.store32(addr(0x0c002000),1<<10);      // M-context source enable
vm.store32(addr(0x0c200000),0);          // M-context threshold
vm.store8(addr(0x10000001),1);           // UART RX interrupt enable
platform.uart.pushInput("A");
eq(vm.load8(addr(0x10000002))&15,4,"UART IIR reports receive-data interrupt");
eq(vm.load8(addr(0x10000005))&1,1,"UART LSR reports data ready");
eq(bit(vm.csrs[0x344].lo,11),1,"UART RX asserts machine external interrupt");
eq(vm.load32(addr(0x0c001000))&(1<<10),1<<10,"PLIC pending source bitmap");
eq(vm.load32(addr(0x0c200004)),10,"PLIC machine claim returns UART source");
eq(bit(vm.csrs[0x344].lo,11),0,"claim deasserts PLIC interrupt while source claimed");
eq(vm.load8(addr(0x10000000)),65,"UART RBR returns queued input byte");
eq(vm.load8(addr(0x10000005))&1,0,"UART LSR clears data-ready after RBR read");
vm.store32(addr(0x0c200004),10);          // complete
eq(bit(vm.csrs[0x344].lo,11),0,"UART interrupt clears after input drained");
vm.store8(addr(0x10000000),66);
eq(tx,"B","UART THR transmits byte");
eq(vm.output.charAt(vm.output.length-1),"B","UART output uses VM output callback");

/* Guest load/store instructions traverse the MMIO bus, not only host-side APIs. */
var cpuVm=new RV64VM({ramBase:0x80000000,ramSize:4096});
var cpuPlatform=RV64Platform.install(cpuVm,{});
cpuPlatform.uart.pushInput("C");
cpuVm.loadProgram([0x100000b7,0x00008103,0x00208023],addr(0x80000000));
cpuVm.run(3);
eq(cpuPlatform.uart.getOutput(),"C","guest SB instruction reaches UART THR");

/* DLAB exposes divisor latches without corrupting IER. */
vm.store8(addr(0x10000003),0x80);
vm.store8(addr(0x10000000),0x34);
vm.store8(addr(0x10000001),0x12);
eq(vm.load8(addr(0x10000000)),0x34,"UART DLL readback");
eq(vm.load8(addr(0x10000001)),0x12,"UART DLM readback");

/* CLINT mtimecmp drives MTIP after deterministic VM-step ticks. */
var timerVm=new RV64VM({ramBase:0x1000,ramSize:0x4000});
var timerPlatform=RV64Platform.install(timerVm,{});
timerVm.writeCSR(0x305,addr(0x1800));
timerVm.writeCSR(0x304,W.fromUnsigned32(1<<7));
timerVm.writeCSR(0x300,W.fromUnsigned32(1<<3));
timerVm.store32(addr(0x1000),0x00100093);
timerVm.store32(addr(0x1004),0x00100093);
timerVm.store64(addr(0x02004000),W.fromUnsigned32(2));
timerVm.step();
eq(bit(timerVm.csrs[0x344].lo,7),0,"MTIP remains clear before compare");
timerVm.step();
eq(bit(timerVm.csrs[0x344].lo,7),1,"mtime reaching mtimecmp asserts MTIP");
eq(W.toHex(timerVm.load64(addr(0x0200bff8))),"0x0000000000000002",
 "RV64 reads the 64-bit mtime register");
eq(timerVm.csrs[0x342].lo,7,"CLINT timer interrupt enters machine trap");

/* CLINT MSIP follows the software interrupt register. */
var swVm=new RV64VM({ramBase:0x1000,ramSize:0x2000});
var swPlatform=RV64Platform.install(swVm,{});
swVm.store32(addr(0x02000000),1);
eq(bit(swVm.csrs[0x344].lo,3),1,"MSIP asserted by msip register");
swVm.store32(addr(0x02000000),0);
eq(bit(swVm.csrs[0x344].lo,3),0,"MSIP cleared by msip register");

/* PLIC supervisor context routes SEIP independently. */
var sVm=new RV64VM({ramBase:0x1000,ramSize:0x2000});
var sPlatform=RV64Platform.install(sVm,{});
sPlatform.plic.setSource(5,true);
sVm.store32(addr(0x0c000000+20),2);
sVm.store32(addr(0x0c002080),1<<5);
sVm.store32(addr(0x0c201000),0);
eq(bit(sVm.csrs[0x344].lo,9),1,"PLIC supervisor context asserts SEIP");
eq(sVm.load32(addr(0x0c201004)),5,"PLIC supervisor claim returns enabled source");
sPlatform.plic.setSource(5,false);
sVm.store32(addr(0x0c201004),5);
eq(bit(sVm.csrs[0x344].lo,9),0,"PLIC supervisor external interrupt clears");

print("PASS: RV64 MMIO bus, NS16550A UART RX/TX, CLINT MSIP/MTIP, PLIC M/S claim/complete, and interrupt wiring");
