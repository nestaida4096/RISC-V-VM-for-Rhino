/*
 * RISC-V time CSR integration with the virtual CLINT clock.
 * Run with GraalJsRunner from the repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/rv64-uart16550.js");
load("src/rv64-clint.js");
load("src/rv64-plic.js");
load("src/rv64-platform.js");

var W=RV64Word;
function eq(a,b,label){if(a!==b)throw new Error("FAIL "+label+": expected "+b+", got "+a);}
function csr(number,rs1,funct3,rd){
 return ((number&4095)<<20)|((rs1&31)<<15)|((funct3&7)<<12)|((rd&31)<<7)|0x73;
}
function makeVm(privilege){
 var vm=new RV64VM({ramBase:0x1000,ramSize:0x4000,privilege:privilege});
 var platform=RV64Platform.install(vm,{});
 return {vm:vm,platform:platform};
}

/* The time CSR is a read-only view of the platform's CLINT mtime. */
var machine=makeVm(3), vm=machine.vm;
eq(W.toHex(vm.readCSR(0xc01)),"0x0000000000000000","time starts at CLINT mtime zero");
vm.store32(W.fromUnsigned32(0x1000),0x00100093); // addi x1,x0,1
vm.pc=W.fromUnsigned32(0x1000);
vm.step();
eq(W.toHex(vm.readCSR(0xc01)),"0x0000000000000001","time advances with virtual CLINT ticks");
eq(W.toHex(machine.platform.clint.getTime()),W.toHex(vm.readCSR(0xc01)),
 "time CSR and CLINT mtime stay synchronized");

/* S-mode access requires mcounteren.TM. */
var denied=makeVm(1), s=denied.vm;
s.writeCSR(0x305,W.fromUnsigned32(0x1800));
s.store32(W.fromUnsigned32(0x1000),csr(0xc01,0,2,5));
s.store32(W.fromUnsigned32(0x1800),csr(0x342,0,2,6));
s.pc=W.fromUnsigned32(0x1000);
s.step();
eq(s.lastTrap.cause,2,"S-mode time access traps when mcounteren.TM is clear");
eq(s.privilege,3,"denied S-mode time access traps to M-mode");

var allowed=makeVm(1), a=allowed.vm;
a.writeCSR(0x305,W.fromUnsigned32(0x1800));
a.writeCSR(0x306,W.fromUnsigned32(1<<1));
a.store32(W.fromUnsigned32(0x1000),csr(0xc01,0,2,5));
a.pc=W.fromUnsigned32(0x1000);
a.step();
eq(a.privilege,1,"S-mode time access is allowed by mcounteren.TM");
eq(a.regs[5].lo,1,"S-mode rdtime reads the CLINT clock");

/* scounteren is WARL read-only zero in this single-hart profile. */
var user=makeVm(0), u=user.vm;
u.writeCSR(0x305,W.fromUnsigned32(0x1800));
u.writeCSR(0x306,W.fromUnsigned32(1<<1));
u.writeCSR(0x106,W.fromUnsigned32(1<<1));
u.store32(W.fromUnsigned32(0x1000),csr(0xc01,0,2,5));
u.pc=W.fromUnsigned32(0x1000);
u.step();
eq(u.lastTrap.cause,2,"U-mode time access remains denied while scounteren.TM is zero");

/* TIME is read-only: an attempted CSR write raises illegal instruction. */
var readonly=makeVm(3), r=readonly.vm;
r.regs[1]=W.fromUnsigned32(99);
r.store32(W.fromUnsigned32(0x1000),csr(0xc01,1,1,0));
r.pc=W.fromUnsigned32(0x1000);
r.step();
eq(r.lastTrap.cause,2,"writing the read-only time CSR traps");

print("PASS: RV64 time CSR, CLINT clock synchronization, mcounteren/scounteren gating, and read-only behavior");
