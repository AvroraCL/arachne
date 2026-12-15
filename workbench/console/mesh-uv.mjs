// The worker reads only the active material. Keep glTF's top-left convention
// throughout the round trip. The editor converts V for display and input.
import {validUVVertex} from './public/texture-layout.mjs';
import {rows,writer,triangles,worldMatrix} from './mesh-glb.mjs';
import {uvMeshTopology,uvAtlas,inspectUV} from './public/uv-selection-geometry.mjs';
import {Vector3} from 'three';
import {deflateSync} from 'node:zlib';

function parts(file,name){
  const {doc}=file,seen=new Set(),result=[];
  function visit(node){
    if(seen.has(node))return;
    seen.add(node);
    const object=doc.nodes[node];
    if(!object)return;
    for(const child of object.children??[])visit(child);
    const mesh=doc.meshes[object.mesh];
    mesh?.primitives.forEach((part,primitive)=>{
      if(doc.materials[part.material]?.name!==name||part.attributes.TEXCOORD_0==null)return;
      if((part.mode??4)!==4||part.extensions?.KHR_draco_mesh_compression)throw Error('UV 编辑需要未压缩的三角网格');
      result.push({node,primitive,name:object.name||mesh.name||'物体 '+node,part});
    });
  }
  for(const node of doc.scenes[doc.scene??0].nodes)visit(node);
  if(!result.length)throw Error('当前材质没有可用的 UV');
  return result;
}
function topology(file,part){
  const {POSITION,TEXCOORD_0}=part.attributes;
  const positions=rows(file,POSITION,'VEC3'),uv=rows(file,TEXCOORD_0,'VEC2');
  const indices=part.indices==null?positions.map((_,i)=>i):rows(file,part.indices,'SCALAR',true);
  const groups=file.doc.accessors[POSITION].extras?.arachneVertexGroups;
  return {...uvMeshTopology({positions,uv,indices,groups}),uv,positions,indices,groups};
}
export function readUVLayout(file,name){
  return {layout:parts(file,name).map(({node,primitive,name,part})=>{
    const {vertices,corners,islands,indices,aliases}=topology(file,part);
    return {node,primitive,name,vertices,corners,islands,indices,aliases,faces:part.extras?.arachneFaceGroups};
  })};
}

function toScene(file,node,positions){
  const world=worldMatrix(file.doc,node),v=new Vector3();
  for(const row of positions)v.fromArray(row).applyMatrix4(world).toArray(row);
  return positions;
}
export function analyzeUVLayout(file,name){
  return inspectUV(parts(file,name).map(({node,part})=>{
    const positions=toScene(file,node,rows(file,part.attributes.POSITION,'VEC3'));
    const uv=rows(file,part.attributes.TEXCOORD_0,'VEC2');
    const indices=part.indices==null?positions.map((_,i)=>i):rows(file,part.indices,'SCALAR',true);
    return {positions,indices,uv};
  }));
}

export function planUVEdit(file,{material,changes,udim,keepPaint}){
  // Paint transfer still uses a single 0–1 atlas.
  const tiled=udim===true&&keepPaint!==true;
  const targets=new Map(parts(file,material).map(item=>[item.node+':'+item.primitive,item.part]));
  if(!Array.isArray(changes)||!changes.length)throw Error('请选择要调整的 UV');
  return changes.map(({node,primitive,points})=>{
    const key=node+':'+primitive,part=targets.get(key);
    if(!Number.isSafeInteger(node)||!Number.isSafeInteger(primitive)||!part||!targets.delete(key))throw Error('UV 目标已变化');
    const {rows,vertices,corners,uv}=topology(file,part),edits=new Map();
    if(!Array.isArray(points)||!points.length||points.length>vertices.length)throw Error('UV 选区无效');
    for(const [id,u,v] of points){
      if(!Number.isSafeInteger(id)||!vertices[id]||edits.has(id))throw Error('UV 选区无效');
      if(!validUVVertex(u,v,tiled))
        throw Error(tiled?'UV 超出 UDIM 贴图范围':'请将 UV 保持在 0–1 贴图范围内');
      if(keepPaint===true&&!validUVVertex(...vertices[id],false))
        throw Error('跨瓦片移动 UV 请先关闭“移动 UV 时保持涂装”');
      edits.set(id,[Math.fround(u),Math.fround(v)]);
    }
    const offsets=[];
    corners.forEach((id,i)=>{if(edits.has(id))offsets.push([i,...vertices[id],...edits.get(id)]);});
    return {node,primitive,offsets,values:uv.flatMap((pair,i)=>edits.get(rows[i])??pair)};
  });
}

// Generate and preview exactly the same layout as the final write. No
// client-supplied triangle indices or projected coordinates are trusted.
export function planUVAtlas(file,{material,method,angle,rotate,margin,selection,normalize=false,keepSize=false,correct=false},preview=false){
  if(!['unwrap','pack'].includes(method)||[rotate,normalize,keepSize,correct].some(v=>typeof v!=='boolean')||!Number.isSafeInteger(margin)||margin<1||margin>128||
    (method==='unwrap'&&!Number.isFinite(angle)))throw Error('UV 布局参数无效');
  const targets=parts(file,material);
  if(selection!==undefined&&(!Array.isArray(selection)||selection.length!==targets.length||
    !selection.some(ids=>ids?.length)||selection.some(ids=>!Array.isArray(ids)||ids.some(i=>!Number.isSafeInteger(i)||i<0))))
    throw Error('UV 岛选区无效');
  const input=targets.map(({node,part},i)=>{
    const {positions,indices,groups,uv,islands}=topology(file,part);
    if(method==='unwrap'||normalize||correct)toScene(file,node,positions);
    return {positions,indices,groups,uv,islands,selected:selection?.[i],seams:part.extras?.arachneSeams};
  });
  const {coords,count,area,fixed,adjusted}=uvAtlas({parts:input,margin,rotate,angle:method==='unwrap'?angle:null,normalize,keepSize,correct});
  if(preview)return {coords,count,area,...fixed&&{fixed},...adjusted&&{adjusted}};
  return targets.map(({node,primitive},i)=>{
    const {indices,uv}=input[i],values=uv.flat(),extra=[],seams=new Map();
    const offsets=coords[i].map(([u,v],k)=>{
      const row=indices[k],point=[Math.fround(u),Math.fround(v)];
      if(!point.every(n=>Number.isFinite(n)&&n>=0&&n<=1))throw Error('UV 布局超出贴图范围');
      let copies=seams.get(row);
      if(!copies)seams.set(row,copies=new Map());
      const key=point.join(',');
      if(!copies.has(key)){
        const id=copies.size?uv.length+extra.push(row)-1:row;
        copies.set(key,id);values[2*id]=point[0];values[2*id+1]=point[1];
      }
      indices[k]=copies.get(key);
      return [k,...uv[row],...point];
    });
    return {node,primitive,values,offsets,indices,extra,unchanged:selection?.[i].length===0};
  });
}

// Triangle order is unchanged by projection, even across a split vertex.
// Store the original corners, not a baked copy of the texture at each edit.
export function editCorrespondence(file,material,edits){
  // Include unchanged triangles in draw order so repeated local edits can
  // share the same transfer record as a full pack or unwrap.
  const changes=new Map(edits.map(e=>[e.node+':'+e.primitive,e]));
  return uvCorrespondence(parts(file,material).map(({node,primitive,part})=>{
    const change=changes.get(node+':'+primitive);
    const points=rows(file,part.attributes.TEXCOORD_0,'VEC2');
    const indices=part.indices==null?points.map((_,i)=>i):rows(file,part.indices,'SCALAR',true);
    const offsets=indices.map((row,i)=>{
      const [u,v]=points[row];
      return change?[i,u,v,change.values[2*row],change.values[2*row+1]]:[i,u,v,u,v];
    });
    return {offsets};
  }));
}

export function uvCorrespondence(edits){
  const count=edits.reduce((n,e)=>n+e.offsets.length,0);
  const encode=field=>{
    const bytes=Buffer.alloc(count*8);
    let at=0;
    for(const edit of edits)for(const row of edit.offsets){
      bytes.writeFloatLE(row[field],at);bytes.writeFloatLE(row[field+1],at+4);at+=8;
    }
    return deflateSync(bytes).toString('base64');
  };
  return {from:encode(1),to:encode(3)};
}

// Append only split seam vertices. Keep original indices for the first
// occurrence, and copy raw attribute bytes (including normalized formats).
function splitSeams(file,out,part,extra,indices,count){
  const {doc,bin}=file;
  function duplicate(id,position){
    const a=doc.accessors[id],view=doc.bufferViews[a.bufferView];
    const width=({SCALAR:1,VEC2:2,VEC3:3,VEC4:4})[a.type]*({5120:1,5121:1,5122:2,5123:2,5125:4,5126:4})[a.componentType];
    if(!width||!view||view.buffer!==0||a.count!==count||a.sparse||view.extensions?.EXT_meshopt_compression)
      throw Error('该网格的顶点属性暂不支持切分 UV 接缝');
    const stride=view.byteStride??width,start=(view.byteOffset??0)+(a.byteOffset??0);
    if(start<0||stride<width||start+(count-1)*stride+width>bin.length)throw Error('顶点缓冲区无效');
    const data=Buffer.alloc(width*(count+extra.length));
    for(let i=0;i<count+extra.length;i++){
      const offset=start+(i<count?i:extra[i-count])*stride;
      bin.copy(data,width*i,offset,offset+width);
    }
    const next={...a,bufferView:out.append(data),byteOffset:0,count:count+extra.length};
    // With no authored groups, the editor uses coincident positions as
    // aliases. Preserve that convention across existing and new seams.
    const groups=a.extras?.arachneVertexGroups;
    if(position&&groups){
      next.extras={...a.extras,arachneVertexGroups:groups.concat(extra.map(i=>groups[i]))};
    }
    return doc.accessors.push(next)-1;
  }
  for(const [name,id] of Object.entries(part.attributes)){
    if(!['TEXCOORD_0','TANGENT'].includes(name))part.attributes[name]=duplicate(id,name==='POSITION');
  }
  for(const target of part.targets??[])for(const [name,id] of Object.entries(target))target[name]=duplicate(id,false);
  part.indices=out.attribute(indices,'SCALAR',5125);
}

export function writeUVLayout(file,edits){
  const {doc,bin}=file,out=writer(doc,bin);
  for(const {node,primitive,values,indices,extra=[],unchanged} of edits){
    if(unchanged)continue;
    const object=doc.nodes[node];
    if(doc.nodes.some(other=>other!==object&&other.mesh===object.mesh))
      object.mesh=doc.meshes.push(structuredClone(doc.meshes[object.mesh]))-1;
    const part=doc.meshes[object.mesh].primitives[primitive];
    const original=doc.accessors[part.attributes.TEXCOORD_0];
    if((original.count+extra.length)*2!==values.length)throw Error('UV 顶点数量已变化');
    if(extra.length)splitSeams(file,out,part,extra,indices,original.count);
    part.attributes.TEXCOORD_0=out.attribute(values,'VEC2',5126,original.extras);
    delete part.attributes.TANGENT;
  }
  return out.finish();
}

// Replay edits at their exact stack position. Reject an upstream modifier
// change if it would silently redirect the stored UV selection.
export function applyUVFrame(mesh,offsets){
  const corners=[];
  for(const face of mesh.faces.values()){
    for(let i=0;i<face.length;i++)face[i]={...face[i],uv:face[i].uv.clone()};
    for(const tri of triangles(face))for(const i of tri)corners.push(face[i]);
  }
  for(const [i,u,v] of offsets){
    const p=corners[i]?.uv;
    if(!p||Math.abs(p.x-u)>1e-6||Math.abs(p.y-v)>1e-6)throw Error('建模操作与后续 UV 调整冲突');
  }
  const assigned=new Set();
  for(const [i,,,u,v] of offsets){
    const p=corners[i].uv;
    if(assigned.has(p)&&(p.x!==u||p.y!==v))throw Error('无法在同一多边形内部切分 UV 接缝');
    p.set(u,v);assigned.add(p);
  }
}
