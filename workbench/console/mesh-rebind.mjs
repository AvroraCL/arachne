// Replay a dependent selection only if it still names exactly one geometric
// entity. Never guess by array index or nearest neighbour after a rebuild.
function lookup(mesh,field){
  const keys=new Map(),rows=new Map();
  const point=c=>c.p.toArray().join(',');
  const face=field==='triangles';
  if(face){
    for(const [id,corners] of mesh.faces)keys.set(id,corners.map(point).sort().join('|'));
  }else{
    for(const corners of mesh.faces.values())for(const c of corners)keys.set(c.id,point(c));
  }
  const indices=face?mesh.triFaces:mesh.renderIds;
  indices.forEach((id,i)=>{
    const key=keys.get(id);
    if(key==null)return;
    if(!rows.has(key))rows.set(key,i);
    else if(indices[rows.get(key)]!==id)rows.set(key,null);
  });
  return {rows,key:i=>keys.get(indices[i])};
}

export function rebindStep(op,step,part,anchors,capture){
  const records=[];
  for(const target of op.targets??[op]){
    for(const field of ['triangles','edge','vertices']){
      if(!target[field])continue;
      const mesh=part(target.node,target.primitive);
      const {rows,key}=lookup(mesh,field);
      const keys=capture?target[field].map(key):anchors[records.length]?.keys;
      const indices=keys?.map(k=>rows.get(k));
      if(!indices||indices.length!==target[field].length||indices.some(i=>i==null)||
        (!capture&&anchors[records.length].material!==mesh.material))
        throw Error('第 '+(step+1)+' 步（'+op.type+'）的选区已改变或存在重叠，请重新选择。原操作栈未修改');
      if(!capture)target[field]=indices;
      records.push({keys,material:mesh.material});
    }
  }
  if(!capture&&op.targets){
    const first=op.targets[0];
    if(first.edge)op.edge=first.edge;
    if(first.triangles)op.triangles=first.triangles;
  }
  return records;
}
