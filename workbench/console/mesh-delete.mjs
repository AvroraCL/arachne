import {looseEdges} from './public/uv-selection-geometry.mjs';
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
  if(op.type==='editLooseEdges'){
    const {node,mode,selected,positions}=op;
    if(!valid(node)||!['vertex','edge','move'].includes(mode)||!Array.isArray(selected)||!selected.length||
       !selected.every(index)||mode==='move'&&(!Array.isArray(positions)||positions.length!==selected.length*3||!positions.every(Number.isFinite)))
      throw Error('请重新选择松散边或顶点');
    return {type:op.type,node,mode,selected,...mode==='move'&&{positions}};
  }
  const {node,mode,parts}=op;
  if(!valid(node)||!['vertex','edge','face'].includes(mode)||!Array.isArray(parts)||!parts.length||
    parts.some(p=>!index(p?.primitive)||!Array.isArray(p.selected)||!p.selected.length||
      p.selected.length>3000000||!p.selected.every(index)||mode==='edge'&&p.selected.length%2)||
    new Set(parts.map(p=>p.primitive)).size!==parts.length)throw Error('请重新选择要删除的网格元素');
  if(op.keepEdges&&mode!=='face')throw Error('仅面删除需要面选区');
  return {type:op.type,node,mode,...op.keepEdges===true&&{keepEdges:true},parts:parts.map(({primitive,selected})=>({primitive,selected}))};
}

// Keep the edges that lose their last incident polygon. Store local coordinates
// on the owning node so shared instances and exported triangle buffers stay intact.
function retainLooseEdges(node,mesh,removed){
  const candidates=new Map();
  function visit(face,add){
    face.forEach((a,i)=>{
      const b=face[(i+1)%face.length];
      const key=a.id<b.id?a.id+':'+b.id:b.id+':'+a.id;
      if(add)candidates.set(key,[a.p,b.p]);else candidates.delete(key);
    });
  }
  for(const id of removed)visit(mesh.faces.get(id),true);
  for(const [id,face] of mesh.faces)if(!removed.has(id))visit(face,false);
  if(!candidates.size)return;
  node.extras??={};
  const edges=node.extras.arachneLooseEdges??=[];
  if(!Array.isArray(edges)||edges.length%6)throw Error('保留边数据无效');
  for(const [a,b] of candidates.values())edges.push(a.x,a.y,a.z,b.x,b.y,b.z);
}

// Keep transform nodes and their IDs intact. Children inherit exactly the same
// world transform, and other instances keep referencing the original mesh.
export function deleteMeshParts(op,{doc,changed,hidden,part,primitiveCount,indexSelection}){
  const {node,mode}=op;
  function validate(id){
    if((doc.nodes[id]?.mesh==null&&!doc.nodes[id]?.extras?.arachneLooseEdges?.length)||hidden.has(id))throw Error('物体已变化，请重新选择');
  }
  function detach(id,keep=false){
    validate(id);
    delete doc.nodes[id].mesh;
    if(!keep&&doc.nodes[id].extras)delete doc.nodes[id].extras.arachneLooseEdges;
    for(const [key,item] of changed)if(item.node===id)changed.delete(key);
  }
  validate(node);
  op.nodeName=doc.nodes[node].name;
  if(op.type==='deleteObjects'){
    for(const id of op.nodes)detach(id);
    return {object:true,deleted:true};
  }
  if(op.type==='editLooseEdges'){
    const item=doc.nodes[node],edges=item.extras?.arachneLooseEdges;
    if(!edges?.length)throw Error('松散边已变化，请重新选择');
    const next=looseEdges({edges,mode,selected:op.selected,positions:op.positions});
    if(next.length)item.extras.arachneLooseEdges=next;
    else delete item.extras.arachneLooseEdges;
    if(!next.length&&item.mesh==null)return {object:true,deleted:true};
    return {node,primitive:-1,...mode==='move'&&{vertices:op.selected}};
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
    if(op.keepEdges)retainLooseEdges(doc.nodes[node],mesh,new Set(removed[i]));
    for(const id of removed[i])mesh.faces.delete(keys?keys[id]:id);
    if(mesh.faces.size)indexSelection(mesh);
    else empty.add(primitive);
  }
  if(empty.size===count){
    const keep=!!doc.nodes[node].extras?.arachneLooseEdges?.length;
    detach(node,keep);
    return keep?{node,primitive:-1,wireOnly:true}:{object:true,deleted:true};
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
