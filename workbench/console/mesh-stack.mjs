import {stackModifier,linkable} from './public/modifier-stack-data.mjs';

function depends(s,node){
  return s.cutter===node||s.cutters?.includes(node)||s.nodes?.includes(node)||s.targets?.some(t=>t.node===node);
}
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
    if(s.type!==source.type||!linkable(s)||frames.some(f=>f.at>i&&f.changes.some(c=>c.node===s.node)))
      throw Error('共享对象已变化，请先取消共享');
    if(i!==index)steps[i]={...structuredClone(source),node:s.node,primitive:s.primitive,display:s.display,disabled:s.disabled};
  }
}

// Stacks share the chronological edit log. Never move row-addressed operations
// or bake an unrelated object to make a local reorder appear to succeed.
export function planStack(previous,cmd,baked,limit){
  const {index,action,to,node}=cmd,steps=previous?.steps.slice()??[],s=steps[index];
  if(!Number.isInteger(index)||!stackModifier(s)||s.node!==node)throw Error('修改器记录已变化');
  if(action==='unlink'&&s.link){
    steps[index]={...s};delete steps[index].link;return {steps:dropOrphans(steps)};
  }
  if(baked||previous.frames.length)throw Error('存在后续变换或 UV 编辑，请先撤销相关操作');
  if(action==='apply'){
    const prefix=steps.slice(0,index+1);
    if(previous.base.doc.nodes[node]?.mesh==null||steps.some(t=>depends(t,node))||
      prefix.some(t=>t.node===node&&(!stackModifier(t)||t.disabled||t.display?.render===false||t.uniqueMaterial)))
      throw Error('请先启用前面的修改器，并检查物体间的依赖和独立材质');
    const bake=prefix.filter(t=>t.node===node);
    if(bake.some(t=>t.cutter!=null)&&prefix.some(t=>t.node!==node))throw Error('引用其他物体的修改器需要连续应用');
    return {bake,steps:dropOrphans(steps.filter((t,i)=>i>index||t.node!==node))};
  }
  if(!linkable(s))throw Error('请先解除物体引用、控制笼或独立材质');
  if(action==='move'){
    if(!Number.isInteger(to)||to<0||to>=steps.length)throw Error('无效的拖动目标');
    const start=Math.min(index,to),end=Math.max(index,to);
    checkTail(steps,start);
    if(steps.slice(start,end+1).some(t=>t.node!==node||!linkable(t)))throw Error('不能跨越其他物体或依赖操作');
    steps.splice(to,0,...steps.splice(index,1));
  }else if(action==='duplicate'||action==='link'){
    if(steps.length>=limit)throw Error('已达本机操作上限');
    checkTail(steps,index);
    const copy=structuredClone(s);
    if(action==='link'){
      if(!Number.isSafeInteger(to)||to<0||to===node||previous.base.doc.nodes[to]?.mesh==null)
        throw Error('请选择另一个网格物体');
      if(s.link&&steps.some(t=>t.node===to&&t.link===s.link))throw Error('此物体已有该共享修改器');
      copy.link=s.link??(1+steps.reduce((m,t)=>Math.max(m,t.link??0),0));
      steps[index]={...s,link:copy.link};
      copy.node=to;copy.primitive=0;steps.push(copy);
    }else{
      delete copy.link;steps.splice(index+1,0,copy);
    }
  }else throw Error('不支持的修改器操作');
  return {steps};
}
