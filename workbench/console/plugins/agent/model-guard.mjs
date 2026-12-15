import fs from 'node:fs/promises';
import {check,problem} from './protocol.mjs';

export function requiresStableNodes(doc){
  const paint=doc.paint??{};
  return [paint.objectShading,paint.objectNames,paint.renderVisibility,paint.sceneCollections]
    .some(group=>group&&Object.keys(group).length>0);
}
function identities(nodes){
  const names=new Set(),parents=new Map();
  for(const [i,node] of nodes.entries()){
    if(!node.name||names.has(node.name))return;
    names.add(node.name);
    for(const child of node.children??[]){
      if(!Number.isSafeInteger(child)||child<0||child>=nodes.length||parents.has(child))return;
      parents.set(child,i);
    }
  }
  return nodes.map((n,i)=>JSON.stringify([n.name,parents.get(i),n.mesh!==undefined,n.skin!==undefined,n.camera!==undefined]));
}
export function compatibleNodes(before,after){
  if(!Array.isArray(before)||!Array.isArray(after)||!before.length||before.length>after.length)return false;
  const old=identities(before),next=identities(after);
  return !!(old&&next&&old.every((id,index)=>next[index]===id));
}
async function nodes(file){
  const stream=await fs.open(file,'r');
  try{
    const header=Buffer.alloc(20);
    const {bytesRead}=await stream.read(header,0,20,0);
    const length=header.readUInt32LE(12);
    check(bytesRead===20&&header.toString('ascii',0,4)==='glTF'&&header.toString('ascii',16,20)==='JSON'&&
      length>0&&length<=32*1024**2,'无法检查模型节点');
    const data=Buffer.alloc(length);
    check((await stream.read(data,0,length,20)).bytesRead===length,'模型元数据不完整');
    return JSON.parse(data.toString('utf8')).nodes;
  }finally{await stream.close();}
}
export async function modelEligibility(input,result){
  if(!input||!result)return {available:false};
  const [before,after]=await Promise.all([nodes(input),nodes(result)]);
  return {available:true,stable_nodes:compatibleNodes(before,after),scope:'model_and_uv',undoable:true};
}
export function validateReplacement(doc,job){
  if(!job.result?.apply?.available)throw problem('permission_denied','请选择从当前工程生成的模型',409);
  if(requiresStableNodes(doc)&&!job.result.apply.stable_nodes)
    throw problem('node_mapping_changed','模型层级或物体编号已变化，请将结果导入新工程',409);
}
