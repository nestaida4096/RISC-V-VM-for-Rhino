/*
 * RV64 DTB 64-bit cell tests. Run with GraalJsRunner from repository root.
 */
load("src/rv64-word.js");
load("src/rv64.js");
load("src/rv64-fdt.js");
var W=RV64Word;
function eq(a,b,label){if(a!==b)throw new Error("FAIL "+label+": expected "+b+", got "+a);}
function be32(a,o){return (((a[o]<<24)>>>0)|(a[o+1]<<16)|(a[o+2]<<8)|a[o+3])>>>0;}
function cstr(a,o){var s="";while(o<a.length&&a[o]!==0)s+=String.fromCharCode(a[o++]);return s;}
function readBE32(vm,address){
    return (((vm.load8(address)<<24)>>>0) |
        (vm.load8(W.add(address,W.fromUnsigned32(1)))<<16) |
        (vm.load8(W.add(address,W.fromUnsigned32(2)))<<8) |
        vm.load8(W.add(address,W.fromUnsigned32(3))))>>>0;
}
function parse(bytes){
    var struct=be32(bytes,8),strings=be32(bytes,12),size=be32(bytes,36);
    var pos=struct,end=struct+size,stack=[],props={};
    while(pos<end){
        var token=be32(bytes,pos);pos+=4;
        if(token===1){
            var name=cstr(bytes,pos);pos+=name.length+1;while(pos&3)pos++;
            stack.push(name);
        }else if(token===2){stack.pop();}
        else if(token===3){
            var len=be32(bytes,pos),nameoff=be32(bytes,pos+4);pos+=8;
            var name2=cstr(bytes,strings+nameoff),path="/"+stack.filter(function(x){return x!=="";}).join("/");
            props[path+"|"+name2]=bytes.slice(pos,pos+len);
            pos+=len;while(pos&3)pos++;
        }else if(token===9)break;
        else throw new Error("Unknown FDT token "+token);
    }
    return props;
}
var memoryBase=W.create(0x00000002,0x10000000);
var memorySize=W.create(0,0x20000000);
var initrdStart=W.create(0x00000002,0x18000000);
var initrdEnd=W.create(0x00000002,0x19000000);
var bytes=RV64FDT.createLinuxDTB({
    memoryBase:memoryBase,memorySize:memorySize,
    initrdStart:initrdStart,initrdEnd:initrdEnd,
    uartBase:0x10000000,clintBase:0x02000000,plicBase:0x0c000000,
    isa:"rv64imac_zicsr_zifencei"
});
eq(be32(bytes,0),0xd00dfeed,"FDT magic");
eq(be32(bytes,4),bytes.length,"FDT total size");
var p=parse(bytes);
eq(be32(p["/|#address-cells"],0),2,"root address cells");
eq(be32(p["/|#size-cells"],0),2,"root size cells");
eq(be32(p["/chosen|linux,initrd-start"],0),0x00000002,"initrd start high cell");
eq(be32(p["/chosen|linux,initrd-start"],4),0x18000000,"initrd start low cell");
eq(be32(p["/chosen|linux,initrd-end"],0),0x00000002,"initrd end high cell");
eq(be32(p["/memory@0000000210000000|reg"],0),0x00000002,"memory base high cell");
eq(be32(p["/memory@0000000210000000|reg"],4),0x10000000,"memory base low cell");
eq(be32(p["/memory@0000000210000000|reg"],8),0,"memory size high cell");
eq(be32(p["/memory@0000000210000000|reg"],12),0x20000000,"memory size low cell");
eq(p["/soc/clint@0000000002000000|reg"].length,16,"CLINT 64-bit reg tuple");
eq(p["/soc/serial@0000000010000000|reg"].length,16,"UART 64-bit reg tuple");
eq(p["/soc/clint@0000000002000000|interrupts-extended"].length,16,"CLINT interrupt tuples use 32-bit cells");
eq(be32(p["/soc/clint@0000000002000000|interrupts-extended"],0),2,"CLINT references CPU interrupt-controller phandle");
eq(be32(p["/soc/clint@0000000002000000|interrupts-extended"],4),3,"CLINT machine software interrupt cause");
eq(be32(p["/soc/clint@0000000002000000|interrupts-extended"],8),2,"CLINT second CPU interrupt-controller phandle");
eq(be32(p["/soc/clint@0000000002000000|interrupts-extended"],12),7,"CLINT machine timer interrupt cause");

var minimal=parse(RV64FDT.createLinuxDTB({
    memoryBase:memoryBase,memorySize:memorySize,includeSoc:false
}));
eq(minimal["/soc/clint@0000000002000000|reg"],undefined,
    "minimal DTB does not advertise unimplemented CLINT");
eq(minimal["/soc/serial@0000000010000000|reg"],undefined,
    "minimal DTB does not advertise unimplemented UART");
eq(minimal["/chosen|stdout-path"],undefined,
    "minimal DTB does not advertise unavailable serial console");

var vm=new RV64VM({ramBase:memoryBase,ramSize:0x20000});
var written=RV64FDT.writeLinuxDTB(vm,W.add(memoryBase,W.fromUnsigned32(0x1000)),{
    memoryBase:memoryBase,memorySize:memorySize
});
eq(written.size,written.bytes.length,"DTB write result size");
eq(readBE32(vm,W.add(memoryBase,W.fromUnsigned32(0x1000))),0xd00dfeed,"DTB copied into high RAM");
eq(readBE32(vm,W.add(memoryBase,W.fromUnsigned32(0x1004))),written.size,"copied DTB total size");
print("PASS: RV64 DTB 64-bit address/size cells, high RAM/initrd addresses, device reg tuples, and memory copy");
