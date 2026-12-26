// Opt-in exact geometry. Never infer bores or fillets from a tessellation.
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {scratchRoot} from './workbench-scratch.mjs';
import {editRegisteredParts} from './cli-part-edit.mjs';

const booleans=new Set(['difference','intersection','union']);
// Feed absolute local matrix edits back through the native part verifier.
// The recipe base is an isolated copy. Require the final frame to agree with
// the stored scene so an unverified edit cannot change an exact solid.
function applyDesignMatrices(history,current){
  const latest=new Map(),verified=new Set();
  for(const {at,changes} of history.frames)for(const {node,matrix,uv} of changes){
    if(!matrix||uv)continue;
    if(!Number.isSafeInteger(at)||at<0||at>history.steps.length)throw Error('物体变换记录无效');
    if(!latest.has(node)||latest.get(node).at<=at)latest.set(node,{at,matrix});
  }
  for(const [node,{matrix}] of latest){
    const base=history.base.doc.nodes[node],saved=current.nodes[node]?.matrix;
    if(!base||!Array.isArray(matrix)||matrix.length!==16||saved?.length!==16||
        !matrix.every((v,i)=>Number.isFinite(v)&&v===saved[i]))continue;
    delete base.translation;delete base.rotation;delete base.scale;
    base.matrix=matrix;
    verified.add(node);
  }
  return verified;
}

export function designOperations(design,history,current,verified=new Set()){
  const parts=new Map(design.parts.map(p=>[p.node,p]));
  const issues=new Map(design.issues.map(p=>[p.node,p]));
  const reject=(node,reason)=>{
    if(!Number.isSafeInteger(node))throw Error('操作缺少部件编号');
    if(!issues.has(node))issues.set(node,{node,name:current.nodes[node]?.name??parts.get(node)?.name??String(node),reason});
  };
  const operations=[],added=new Set(),cutters=new Set(),lastUse=new Map();
  const enabled=op=>!op.disabled&&op.display?.render!==false;
  for(const [i,op] of history.steps.entries())if(enabled(op)&&booleans.has(op.type)){
    lastUse.set(op.node,i);
    for(const tool of op.cutters??[op.cutter]){
      cutters.add(tool);
      lastUse.set(tool,i);
    }
  }
  const parents=new Map(),moves=new Map();
  // The displayed scene removes hidden tools. The base still has their
  // original parent links, including ancestors omitted from the part report.
  for(const [parent,n] of (history.base?.doc.nodes??current.nodes).entries())
    for(const child of n.children??[])parents.set(child,parent);
  for(const frame of history.frames){
    for(const edit of frame.changes){
      if(edit.uv)continue;
      if(!edit.matrix){reject(edit.node,'操作栈中存在顶点修改');continue;}
      const at=verified.has(edit.node)?frame.at:Infinity;
      moves.set(edit.node,Math.max(at,moves.get(edit.node)??0));
    }
  }
  // A common ancestor may move the completed solid and all its tools
  // together. An independently moved operand changes the cut at replay.
  function movedAfter(node,step){
    if(!moves.size)return;
    for(let depth=0;node!=null;depth++,node=parents.get(node)){
      if(depth>parents.size)throw Error('物体层级无效');
      if(moves.get(node)>step)return node;
    }
  }
  for(const [i,op] of history.steps.entries()){
    if(!enabled(op)||op.type==='weightedNormals')continue;
    if(op.type==='addPrimitive'&&!op.editObject&&['cube','cylinder'].includes(op.shape)
        &&!parts.has(op.node)&&current.nodes[op.node]?.mesh!=null){
      // Use the saved primitive recipe, including the workbench Z-up conversion.
      const [x,y,z]=op.position,scale=op.scale??1,d=op.shape==='cube'?2:1.6;
      if(![x,y,z,scale].every(Number.isFinite)||scale<=0)throw Error('无效的基本体参数');
      const id=createHash('sha256').update('addPrimitive:'+op.node).digest('hex');
      const p={id,node:op.node,name:current.nodes[op.node].name,parent:null,shape:op.shape,
        size:[d*scale,2*scale,d*scale],placement:[[1,0,0,x],[0,1,0,z],[0,0,1,-y],[0,0,0,1]]};
      parts.set(op.node,p);added.add(op.node);design.parts.push(p);
    }else if(booleans.has(op.type)&&op.repair!==true){
      const tools=op.cutters??[op.cutter];
      const moved=movedAfter(op.node,i);
      if(tools.some(id=>movedAfter(id,i)!==moved)){
        reject(op.node,'布尔运算后目标与切割体发生相对变换');
        continue;
      }
      if(op.type==='intersection'&&tools.length>1){
        // A ∩ (B ∪ C) cannot be emitted as two intersections. CAD Bridge
        // updates its left operand in place, so only reuse a retired tool.
        const cutter=tools.find(id=>lastUse.get(id)===i);
        if(cutter==null){
          reject(op.node,'集合交集的切割体均被后续操作复用，无法无损合并');
          continue;
        }
        for(const id of tools)if(id!==cutter)operations.push({type:'union',node:cutter,cutter:id});
        operations.push({type:op.type,node:op.node,cutter});
      }else{
        // Difference and union distribute over the collection's union.
        for(const cutter of tools)operations.push({type:op.type,node:op.node,cutter});
      }
    }else{
      // Unknown multi-object operations must not leave a stale exact solid.
      const affected=new Set([op.node,op.output,...(op.nodes??[]),...(op.targets??[]).map(t=>t.node)].filter(Number.isSafeInteger));
      for(const node of affected.size?affected:parts.keys())reject(node,'不支持建模操作 '+op.type);
    }
  }
  for(const [node,p] of parts){
    const now=current.nodes[node];
    if(movedAfter(node,history.steps.length)!=null)reject(node,'部件或父物体的变换无法核验');
    if(now?.mesh==null||(!added.has(node)&&now.extras?.arachnePart?.id!==p.id))reject(node,'部件已移除或对应关系已改变');
  }
  current.nodes.forEach((node,i)=>{
    if(node.mesh!=null&&!parts.has(i))reject(i,'没有可核验的参数源稿');
  });
  const dependents=new Map();
  for(const op of operations){
    if(!dependents.has(op.cutter))dependents.set(op.cutter,[]);
    dependents.get(op.cutter).push(op.node);
    if(!parts.has(op.cutter))reject(op.node,'切割体缺少有效参数');
    if(!parts.has(op.node)||issues.has(op.node))reject(op.node,'布尔目标缺少有效参数');
  }
  // Map iterators visit new entries, so a rejected cutter taints all dependents.
  for(const node of issues.keys()){
    for(const target of dependents.get(node)??[])reject(target,'切割体缺少有效参数');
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
  const pending=doc.modeling?.steps?.length;
  if(!history&&!pending)return inspect(doc.source);
  if(history&&!file.doc.asset.extras.arachneHardSurface.digest)throw Error('旧版操作栈缺少核验信息，请重新保存源稿');
  const dir=await fs.mkdtemp(path.join(scratchRoot(),'arachne-extension-'));
  try{
    if(!history){
      const {writeModelGlb}=await import('./paint.mjs');
      const reviewSource=await writeModelGlb(doc,{revision:doc.revision},dir,signal??new AbortController().signal);
      return await inspect({...doc.source,reviewSource});
    }
    const verified=applyDesignMatrices(history,file.doc);
    const reviewSource=path.join(dir,'base.glb');
    await fs.writeFile(reviewSource,writer(history.base.doc,history.base.bin).finish(),{signal});
    const design=await inspect({...doc.source,reviewSource});
    const result=designOperations(design,history,file.doc,verified);
    if(pending){
      // Pending edits can move a parent or a boolean tool, affecting other solids.
      for(const {node,name} of result.parts)result.issues.push({node,name,reason:'建模操作栈后还有未合并的编辑，请先应用或撤销'});
      result.parts=[];result.operations=[];
    }
    return result;
  }finally{await fs.rm(dir,{force:true,recursive:true});}
}
