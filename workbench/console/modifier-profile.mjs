import {serialize} from 'node:v8';
import {measureViewportSteps} from './hard-surface.mjs';
import {stackModifier} from './public/modifier-stack-data.mjs';

// A checkpoint stores the resulting geometry, not a private copy for every
// operation. Charge it once to the last contributing step for this object.
// Serialized payload is a proxy for the JS mesh, not the process heap or VRAM.
function checkpoint(session,bytes,node){
  if(session?.prefix?.bytes===bytes){
    const parts=[...session.prefix.parts.values()].filter(p=>p.node===node);
    if(parts.length)return {before:session.prefix.at,bytes:serialize(parts).byteLength};
  }
  if(session?.independent?.bytes===bytes){
    const parts=session.independent.parts.get(node);
    if(parts)return {before:Infinity,bytes:serialize(parts).byteLength};
  }
  return null;
}

export async function profileModifiers(bytes,node,session){
  if(!Number.isSafeInteger(node)||node<0)throw Error('请选择要分析的物体');
  const cached=checkpoint(session,bytes,node);
  const rows=[];
  let running,start,owner;
  const begin=performance.now();
  await measureViewportSteps(bytes,{
    start(index,op){
      if(op.node!==node)return;
      const disabled=op.disabled===true||op.display?.viewport===false;
      if(!disabled&&index<cached?.before)owner=index;
      if(!stackModifier(op))return;
      const row={index,ms:disabled?null:0,cacheBytes:0};
      rows.push(row);
      if(!disabled){running=row;start=performance.now();}
    },
    finish(){
      if(!running)return;
      running.ms=performance.now()-start;
      running=null;
    }
  });
  const row=rows.find(r=>r.index===owner);
  if(row)row.cacheBytes=cached.bytes;
  return {rows,replayMs:performance.now()-begin,cacheBytes:cached?.bytes??0};
}
