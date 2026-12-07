/*
 * Small single-hart PLIC model with machine/supervisor contexts.
 * Implements priority, pending, enable, threshold, claim and completion.
 */
(function(root){
"use strict";
function create(options){
 options=options||{};var vm=options.vm;if(!vm)throw new Error("PLIC requires vm");
 var n=options.numSources||31, priority=[], level=[], pending=[], claimed=[];
 var enables=[{},{}], threshold=[0,0], i;
 for(i=0;i<=n;i++){priority[i]=0;level[i]=false;pending[i]=false;claimed[i]=false;}
 function best(ctx){
  var id=0,p=0,j;
  for(j=1;j<=n;j++)if(pending[j]&&!claimed[j]&&enables[ctx][j]&&priority[j]>threshold[ctx]&&priority[j]>p){id=j;p=priority[j];}
  return id;
 }
 function update(){
  vm.setInterrupt(11,best(0)!==0);
  vm.setInterrupt(9,best(1)!==0);
 }
 function read(off,width){
  var ctx,src,base;
  if(width!==4||(off&3))return 0;
  if(off<0x1000){src=off>>>2;return src===0?0:(priority[src]||0);}
  if(off===0x1000){var pendingBits=0,k;for(k=1;k<=n;k++)if(pending[k])pendingBits|=(1<<k);return pendingBits|0;}
  if(off>=0x2000&&off<0x2100){
   ctx=Math.floor((off-0x2000)/0x80);base=off-0x2000-ctx*0x80;
   if(ctx>1)return 0;
   if(base===0){var bits=0,j;for(j=1;j<=n;j++)if(enables[ctx][j])bits|=(1<<j);return bits|0;}
  }
  if(off>=0x200000&&off<0x202000){
   ctx=Math.floor((off-0x200000)/0x1000);base=off-0x200000-ctx*0x1000;
   if(ctx>1)return 0;
   if(base===0)return threshold[ctx];
   if(base===4){src=best(ctx);if(src){pending[src]=false;claimed[src]=true;update();}return src;}
  }
  return 0;
 }
 function write(off,width,value){
  var ctx,base,src,j;
  if(width!==4||(off&3))return;
  value=value>>>0;
  if(off<0x1000){src=off>>>2;if(src>0&&src<=n)priority[src]=value&7;update();return;}
  if(off>=0x2000&&off<0x2100){
   ctx=Math.floor((off-0x2000)/0x80);base=off-0x2000-ctx*0x80;
   if(ctx>1)return;
   if(base===0)for(j=1;j<=n;j++)enables[ctx][j]=!!(value&(1<<j));
   update();return;
  }
  if(off>=0x200000&&off<0x202000){
   ctx=Math.floor((off-0x200000)/0x1000);base=off-0x200000-ctx*0x1000;
   if(ctx>1)return;
   if(base===0)threshold[ctx]=value&7;
   else if(base===4){src=value;if(src>0&&src<=n){claimed[src]=false;if(level[src])pending[src]=true;}}
   update();
  }
 }
 function setSource(id,asserted){
  if(id<1||id>n)throw new Error("Invalid PLIC source "+id);
  level[id]=!!asserted;
  if(asserted&&!claimed[id])pending[id]=true;
  if(!asserted)pending[id]=false;
  update();
 }
 return {read:read,write:write,setSource:setSource,claim:function(ctx){return best(ctx||0);},
  getPending:function(id){return !!pending[id];}};
}
root.RV64PLIC={create:create};
}(this));
