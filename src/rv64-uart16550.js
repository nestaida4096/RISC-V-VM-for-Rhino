/*
 * NS16550A-compatible byte-wide UART, single-hart RV64 virt profile.
 * Device contract: read(offset,width), write(offset,width,value), pushInput(text).
 */
(function(root){
"use strict";
function create(options){
 options=options||{};
 var vm=options.vm||null, onTransmit=options.onTransmit||null;
 var irq=options.onInterrupt||function(){};
 var regs={ier:0,iir:1,fcr:0,lcr:3,mcr:0,scr:0,dll:1,dlm:0};
 var rx=[],tx="", maxRx=options.maxRx||65536;
 function pending(){
  if((regs.ier&4)&&false) return 0x06;
  if((regs.ier&1)&&rx.length) return 0x04;
  if((regs.ier&2)) return 0x02;
  return 0x01;
 }
 function update(){irq(pending()!==1);}
 function read(off,width){
  var v=0;
  if(width!==1) return 0;
  off=off&7;
  if(off===0){if(regs.lcr&0x80)return regs.dll;v=rx.length?rx.shift():0;update();return v;}
  if(off===1)return (regs.lcr&0x80)?regs.dlm:regs.ier;
  if(off===2)return pending();
  if(off===3)return regs.lcr;
  if(off===4)return regs.mcr;
  if(off===5)return 0x60|(rx.length?1:0);
  if(off===6)return 0xb0;
  if(off===7)return regs.scr;
  return 0;
 }
 function write(off,width,value){
  if(width!==1)return;
  off=off&7;value=value&255;
  if(off===0){
   if(regs.lcr&0x80)regs.dll=value;
   else{tx+=String.fromCharCode(value);if(onTransmit)onTransmit(String.fromCharCode(value));if(vm){vm.output+=String.fromCharCode(value);if(vm.onOutput)vm.onOutput(String.fromCharCode(value));}}
  }else if(off===1){if(regs.lcr&0x80)regs.dlm=value;else regs.ier=value&15;}
  else if(off===2){regs.fcr=value;if(value&2)rx=[];}
  else if(off===3)regs.lcr=value;
  else if(off===4)regs.mcr=value;
  else if(off===7)regs.scr=value;
  update();
 }
 function pushInput(input){
  var i,ch=String(input);
  for(i=0;i<ch.length&&rx.length<maxRx;i++)rx.push(ch.charCodeAt(i)&255);
  update();return rx.length;
 }
 return {read:read,write:write,pushInput:pushInput,getOutput:function(){return tx;},
  get pendingInput(){return rx.length;},get irqPending(){return pending()!==1;}};
}
root.RV64UART16550={create:create};
}(this));
