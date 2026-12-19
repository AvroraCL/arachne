// Opt-in exact geometry. Never infer bores or fillets from a tessellation.
import fs from 'node:fs/promises';
import path from 'node:path';
import {scratchRoot} from './workbench-scratch.mjs';
import {editRegisteredParts} from './cli-part-edit.mjs';

const booleans=new Set(['difference','intersection','union']);
export function designOperations(design,history,current){
  const parts=new Map(design.parts.map(p=>[p.node,p]));
  const issues=new Map(design.issues.map(p=>[p.node,p]));
  const reject=(node,reason)=>{
    if(!Number.isSafeInteger(node))throw Error('操作缺少部件编号');
    if(!issues.has(node))issues.set(node,{node,name:current.nodes[node]?.name??parts.get(node)?.name??String(node),reason});
  };
  const operations=[];
  for(const frame of history.frames){
    for(const edit of frame.changes){
      if(!edit.uv)reject(edit.node,edit.matrix?'操作栈中另有变换':'操作栈中存在顶点修改');
    }
  }
  for(const op of history.steps){
    if(op.disabled||op.display?.render===false||op.type==='weightedNormals')continue;
    if(booleans.has(op.type)&&op.repair!==true){
      operations.push({type:op.type,node:op.node,cutter:op.cutter});
    }else{
      // Unknown multi-object operations must not leave a stale exact solid.
      const affected=new Set([op.node,op.output,...(op.nodes??[]),...(op.targets??[]).map(t=>t.node)].filter(Number.isSafeInteger));
      for(const node of affected.size?affected:parts.keys())reject(node,'不支持建模操作 '+op.type);
    }
  }
  for(const [node,p] of parts){
    const now=current.nodes[node];
    if(now?.mesh==null||now.extras?.arachnePart?.id!==p.id)reject(node,'部件已移除或对应关系已改变');
  }
  current.nodes.forEach((node,i)=>{
    if(node.mesh!=null&&!parts.has(i))reject(i,'没有可核验的参数源稿');
  });
  const cutters=new Set(operations.map(o=>o.cutter));
  for(const op of operations){
    if(!parts.has(op.cutter)||issues.has(op.cutter))reject(op.node,'切割体缺少有效参数');
    if(!parts.has(op.node)||issues.has(op.node))reject(op.node,'布尔目标缺少有效参数');
  }
  design.parts=design.parts.filter(p=>!issues.has(p.node));
  design.operations=operations.filter(o=>!issues.has(o.node)&&!issues.has(o.cutter));
  design.issues=[...issues.values()];
  design.tools=[...cutters];
  return design;
}

export async function readDesign(doc,signal){
  if(doc.source?.format!=='glb')throw Error('需要已登记的 GLB 工程');
  const {unpack,writer}=await import('./mesh-glb.mjs');
  const bytes=await fs.readFile(doc.source.reviewSource,{signal});
  const file=unpack(bytes);
  const inspect=source=>editRegisteredParts({...doc,source},{action:'design'});
  const {modelRecipe}=await import('./hard-surface.mjs');
  const history=modelRecipe(file);
  if(!history)return inspect(doc.source);
  if(!file.doc.asset.extras.arachneHardSurface.digest)throw Error('旧版操作栈缺少核验信息，请重新保存源稿');
  const dir=await fs.mkdtemp(path.join(scratchRoot(),'arachne-extension-'));
  try{
    const reviewSource=path.join(dir,'base.glb');
    await fs.writeFile(reviewSource,writer(history.base.doc,history.base.bin).finish(),{signal});
    const design=await inspect({...doc.source,reviewSource});
    return designOperations(design,history,file.doc);
  }finally{await fs.rm(dir,{force:true,recursive:true});}
}
