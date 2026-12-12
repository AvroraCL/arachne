import {spawnSync} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';

const index=i=>Number.isSafeInteger(i)&&i>=0;
export function deletionStep({operation:op,index:step,preview,beforeModifiers},count){
  if(step!=null||preview||beforeModifiers)throw Error('删除只能直接应用于当前网格');
  const valid=i=>index(i)&&i<count;
  if(op.type==='deleteObjects'){
    const {nodes}=op;
    if(!Array.isArray(nodes)||!nodes.length||nodes.length>count||!nodes.every(valid)||new Set(nodes).size!==nodes.length)
      throw Error('请重新选择要删除的物体');
    return {type:op.type,nodes,node:nodes[0]};
  }
  const {node,mode,parts}=op;
  if(!valid(node)||!['vertex','edge','face'].includes(mode)||!Array.isArray(parts)||!parts.length||
    parts.some(p=>!index(p?.primitive)||!Array.isArray(p.selected)||!p.selected.length||
      p.selected.length>3000000||!p.selected.every(index)||mode==='edge'&&p.selected.length%2)||
    new Set(parts.map(p=>p.primitive)).size!==parts.length)throw Error('请重新选择要删除的网格元素');
  return {type:op.type,node,mode,parts:parts.map(({primitive,selected})=>({primitive,selected}))};
}

// Keep transform nodes and their IDs intact. Children inherit exactly the same
// world transform, and other instances keep referencing the original mesh.
export function deleteMeshParts(op,{doc,changed,hidden,part,primitiveCount,indexSelection}){
  const {node,mode}=op;
  function validate(id){
    if(doc.nodes[id]?.mesh==null||hidden.has(id))throw Error('物体已变化，请重新选择');
  }
  function detach(id){
    validate(id);
    delete doc.nodes[id].mesh;
    for(const [key,item] of changed)if(item.node===id)changed.delete(key);
  }
  validate(node);
  op.nodeName=doc.nodes[node].name;
  if(op.type==='deleteObjects'){
    for(const id of op.nodes)detach(id);
    return {object:true,deleted:true};
  }
  const count=primitiveCount(node);
  const inputs=op.parts.map(({primitive,selected})=>{
    if(primitive>=count)throw Error('网格编号无效');
    const mesh=part(node,primitive);
    return {mode,selected,rows:mode==='face'?mesh.triFaces:mesh.renderIds,
      polygons:mode==='face'?[]:Array.from(mesh.faces.values(),face=>face.map(c=>c.id))};
  });
  const result=spawnSync(paintToolsExecutable(),['mesh-delete'],{input:JSON.stringify(inputs),
    encoding:'utf8',maxBuffer:64*1024*1024,windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(result.stderr.trim()||'删除网格元素失败');
  const removed=JSON.parse(result.stdout),empty=new Set();
  for(const [i,{primitive}] of op.parts.entries()){
    const mesh=part(node,primitive),keys=mode==='face'?null:Array.from(mesh.faces.keys());
    for(const id of removed[i])mesh.faces.delete(keys?keys[id]:id);
    if(mesh.faces.size)indexSelection(mesh);
    else empty.add(primitive);
  }
  if(empty.size===count){
    detach(node);
    return {object:true,deleted:true};
  }
  // Remove empty material slots, including slots added earlier in this replay.
  if(empty.size){
    const obj=doc.nodes[node],source=doc.meshes[obj.mesh],primitives=[];
    for(let i=0;i<count;i++){
      const key=node+':'+i,entry=changed.get(key);
      changed.delete(key);
      if(empty.has(i))continue;
      const next=primitives.length;
      if(entry)changed.set(node+':'+next,{...entry,i:next});
      primitives.push(structuredClone(source.primitives[i]??{}));
    }
    obj.mesh=doc.meshes.push({...source,primitives})-1;
  }
  return {node,primitive:0,triangles:[]};
}
