import * as T from 'three';
import {sculptDab} from './uv-selection-geometry.mjs';
import {rebuildModelGeometry} from './model-edit-steps.mjs';

export function brushRing(canvas){
  const parent=canvas.closest('.editor-viewport-stage')||canvas.parentElement;
  const ring=document.createElement('div');
  ring.style.cssText='position:absolute;z-index:4;border-radius:50%;border:1px solid #ffda88;box-shadow:0 0 1px #111;pointer-events:none;transform:translate(-50%,-50%)';
  parent.append(ring);ring.hidden=true;
  return {move(e,r){
    const box=parent.getBoundingClientRect();
    ring.hidden=false;ring.style.left=e.clientX-box.left+'px';ring.style.top=e.clientY-box.top+'px';
    ring.style.width=ring.style.height=2*r+'px';
  },hide:()=>ring.hidden=true,close:()=>ring.remove()};
}

// One object space across all material primitives. Index order stays untouched.
function capture(parts,object,edit,mask){
  let count=0;
  const objects=parts.map(mesh=>{
    const g=edit(mesh),a=g.attributes.position,start=count;
    count+=a.count;
    const toLocal=object.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
    return {mesh,g,a,start,toLocal,back:toLocal.clone().invert()};
  });
  const rows=new Float64Array(count*7),indices=[],p=new T.Vector3();
  for(const {mesh,g,a,start,toLocal} of objects){
    if(!g.attributes.normal)g.computeVertexNormals();
    const normal=new T.Matrix3().getNormalMatrix(toLocal);
    for(let i=0;i<a.count;i++){
      const j=(start+i)*7;
      p.fromBufferAttribute(a,i).applyMatrix4(toLocal).toArray(rows,j);
      p.fromBufferAttribute(g.attributes.normal,i).applyNormalMatrix(normal).toArray(rows,j+3);
      rows[j+6]=mask.get(mesh)?.[i]||0;
    }
    for(let i=0;i<(g.index?.count??a.count);i++)indices.push(start+(g.index?.getX(i)??i));
  }
  const before=rows.slice(),triangles=Float64Array.from(indices);
  function write(data,finish=false){
    const targets=[];
    for(const {mesh,g,a,start,back} of objects){
      const vertices=[],positions=[];
      const attr=a.isInterleavedBufferAttribute?a.data:a,stride=attr.stride??a.itemSize;
      let first=0,last=-1,ranges=0;
      const flush=()=>attr.addUpdateRange(first*stride,(last-first+1)*stride);
      for(let i=0;i<a.count;i++){
        const j=(i+start)*7;
        if(!dirty[start+i]&&data[j]===before[j]&&data[j+1]===before[j+1]&&data[j+2]===before[j+2])continue;
        dirty[start+i]=1;
        // Keep sparse UV islands separate without submitting one upload per
        // vertex. Leave queued ranges intact until Three consumes them.
        if(last<0)first=i;
        else if(i-last>64&&ranges<31){flush();first=i;ranges++;}
        last=i;
        p.fromArray(data,j).applyMatrix4(back);a.setXYZ(i,p.x,p.y,p.z);
        if(finish){vertices.push(i);positions.push(Math.fround(p.x),Math.fround(p.y),Math.fround(p.z));}
        else if(data!==before){
          p.fromBufferAttribute(a,i);g.boundingBox?.expandByPoint(p);g.boundingSphere?.expandByPoint(p);
        }
      }
      if(last<0)continue;
      flush();attr.needsUpdate=true;
      if(finish||data===before)rebuildModelGeometry(g,{normals:true});
      if(vertices.length)targets.push({mesh:mesh.userData.modelingMesh,vertices,positions});
    }
    return targets;
  }
  const dirty=new Uint8Array(count);
  function masks(data){
    for(const {mesh,a,start} of objects){
      const values=new Float32Array(a.count);
      for(let i=0;i<a.count;i++)values[i]=data[7*(start+i)+6];
      mask.set(mesh,values);
    }
  }
  return {before,rows,triangles,write,masks};
}

export function sculptTool({context,hitAt,partsFor,edit,save,refine,busy,report}){
  const canvas=context.canvas,stage=canvas.closest('.editor-viewport-stage')||canvas.parentElement;
  const ring=brushRing(canvas),events=new AbortController(),mask=new Map();
  const mat=new T.MeshMatcapMaterial({vertexColors:true,side:T.DoubleSide});
  let stroke;
  const settings={tool:0,radius:55,strength:.55,symmetry:true,clip:true};
  const redraw=()=>context.request();
  function clear(){
    mask.clear();context.overlay(null);redraw();
  }
  function displayMask(){
    const attributes=new Map();
    for(const [m,values] of mask){
      const colors=new T.BufferAttribute(new Float32Array(values.length*3),3);
      for(let i=0;i<values.length;i++){
        const v=.53-.5*values[i];colors.setXYZ(i,v,v,v*1.08);
      }
      attributes.set(m,colors);
    }
    context.overlay({attributes,material:mat});redraw();
  }
  function finish(accept){
    if(!stroke)return;
    const {data,parts,tool,id,radius,dynamic}=stroke;stroke=null;
    if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
    if(tool===5){
      if(!accept){data.masks(data.before);displayMask();}
      return;
    }
    const targets=accept?data.write(data.rows,true):[];
    if(!accept||!targets.length)data.write(data.before);
    if(targets.length){
      const step={type:'vertexPositions',targets};
      if(JSON.stringify(step).length>2*1024*1024){
        data.write(data.before);report(Error('单笔顶点过多，请缩小半径'));
      }else if(dynamic)refine(step,radius,()=>data.write(data.before));
      else save(step);
    }
    context.updateModelBounds(parts);
  }
  function paint(e){
    const {data,center,normal,tool,space,depth,radius,camera,parts,sign}=stroke;
    const at=center.clone(),move=new T.Vector3();
    if(tool===0){
      const rect=canvas.getBoundingClientRect();
      move.set(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height,depth)
        .unproject(camera).applyMatrix4(space).sub(center);
      data.rows.set(data.before);
    }else{
      const {hit}=hitAt(e);
      if(!hit||!parts.includes(hit.object))return;
      at.copy(hit.point).applyMatrix4(space);
      if(stroke.last&&stroke.last.distanceTo(at)<radius*.07)return;
      stroke.last=at.clone();
      normal.copy(hit.face.normal).applyNormalMatrix(new T.Matrix3().getNormalMatrix(space.clone().multiply(hit.object.matrixWorld)));
    }
    sculptDab(data.rows,data.triangles,[...at,...move,...normal,radius,sign*settings.strength,Number(settings.symmetry),settings.clip?radius*.015:0],tool);
    if(tool===5){data.masks(data.rows);displayMask();}
    else{data.write(data.rows);redraw();}
  }
  function handle(e){
    if(e.target!==canvas&&!stroke)return;
    if(e.type==='pointermove')ring.move(e,settings.radius);
    if((e.type==='pointerdown'&&e.button!==0)||(!stroke&&e.type!=='pointerdown'))return;
    if(stroke&&e.pointerId!==stroke.id)return;
    e.stopImmediatePropagation();e.preventDefault();
    try{
      if(e.type==='pointerdown'){
        if(busy()||stroke)return;
        const {hit,camera,height}=hitAt(e);if(!hit?.face)return;
        const {parts,object,multires}=partsFor(hit.object);if(!parts.length)return;
        if(multires&&settings.dynamic)throw Error('分级雕刻期间请关闭动态拓扑');
        const dynamic=(settings.dynamic||multires)&&settings.tool!==5;
        if(dynamic&&!multires&&(parts.length!==1||mask.size))throw Error('动态拓扑需要单材质网格，请先清除遮罩');
        const space=object.matrixWorld.clone().invert();
        const center=hit.point.clone().applyMatrix4(space);
        const edge=hit.point.clone().project(camera),depth=edge.z;
        edge.y+=settings.radius*2/height;
        const radius=edge.unproject(camera).applyMatrix4(space).distanceTo(center);
        const tool=e.shiftKey?2:settings.tool;
        stroke={id:e.pointerId,dynamic,data:capture(parts,object,edit,mask),parts,camera,center,depth,radius,space,tool,
          sign:e.ctrlKey&&tool!==0&&tool!==2?-1:1,normal:new T.Vector3()};
        canvas.setPointerCapture(e.pointerId);canvas.focus({preventScroll:true});
      }
      if(e.type==='pointerup'||e.type==='pointercancel'||e.type==='lostpointercapture')finish(e.type==='pointerup');
      else paint(e);
    }catch(error){finish(false);report(error);}
  }
  for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])
    stage.addEventListener(type,handle,{capture:true,signal:events.signal});
  canvas.addEventListener('pointerleave',ring.hide,{signal:events.signal});
  window.addEventListener('keydown',e=>{if(stroke&&e.key==='Escape'){e.stopImmediatePropagation();finish(false);}},{capture:true,signal:events.signal});
  return {settings,clear,active:()=>!!stroke,dispose(){events.abort();finish(false);clear();mat.dispose();ring.close();}};
}

// Pair the original coordinates once per gesture. Positions are committed
// through vertexPositions, so cancel and history retain the original indices.
export function symmetricEdit({parts,targets,edit,context,soft,ownerOf=()=>null}){
  const rows=[],sources=new Map(),pairs=new Map();
  const selections=new Map(targets.map(t=>[t.mesh,t.vertices]));
  const owners=new Map();
  for(const mesh of parts)if(selections.has(mesh.userData.modelingMesh)&&!owners.has(ownerOf(mesh)))owners.set(ownerOf(mesh),owners.size);
  const p=new T.Vector3(),key=x=>Math.round(x*1e6);
  for(const mesh of parts){
    const id=mesh.userData.modelingMesh;
    const a=mesh.geometry.attributes.position;
    const owner=owners.get(ownerOf(mesh));
    if(owner===undefined)continue;
    const selected=new Set(selections.get(id));
    const row={id,mesh,indices:[],world:mesh.matrixWorld.clone(),back:mesh.matrixWorld.clone().invert()};
    rows.push(row);
    for(let i=0;i<a.count;i++){
      p.fromBufferAttribute(a,i);
      const x=key(p.x),k=[owner,Math.abs(x),key(p.y),key(p.z)].join(',');
      if(!pairs.has(k))pairs.set(k,[]);
      const point={i,row,start:p.clone(),chosen:selected.has(i)};
      pairs.get(k).push(point);
      if(point.chosen)sources.set(k,point);
    }
  }
  const groups=[];
  for(const [k,group] of pairs){
    if(!soft&&!sources.has(k))continue;
    for(const pt of group)pt.row.indices.push(pt);
    groups.push(group);
  }
  for(const r of rows)if(r.indices.length)r.a=edit(r.mesh).attributes.position;
  function write(){
    for(const r of rows)if(r.a){
      r.a.needsUpdate=true;
      rebuildModelGeometry(r.mesh.geometry,{normals:true});
    }
    context.updateModelBounds(parts);
  }
  function restore(){
    for(const r of rows)for(const {i,start} of r.indices)r.a.setXYZ(i,...start);
  }
  return {
    get label(){return 'X 对称　'+(soft?.label||'中线吸附');},
    wheel:soft?.wheel&&((e)=>soft.wheel(e)),
    move(delta){
      restore();soft?.move(delta);
      for(const group of groups){
        let source=group.find(v=>v.chosen);
        if(soft&&!source)source=group.find(({i,row,start})=>!p.fromBufferAttribute(row.a,i).equals(start));
        if(!source)continue;
        const {row,i,start}=source;
        if(soft)p.fromBufferAttribute(row.a,i);
        else p.copy(start).applyMatrix4(row.world).applyMatrix4(delta).applyMatrix4(row.back);
        if(Math.abs(start.x)<1e-6||start.x*p.x<0||Math.abs(p.x)<1e-6)p.x=0;
        for(const q of group)q.row.a.setXYZ(q.i,p.x!==0&&q.start.x*start.x<0?-p.x:p.x,p.y,p.z);
      }
      write();
    },
    finish(accept){
      const targets=[];
      if(accept)for(const row of rows){
        const vertices=[],positions=[];
        for(const {i,start} of row.indices){
          if(p.fromBufferAttribute(row.a,i).equals(start))continue;
          vertices.push(i);positions.push(...p);
        }
        if(vertices.length)targets.push({mesh:row.id,vertices,positions});
      }
      const step=targets.length?{type:'vertexPositions',targets}:null;
      const tooLarge=step&&JSON.stringify(step).length>2*1024*1024;
      // A proportional plan owns its preview buffers. Finish it before
      // replaying our mirrored result on the private mesh.
      let radius;
      if(soft){
        restore();radius=soft.finish(false).radius;
        for(const row of rows)if(row.a)row.a=edit(row.mesh).attributes.position;
        if(accept&&!tooLarge)for(const target of targets){
          const row=rows.find(r=>r.id===target.mesh);
          target.vertices.forEach((id,i)=>row.a.setXYZ(id,...p.fromArray(target.positions,i*3)));
        }
      }
      if(!accept||tooLarge)restore();
      write();
      if(tooLarge)throw Error('本次移动的顶点过多，请缩小选区或影响半径');
      return {step,radius};
    }
  };
}

// Only weld coincident midline vertices that the stroke actually moved.
// A skinned mesh must keep vertex numbers for its weights and shape keys.
export function seamWeld(step,meshes,node){
  if(step.targets.length!==1)return;
  const {mesh,vertices,positions}=step.targets[0],m=meshes[mesh];
  const primitive=Number(m.userData.original.userData.modelingPrimitive?.split(':')[1]);
  if(!Number.isInteger(primitive))return;
  const groups=new Map();
  for(let j=0;j<vertices.length;j++){
    if(positions[j*3]!==0)continue;
    const key=positions[j*3+1]+','+positions[j*3+2];
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(vertices[j]);
  }
  const ids=[...groups.values()].filter(ids=>ids.length>1).flat();
  if(ids.length)return {type:'weld',node,primitive,vertices:ids,mm:.0001};
}
