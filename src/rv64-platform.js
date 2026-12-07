/*
 * Single-hart RV64 virt platform: NS16550A UART, CLINT and PLIC.
 * Requires rv64.js, rv64-uart16550.js, rv64-clint.js and rv64-plic.js.
 */
(function(root){
"use strict";
function install(vm,options){
 options=options||{};
 if(!vm||!root.RV64UART16550||!root.RV64CLINT||!root.RV64PLIC)
  throw new Error("Load RV64 VM and all platform device modules first");
 var uartBase=options.uartBase===undefined?0x10000000:options.uartBase;
 var clintBase=options.clintBase===undefined?0x02000000:options.clintBase;
 var plicBase=options.plicBase===undefined?0x0c000000:options.plicBase;
 var uartSize=options.uartSize||0x100,clintSize=options.clintSize||0x10000,plicSize=options.plicSize||0x400000;
 var hartId=options.hartId===undefined?0:options.hartId;
 var plic=root.RV64PLIC.create({vm:vm,numSources:options.numSources||31});
 var uart=root.RV64UART16550.create({vm:vm,onTransmit:options.onTransmit,
  onInterrupt:function(asserted){plic.setSource(10,asserted);}});
 var clint=root.RV64CLINT.create({vm:vm,hartId:hartId,
  ticksPerIncrement:options.clintTicksPerIncrement||1});
 vm.timeSource=function(){return clint.getTime();};
 vm.mapMMIO(uartBase,uartSize,uart);
 vm.mapMMIO(clintBase,clintSize,clint);
 vm.mapMMIO(plicBase,plicSize,plic);
 return {uart:uart,clint:clint,plic:plic,hartId:hartId,
  addresses:{uart:uartBase,clint:clintBase,plic:plicBase},
  sizes:{uart:uartSize,clint:clintSize,plic:plicSize},
  timebaseFrequency:options.timebaseFrequency||10000000};
}
root.RV64Platform={install:install};
}(this));
