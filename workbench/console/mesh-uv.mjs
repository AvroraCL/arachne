// The worker reads only the active material. Keep glTF's top-left convention
// throughout the round trip. The editor converts V for display and input.
import {packedUVLayout} from './uv-layout-wire.mjs';
import {insideTile,manualMapTile} from './public/uv-tile-paint.mjs';
import {validUVVertex} from './public/texture-layout.mjs';
import {accessorRange,rows,writer,triangles,worldMatrix} from './mesh-glb.mjs';
import {uvMeshTopology,packedUVAtlas,inspectUV} from './public/uv-selection-geometry.mjs';
import {Vector3} from 'three';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {paintToolsExecutable} from './paint-tools.mjs';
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
function coordinate(set){
  if(!Number.isSafeInteger(set)||set<0||set>7)throw Error('UV 通道无效');
  return 'TEXCOORD_'+set;
}
export function uvSets(file,name){
  const slots=parts(file,name);
  return Array.from({length:8},(_,i)=>i).filter(i=>slots.every(s=>s.part.attributes[coordinate(i)]!=null));
}
function topology(file,part,set=0,pinTopology=false){
  const {POSITION,[coordinate(set)]:TEXCOORD_0}=part.attributes;
  const positions=rows(file,POSITION,'VEC3'),uv=rows(file,TEXCOORD_0,'VEC2');
  const indices=part.indices==null?positions.map((_,i)=>i):rows(file,part.indices,'SCALAR',true);
  const groups=file.doc.accessors[POSITION].extras?.arachneVertexGroups;
  return {...uvMeshTopology({positions,uv,indices,groups,pinTopology}),uv,positions,indices,groups};
}
export function readUVLayout(file,name,set=0,encoding){
  const sets=uvSets(file,name);
  if(!sets.includes(set))set=0;
  const slots=parts(file,name);
  if(encoding){
    const columns=packedUVLayout(file,slots,coordinate(set),encoding);
    if(columns)return {sets,set,...columns};
  }
  const key=createHash('sha256');
  const layout=slots.map(({node,primitive,name,part})=>{
    const faces=part.extras?.arachneFaceGroups;
    const {vertices,corners,islands,indices,aliases,pinTopology}=topology(file,part,set,true);
    if(!pinTopology)throw Error('请更新 UV 编辑内核后重新加载');
    key.update(JSON.stringify([node,primitive,pinTopology,faces]));
    return {node,primitive,name,vertices,corners,islands,indices,aliases,faces};
  });
  return {sets,set,layout,pinTopology:key.digest('hex')};
}

function toScene(file,node,positions){
  const world=worldMatrix(file.doc,node),v=new Vector3();
  for(const row of positions)v.fromArray(row).applyMatrix4(world).toArray(row);
  return positions;
}
export function analyzeUVLayout(file,name,set=0,size,tiles){
  return inspectUV(parts(file,name).map(({node,part})=>{
    const positions=toScene(file,node,rows(file,part.attributes.POSITION,'VEC3'));
    const uv=rows(file,part.attributes[coordinate(set)],'VEC2');
    const indices=part.indices==null?positions.map((_,i)=>i):rows(file,part.indices,'SCALAR',true);
    return {positions,indices,uv};
  }),size,tiles);
}

export function planUVEdit(file,operation){
  const {material,changes,udim,keepPaint,set=0}=operation;
  const tile=manualMapTile(operation),transfer=set===0&&keepPaint===true;
  const tiled=!!tile||udim===true&&!transfer;
  const targets=new Map(parts(file,material).map(item=>[item.node+':'+item.primitive,item.part]));
  if(!Array.isArray(changes)||!changes.length)throw Error('请选择要调整的 UV');
  return changes.map(({node,primitive,points,islands:scope})=>{
    const key=node+':'+primitive,part=targets.get(key);
    if(!Number.isSafeInteger(node)||!Number.isSafeInteger(primitive)||!part||!targets.delete(key))throw Error('UV 目标已变化');
    const {rows,vertices,corners,uv,indices,islands}=topology(file,part,set),edits=new Map();
    if(!Array.isArray(points)||!points.length||points.length>vertices.length)throw Error('UV 选区无效');
    for(const [id,u,v] of points){
      if(!Number.isSafeInteger(id)||!vertices[id]||edits.has(id))throw Error('UV 选区无效');
      if(!validUVVertex(u,v,tiled))
        throw Error(tiled?'UV 超出 UDIM 贴图范围':'请将 UV 保持在 0–1 贴图范围内');
      if(tile&&(!insideTile(tile,...vertices[id])||!insideTile(operation.destinationTile??tile,u,v)))
        throw Error(operation.destinationTile?'请选择同一瓦片内的完整 UV 岛并移入同一目标瓦片':'保持独立贴图时，原始和移动后的 UV 必须位于瓦片 '+tile+' 内');
      if(transfer&&!validUVVertex(...vertices[id],false))
        throw Error('跨瓦片移动 UV 请先关闭“移动 UV 时保持涂装”');
      edits.set(id,[Math.fround(u),Math.fround(v)]);
    }
    const offsets=[];
    if(scope!==undefined){
      if(!Array.isArray(scope)||!scope.length||scope.length>islands.length)throw Error('UV 岛选区无效');
      const selected=new Set(scope),available=new Set(islands);
      if(selected.size!==scope.length||scope.some(id=>!available.has(id)))throw Error('UV 岛选区无效');
      // A seam may use distinct glTF rows, or a single row for both islands.
      // Only the latter needs another copy of its vertex attributes.
      const fixed=new Set(),copies=new Map(),extra=[],values=uv.flat(),applied=new Set();
      corners.forEach((id,i)=>{
        if(edits.has(id)&&!selected.has(islands[Math.floor(i/3)]))fixed.add(indices[i]);
      });
      corners.forEach((id,i)=>{
        if(!edits.has(id)||!selected.has(islands[Math.floor(i/3)]))return;
        let row=indices[i];
        if(fixed.has(row)){
          if(!copies.has(row))copies.set(row,uv.length+extra.push(row)-1);
          row=indices[i]=copies.get(row);
        }
        const [u,v]=edits.get(id);
        values[row*2]=u;values[row*2+1]=v;
        offsets.push([i,...vertices[id],u,v]);applied.add(id);
      });
      if(applied.size!==edits.size)throw Error('UV 岛选区已变化');
      return {node,primitive,offsets,values,indices,extra};
    }
    corners.forEach((id,i)=>{if(edits.has(id))offsets.push([i,...vertices[id],...edits.get(id)]);});
    return {node,primitive,offsets,values:uv.flatMap((pair,i)=>edits.get(rows[i])??pair)};
  });
}

// Generate and preview exactly the same layout as the final write. No
// client-supplied triangle indices or projected coordinates are trusted.
export function planUVAtlas(file,{material,set=0,method,angle,rotate,margin,size,selection,normalize=false,keepSize=false,correct=false,repair=false,share=false,recover=false,compact=false,tile,flatten=false,keepPaint,transferTile=false},preview=false){
  if(typeof transferTile!=='boolean'||transferTile&&(set!==0||!tile||flatten))
    throw Error('独立贴图转移仅支持 UV 1 在原瓦片内整理');
  if(tile!==undefined&&(!Number.isSafeInteger(tile)||tile<1001||tile>1999||!size)||
      typeof flatten!=='boolean'||flatten&&tile!==1001)throw Error('请指定有效的 UDIM 瓦片和贴图尺寸');
  if(set===0&&(tile>1001||flatten)&&keepPaint!==false)
    throw Error('其他瓦片不支持涂装转移，请明确确认只修改 UV（keepPaint: false）');
  const x=tile?(tile-1001)%10:0,y=tile?-Math.floor((tile-1001)/10):0;
  if(size!==undefined&&(!Array.isArray(size)||size.length!==2||size.some(n=>!Number.isInteger(n)||n<1||n>65536)))
    throw Error('贴图尺寸无效');
  if(!['unwrap','pack'].includes(method)||[rotate,normalize,keepSize,correct,repair,share,recover,compact].some(v=>typeof v!=='boolean')||!Number.isSafeInteger(margin)||margin<1||margin>128||
    (method==='unwrap'&&!Number.isFinite(angle)))throw Error('UV 布局参数无效');
  const targets=parts(file,material);
  if(selection!==undefined&&(!Array.isArray(selection)||selection.length!==targets.length||
    !selection.some(ids=>ids?.length)||selection.some(ids=>!Array.isArray(ids)||ids.some(i=>!Number.isSafeInteger(i)||i<0))))
    throw Error('UV 岛选区无效');
  const flat=(id,type)=>accessorRange(file.doc,id,type,file.bin.length).flatValues(file.bin);
  const localReport=preview&&compact&&!!selection&&selection.reduce((n,ids)=>n+ids.length,0)<=256;
  const input=targets.map(({node,part},i)=>{
    const {POSITION,[coordinate(set)]:uvId}=part.attributes;
    const positions=flat(POSITION,'VEC3'),uv=flat(uvId,'VEC2');
    const indices=part.indices==null?Array.from({length:positions.length/3},(_,j)=>j):rows(file,part.indices,'SCALAR',true);
    const groups=file.doc.accessors[POSITION].extras?.arachneVertexGroups;
    const matrix=method==='unwrap'||normalize||correct||share||localReport?worldMatrix(file.doc,node).elements:undefined;
    return {part,positions,indices,groups,uv,matrix,selected:selection?.[i],seams:part.extras?.arachneSeams};
  });
  // An unspecified destination previously collapsed UV 1 into 1001 and
  // sampled clamped paint from the wrong tile. Validate moving corners only.
  const scope=flatten?undefined:tile??(set===0?1001:undefined);
  let result;
  try{
    result=packedUVAtlas({parts:input,margin,size,tile:scope,rotate,angle:method==='unwrap'?angle:null,
      normalize,keepSize,correct,repair,share,recover,compact,report:preview&&(method==='unwrap'||share||repair||localReport)});
  }catch(error){
    if(set===0&&error.message.includes('指定的 UDIM 瓦片'))
      throw Error('移动岛超出指定的 UDIM 瓦片 '+scope+'。请按瓦片传 selection、tile 和 size。'+
        '非主瓦片还需 keepPaint:false；集中到主瓦片需 tile:1001、size、flatten:true、keepPaint:false。均不转移涂装。');
    throw error;
  }
  const {coords,count,area,fixed,adjusted,report}=result;
  if(preview)return {coords:coords.map(a=>Array.from({length:a.length/2},(_,i)=>[a[i*2],a[i*2+1]])),
    count,area,...fixed&&{fixed},...adjusted&&{adjusted},...report&&{report}};
  return targets.map(({node,primitive},i)=>{
    const {indices,uv}=input[i],values=Array.from(uv),extra=[],seen=new Uint8Array(uv.length/2);
    const splits=new Map(),offsets=new Array(indices.length),points=coords[i];
    for(let k=0;k<indices.length;k++){
      const row=indices[k],u=Math.fround(points[2*k]),v=Math.fround(points[2*k+1]);
      // Only moving charts belong to the requested tile. Stationary
      // corners on other tiles must keep their original values exactly.
      if(!(u>=x&&u<=x+1&&v>=y&&v<=y+1)&&
         !(selection&&points[2*k]===uv[2*row]&&points[2*k+1]===uv[2*row+1]))
        throw Error('UV 布局超出贴图范围');
      if(!seen[row]){
        seen[row]=1;values[2*row]=u;values[2*row+1]=v;
      }else if(values[2*row]!==u||values[2*row+1]!==v){
        // Only split vertices require a coordinate lookup.
        const key=row+','+u+','+v;
        if(!splits.has(key)){
          splits.set(key,uv.length/2+extra.push(row)-1);
          values.push(u,v);
        }
        indices[k]=splits.get(key);
      }
      offsets[k]=[k,uv[2*row],uv[2*row+1],u,v];
    }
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
      const target=change?.indices?.[i]??row;
      return change?[i,u,v,change.values[2*target],change.values[2*target+1]]:[i,u,v,u,v];
    });
    return {node,primitive,offsets};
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
  // Transient identity for tile origins. Material-wide triangle offsets
  // change when a part is assigned an independent copy of its material.
  const uvParts=edits.every(e=>e.node!=null&&e.primitive!=null)
    ?edits.map(e=>[e.node,e.primitive,e.offsets.length]):undefined;
  return {from:encode(1),to:encode(3),...uvParts&&{uvParts}};
}

// Append only split seam vertices. Keep original indices for the first
// occurrence, and copy raw attribute bytes (including normalized formats).
function splitSeams(file,out,part,extra,indices,count,key){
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
    if(name!==key)part.attributes[name]=duplicate(id,name==='POSITION');
  }
  for(const target of part.targets??[])for(const [name,id] of Object.entries(target))target[name]=duplicate(id,false);
  part.indices=out.attribute(indices,'SCALAR',5125);
}

function tangentChannel(material){
  const normal=material?.normalTexture;
  return normal?.extensions?.KHR_texture_transform?.texCoord??normal?.texCoord??0;
}

function checkTangentTargets(hasTarget){
  if(hasTarget)throw Error('旧切线带有形态键，无法直接重建法线贴图切线，已保留原网格');
}

export function writeUVLayout(file,edits,set=0){
  const key=coordinate(set);
  const {doc,bin}=file,out=writer(doc,bin);
  for(const {node,primitive,values,indices,extra=[],unchanged} of edits){
    if(unchanged)continue;
    const object=doc.nodes[node];
    if(doc.nodes.some(other=>other!==object&&other.mesh===object.mesh))
      object.mesh=doc.meshes.push(structuredClone(doc.meshes[object.mesh]))-1;
    const part=doc.meshes[object.mesh].primitives[primitive];
    const original=doc.accessors[part.attributes[key]??part.attributes.TEXCOORD_0];
    if((original.count+extra.length)*2!==values.length)throw Error('UV 顶点数量已变化');
    // Only changing the normal map's source UV invalidates the tangent
    // frame. Split a retained tangent stream along with the other attributes.
    if(part.attributes[key]!=null&&set===tangentChannel(doc.materials?.[part.material])){
      checkTangentTargets(part.targets?.some(t=>t.TANGENT!=null));
      delete part.attributes.TANGENT;
    }
    if(extra.length)splitSeams(file,out,part,extra,indices,original.count,key);
    part.attributes[key]=out.attribute(values,'VEC2',5126,original.extras);
  }
  return out.finish();
}

// Replay edits at their exact stack position. Reject an upstream modifier
// change if it would silently redirect the stored UV selection.
export function applyUVFrame(mesh,offsets,set=0,from,material){
  const key=coordinate(set),copy=from!==undefined;
  const source=copy&&coordinate(from),names=mesh.channelNames??[];
  if(copy&&(!set||names.includes(key)||set>1&&!names.includes(coordinate(set-1)))||
     !copy&&set&&!names.includes(key))throw Error('建模操作与后续 UV 通道冲突');
  const invalidate=!copy&&names.includes('TANGENT')&&set===tangentChannel(material);
  if(invalidate){
    checkTangentTargets(names.some(name=>name.startsWith('$morph_')&&name.endsWith('_TANGENT')));
    mesh.channelNames=names.filter(name=>name!=='TANGENT');
    mesh.staleTangent=true;
  }
  // A copy records the channel numbers only. Upstream changes can add
  // vertices and the new corners inherit their own source coordinates.
  const corners=[];
  for(const face of mesh.faces.values()){
    for(let i=0;i<face.length;i++){
      const c=face[i];
      if(!set)face[i]={...c,uv:c.uv.clone()};
      else{
        const pair=copy&&!from?c.uv.toArray():c.extra?.[source||key]?.slice();
        if(!pair)throw Error('建模操作与后续 UV 通道冲突');
        face[i]={...c,extra:{...c.extra,[key]:pair}};
      }
      if(invalidate){
        if(!set)face[i].extra={...c.extra};
        delete face[i].extra.TANGENT;
      }
    }
    if(!copy)for(const tri of triangles(face))for(const i of tri)corners.push(set?face[i].extra[key]:face[i].uv);
  }
  if(copy){
    mesh.channelNames=[...names,key];
    return;
  }
  for(const [i,u,v] of offsets){
    const p=corners[i];
    if(!p||Math.abs((set?p[0]:p.x)-u)>1e-6||Math.abs((set?p[1]:p.y)-v)>1e-6)throw Error('建模操作与后续 UV 调整冲突');
  }
  const assigned=new Set();
  for(const [i,,,u,v] of offsets){
    const p=corners[i];
    if(assigned.has(p)&&((set?p[0]:p.x)!==u||(set?p[1]:p.y)!==v))throw Error('无法在同一多边形内部切分 UV 接缝');
    if(set){p[0]=u;p[1]=v;}else p.set(u,v);
    assigned.add(p);
  }
}

export function copyUVSet(file,{material,set,from=0},history=false){
  const inputs=parts(file,material);
  if(!set||inputs.some(({part})=>part.attributes[coordinate(set)]!=null||
      part.attributes[coordinate(from)]==null||part.attributes[coordinate(set-1)]==null))
    throw Error('UV 通道已存在或各部件通道不一致');
  return inputs.map(({node,primitive,part})=>({node,primitive,
    values:history?undefined:rows(file,part.attributes[coordinate(from)],'VEC2').flat()}));
}
function relaxReport(){
  const totals=()=>({sum:0,peak:0,severe:0,invalid:0});
  const report={before:totals(),after:totals(),faces:0,moved:0,changes:[]};
  return {
    add(node,primitive,result){
      if(result.points.length)report.changes.push({node,primitive,points:result.points});
      report.faces+=result.faces;
      report.moved+=result.points.length;
      for(const key of ['before','after']){
        const total=report[key],local=result[key];
        total.sum+=local.sum;
        total.peak=Math.max(total.peak,local.peak);
        total.severe+=local.severe;
        total.invalid+=local.invalid;
      }
    },
    finish(){
      for(const key of ['before','after']){
        const {sum,invalid,...rest}=report[key],count=report.faces-invalid;
        report[key]={...rest,invalid,mean:count?sum/count:null};
      }
      return report;
    }
  };
}
export function relaxUV(file,operation,evaluated=file,preview,adaptive=false){
  const {material,set=0,selected,pins,keepPaint}=operation,tile=manualMapTile(operation);
  if(preview!==undefined&&(!Array.isArray(preview)||preview.length!==2||
      preview.some(n=>!Number.isInteger(n)||n<1||n>65536)))throw Error('贴图尺寸无效');
  const report=preview&&relaxReport(),adjusted=preview&&adaptive&&relaxReport();
  const changes=[];
  let base=0;
  const wanted=new Set(selected),locked=new Set(pins);
  for(const {node,primitive,part} of parts(file,material)){
    const {vertices,corners,positions,rows:ids}=topology(file,part,set);
    const xyz=[],movable=[],fixed=[];
    // Selection IDs come from the UV editor's original topology. The edge
    // lengths include pending object and vertex edits from the viewport.
    const matrix=worldMatrix(evaluated.doc,node).elements;
    const live=evaluated.doc.meshes[evaluated.doc.nodes[node].mesh].primitives[primitive];
    const points3=live===part?positions:rows(evaluated,live.attributes.POSITION,'VEC3');
    if(points3.length!==ids.length)throw Error('UV 选区已改变');
    ids.forEach((id,i)=>{if(id!=null)xyz[id]=points3[i];});
    vertices.forEach((point,i)=>{
      if(tile&&!insideTile(tile,...point)){
        if(wanted.has(base+i))throw Error('请只松弛瓦片 '+tile+' 内的 UV');
        fixed.push(i);
        return;
      }
      if(locked.has(base+i))fixed.push(i);
      if(!wanted.size||wanted.has(base+i))movable.push(i);
    });
    base+=vertices.length;
    if(!movable.length)continue;
    const job=spawnSync(paintToolsExecutable(),['uv-relax'],{encoding:'utf8',windowsHide:true,maxBuffer:128*1024*1024,
      input:JSON.stringify({points:vertices,corners,positions:xyz,matrix,movable,pins:fixed,preview,adaptive})});
    if(job.error)throw job.error;
    if(job.status)throw Error(job.stderr.trim()||'UV 松弛失败');
    const result=JSON.parse(job.stdout);
    if(preview){
      if(!result.before)throw Error('请更新 Rust 工具后再预览 UV 松弛');
      report.add(node,primitive,result);
      if(adjusted&&result.points.length){
        if(!result.adaptive)throw Error('请更新 Rust 工具后再使用自适应松弛');
        adjusted.add(node,primitive,result.adaptive);
      }
      continue;
    }
    const points=result.flatMap(([u,v],i)=>
      Math.abs(vertices[i][0]-u)+Math.abs(vertices[i][1]-v)>1e-7?[[i,u,v]]:[]);
    if(points.length)changes.push({node,primitive,points});
  }
  if(report)return adjusted?{...report.finish(),adaptive:adjusted.finish()}:report.finish();
  if(!changes.length)throw Error('没有可松弛的内部顶点，边界和固定点保持不动');
  const transfer=set===0&&keepPaint===true;
  return {type:'uvEdit',material,set,changes,udim:!transfer,keepPaint:transfer,
    ...tile&&{tile,size:operation.size,transferTile:true}};
}
