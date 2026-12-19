import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DATA} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {updateProjectGlb} from './model-registration.mjs';
const execute=promisify(execFile);

// The native command accepts paths only from the registered document and
// this server-owned staging directory. Requests contain names and PBR values.
export async function editRegisteredParts(doc,request,onCommit){
  if(!doc.source?.reviewSource||doc.source.format!=='glb')throw Error('请选择已登记的 GLB 工程');
  if(request.action==='resize'&&doc.modeling?.steps?.length)throw Error('请先应用或撤销待处理的建模编辑');
  const scratch=await fs.mkdtemp(path.join(DATA,'.edit-parts-'));
  try{
    const output=path.join(scratch,'edited.glb');
    const tool=execute(paintToolsExecutable(),['edit-project-parts',doc.source.reviewSource,output],{maxBuffer:64*1024*1024});
    tool.child.stdin.on('error',()=>{}); // execFile reports the process error below.
    tool.child.stdin.end(JSON.stringify(request));
    const {stdout}=await tool.catch(e=>{throw Error(e.stderr?.trim()||e.message)});
    const receipt=JSON.parse(stdout);
    if(request.action==='list'||request.action==='design')return {...receipt,project:doc.id,revision:doc.revision};
    const saved=await updateProjectGlb(doc,doc.revision,output,scratch,(next)=>{
      for(const {source,name} of receipt.derived??[]){
        const paint=next.paint;
        if(Object.hasOwn(paint.textureSets??{},name)||Object.hasOwn(paint.sourceMaterials??{},name))throw Error('派生材质名已被使用');
        const patch=Object.fromEntries(['color','metallic','roughness'].filter(k=>request[k]!=null).map(k=>[k,request[k]]));
        const primary=source===doc.source.material;
        const stack=primary?paint:paint.textureSets?.[source];
        if(stack&&(stack.layers.length||stack.materialGraph)){
          const copy=structuredClone({base:stack.base,layers:stack.layers,...(stack.materialGraph?{materialGraph:stack.materialGraph}:{})});
          Object.assign(copy.base,patch);
          paint.textureSets={...paint.textureSets,[name]:copy};
        }
        const overrides=paint.sourceMaterials?.[source];
        if(overrides||primary){
          paint.sourceMaterials={...paint.sourceMaterials,[name]:{...(primary?Object.fromEntries(['color','metallic','roughness'].filter(k=>paint.base[k]!=null).map(k=>[k,paint.base[k]])):{}),...structuredClone(overrides),...patch}};
        }
      }
    },receipt.derived?.map(({source,name})=>({source,name,nodes:request.names})));
    // The workbench follows the exact GLB nodes resolved by Rust. Keep their
    // numeric IDs internal so the CLI receipt stays compact.
    const {nodeIds,...fields}=receipt;
    onCommit?.({revision:saved.revision,nodeIds});
    return {...fields,project:saved.id,revision:saved.revision};
  }finally{await fs.rm(scratch,{recursive:true,force:true})}
}
