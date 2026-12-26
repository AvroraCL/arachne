import {modifierOrder} from './public/uv-selection-geometry.mjs';
import {stackModifier,linkable} from './public/modifier-stack-data.mjs';

function depends(s,node){
  return s.cutter===node||s.cutters?.includes(node)||s.nodes?.includes(node)||s.targets?.some(t=>t.node===node);
}
// UV corners and vertex deltas share the same topology boundary. Only pass
// retainRows after proving the prefix stable or when Rust will check it.
const indexed=c=>c.uv||c.offsets;
export const geometryFrame=(frame,node,retainRows=false)=>frame.changes.some(c=>c.node===node&&
  !c.matrix&&!(retainRows&&indexed(c)));
function checkTail(steps,index){
  const node=steps[index].node;
  if(steps.slice(index+1).some(s=>depends(s,node)||s.node===node&&(!stackModifier(s)||s.cageMoves)))
    throw Error('后续操作依赖此修改器，请先处理后续编辑');
}
function dropOrphans(steps){
  const seen=new Map();
  for(const s of steps)if(s.link)seen.set(s.link,(seen.get(s.link)??0)+1);
  for(const s of steps)if(seen.get(s.link)===1)delete s.link;
  return steps;
}
export function syncLinks(steps,index,frames,baked){
  const source=steps[index];
  if(!source.link)return;
  if(!linkable(source)||baked)throw Error('先取消共享再修改材质或控制笼');
  for(const [i,s] of steps.entries()){
    if(s.link!==source.link)continue;
    checkTail(steps,i);
    if(s.type!==source.type||!linkable(s)||frames.some(f=>f.at>i&&geometryFrame(f,s.node)))
      throw Error('共享对象已变化，请先取消共享');
    if(i!==index)steps[i]={...structuredClone(source),node:s.node,primitive:s.primitive,display:s.display,disabled:s.disabled};
  }
}

// Stacks share the chronological edit log. Never move row-addressed operations
// or bake an unrelated object to make a local reorder appear to succeed.
// This address plan is consumed on replay. Persist only the resolved rows.
const route=Symbol('modifier address plan');
export function remapEdit(edit,mesh){
  const mapping=edit[route];
  if(!mapping)return false;
  if(mapping!==true){
    const offsets=edit.uv??edit.offsets,length=edit.uv?mesh.triFaces.length*3:mesh.renderIds.length;
    if(offsets.length){
      const rows=modifierOrder({...mapping,length,indices:offsets.map(o=>o[0])});
      for(const [i,row] of rows.entries())offsets[i][0]=row;
    }
  }
  delete edit[route];
  return true;
}

function orderStack(steps,frames,{index,action,to,node,count},nodes){
  const rows=steps.map(s=>({node:s.node,kind:s.type,
    copies:!s.disabled&&s.display?.render!==false&&!s.uniqueMaterial?
      s.type==='array'?s.count:s.type==='mirror'&&!s.clip?2:undefined:undefined,
    movable:linkable(s),barrier:!stackModifier(s)||!!s.cageMoves,
    dependency:!!depends(s,node)}));
  const uv=[],vertices=[];
  for(const [i,f] of frames.entries()){
    if(f.changes.some(c=>c.node===node&&c.offsets))vertices.push(i);
    else if(f.changes.some(c=>c.node===node&&c.uv))uv.push(i);
  }
  const plan=modifierOrder({node,index,action,to,count,rows,uv,vertices,boundaries:frames.map(f=>f.at)});
  // The Rust plan places each transform at the corresponding local bake
  // boundary. A parent matrix can affect distances measured in world space.
  const ancestors=new Set();
  if(nodes&&frames.length){
    const parents=new Map();
    nodes.forEach((n,i)=>n.children?.forEach(child=>parents.set(child,i)));
    for(let id=parents.get(node);id!=null;id=parents.get(id)){
      if(ancestors.has(id))throw Error('物体层级无效');
      ancestors.add(id);
    }
  }
  const remaining=[],bakeFrames=[];
  for(const [i,frame] of frames.entries()){
    const at=plan.bakeAt[i];
    let {changes}=frame;
    if(plan.routes[i]||action==='move'&&frame.at>Math.min(index,to)&&
        steps.slice(Math.min(index,to),Math.max(index,to)+1).some(s=>s.node===node&&s.type==='curveDeform')){
      for(const c of changes)if(c.node===node&&indexed(c))c[route]=plan.routes[i]??true;
    }
    if(plan.uvAt[i]!==plan.at[i]){
      remaining.push({at:plan.uvAt[i],changes:changes.filter(c=>c.node===node&&indexed(c))});
      changes=changes.filter(c=>c.node!==node||!indexed(c));
    }
    if(at!=null){
      const local=changes.filter(c=>c.node===node||c.matrix&&ancestors.has(c.node));
      if(local.length)bakeFrames.push({at,changes:local});
      changes=changes.filter(c=>c.node!==node);
    }
    if(changes.length)remaining.push({at:plan.at[i],changes});
  }
  return {steps:plan.order.map(i=>steps[i]),frames:remaining,bakeFrames,
    bake:plan.bake.length?plan.bake.map(i=>steps[i]):undefined};
}

export function resizeArray(steps,frames,index,count){
  orderStack(steps,frames,{action:'resize',index,count,node:steps[index].node});
}

export function moveLocal(steps,index,direction,frames){
  const node=steps[index].node;
  let to=index+direction;
  while(steps[to]&&steps[to].node!==node)to+=direction;
  if(!steps[to])throw Error('只能与相邻的同物体修改器交换顺序');
  if(frames.some(f=>f.at>Math.min(index,to)&&geometryFrame(f,node,true)))
    throw Error('修改器之后已有变换或 UV 编辑，请先撤销相关操作');
  const result=orderStack(steps,frames,{action:'move',index,to,node});
  frames.length=0;
  for(const frame of result.frames)frames.push(frame);
  return result.steps;
}

export function planStack(previous,cmd,limit){
  const {index,action,to,node}=cmd,steps=previous?.steps.slice()??[],s=steps[index];
  if(!Number.isInteger(index)||!stackModifier(s)||s.node!==node)throw Error('修改器记录已变化');
  const {frames}=previous;
  if(action==='unlink'&&s.link){
    steps[index]={...s};delete steps[index].link;return {steps:dropOrphans(steps),frames};
  }
  if(frames.some(f=>geometryFrame(f,node,action!=='link')||action==='link'&&geometryFrame(f,to)))
    throw Error('此物体存在顶点变换或 UV 编辑，请先撤销相关操作');
  if(action==='apply'){
    const prefix=steps.slice(0,index+1);
    if(previous.base.doc.nodes[node]?.mesh==null||
      prefix.some(t=>t.node===node&&(!stackModifier(t)||t.disabled||t.display?.render===false||t.uniqueMaterial)))
      throw Error('请先启用前面的修改器，并检查物体间的依赖和独立材质');
    if(prefix.some(t=>t.node===node&&t.cutter!=null)&&(prefix.some(t=>t.node!==node)||frames.length))
      throw Error('引用其他物体的修改器需要连续应用');
    const result=orderStack(steps,frames,cmd,previous.base.doc.nodes);
    dropOrphans(result.steps);
    return result;
  }
  if(!linkable(s))throw Error('请先解除物体引用、控制笼或独立材质');
  if(action==='move')return orderStack(steps,frames,cmd);
  if(steps.length>=limit)throw Error('已达本机操作上限');
  const copy=structuredClone(s);
  if(action==='duplicate'){
    const result=orderStack(steps,frames,cmd);
    delete copy.link;
    result.steps[index+1]=copy;
    return result;
  }
  if(action!=='link')throw Error('不支持的修改器操作');
  checkTail(steps,index);
  if(!Number.isSafeInteger(to)||to<0||to===node||previous.base.doc.nodes[to]?.mesh==null)
    throw Error('请选择另一个网格物体');
  if(s.link&&steps.some(t=>t.node===to&&t.link===s.link))throw Error('此物体已有该共享修改器');
  copy.link=s.link??(1+steps.reduce((m,t)=>Math.max(m,t.link??0),0));
  steps[index]={...s,link:copy.link};
  copy.node=to;copy.primitive=0;steps.push(copy);
  return {steps,frames};
}
