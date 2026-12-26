// Replay a dependent selection only if it still names exactly one geometric
// entity. Never guess by array index or nearest neighbour after a rebuild.
function lookup(mesh,field){
  const keys=new Map(),rows=new Map();
  const point=c=>c.lineage??c.p.toArray().join(',');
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

export function rebindStep(op,step,part,anchors,capture,recover=false){
  const records=[];
  for(const target of op.targets??[op]){
    for(const field of ['triangles','edge','vertices']){
      if(!target[field])continue;
      const mesh=part(target.node,target.primitive);
      const {rows,key}=lookup(mesh,field);
      const keys=capture?target[field].map(key):anchors[records.length]?.keys;
      const indices=keys?.map(k=>rows.get(k));
      const same=indices?.length===target[field].length&&
        (capture||anchors[records.length].material===mesh.material);
      const missing=indices?.filter(i=>i==null).length;
      if(!same||missing){
        const where='第 '+(step+1)+' 步（'+op.type+'）物体 '+target.node+' 材质槽 '+(target.primitive+1);
        const partial=same&&!capture&&field==='triangles'&&missing<indices.length&&
          !indices.includes(null)&&['inset','extrude'].includes(op.type);
        if(!partial||!recover){
          const reason=partial?'缺失 '+missing+' 项，可保留 '+(indices.length-missing)+' 项':
            '选区已改变或存在重叠，请重新选择';
          throw Error(where+' 的'+reason+'。原操作栈未修改');
        }
      }
      if(!capture)target[field]=indices.filter(i=>i!=null);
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
