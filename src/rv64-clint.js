/*
 * RISC-V CLINT-compatible machine software/timer interrupt block.
 * mtime advances deterministically once per configured number of VM steps.
 */
(function(root){
"use strict";
var W;
function create(options){
 options=options||{};W=root.RV64Word;
 var vm=options.vm;if(!vm||!W)throw new Error("CLINT requires RV64Word and vm");
 var hartId=options.hartId||0, mtime=W.create(0,0), mtimecmp=W.create(-1,-1);
 var msip=0, divider=options.ticksPerIncrement||1, phase=0;
 function update(){
  vm.setInterrupt(3,!!msip);
  vm.setInterrupt(7,W.compareUnsigned(mtime,mtimecmp)>=0);
 }
 function read(off,width){
  if(width===8){
   if(off===0xbff8)return W.create(mtime.hi,mtime.lo);
   if(off===0x4000+hartId*8)return W.create(mtimecmp.hi,mtimecmp.lo);
  }
  if(width===4){
   if(off===hartId*4)return msip;
   if(off===0xbff8)return mtime.lo;
   if(off===0xbffc)return mtime.hi;
   if(off===0x4000+hartId*8)return mtimecmp.lo;
   if(off===0x4004+hartId*8)return mtimecmp.hi;
  }
  return 0;
 }
 function write(off,width,value){
  if(width===8){
   if(off===0x4000+hartId*8)mtimecmp=W.create(value.hi,value.lo);
   else if(off===0xbff8)mtime=W.create(value.hi,value.lo);
   update();return;
  }
  if(width!==4)return;
  if(off===hartId*4)msip=value&1;
  else if(off===0x4000+hartId*8)mtimecmp=W.create(mtimecmp.hi,value|0);
  else if(off===0x4004+hartId*8)mtimecmp=W.create(value|0,mtimecmp.lo);
  update();
 }
 function tick(n){
  phase+=n||1;
  while(phase>=divider){phase-=divider;mtime=W.add(mtime,W.create(0,1));}
  update();
 }
 return {read:read,write:write,tick:tick,getTime:function(){return W.create(mtime.hi,mtime.lo);},
  getCompare:function(){return W.create(mtimecmp.hi,mtimecmp.lo);}};
}
root.RV64CLINT={create:create};
}(this));
