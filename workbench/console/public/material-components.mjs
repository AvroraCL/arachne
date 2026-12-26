import * as THREE from 'three';
import {materialComponents,componentMask} from './uv-selection-geometry.mjs';

// The modeling editor hides its source root. Pick, measure and highlight the
// displayed clone, resolving only material identity and owner from the source.
export function materialToolSurfaces(root,slot,components,names){
  const objects=new Map(),surfaces=[],bounds=new THREE.Box3().setFromObject(root,true);
  root.traverse(mesh=>{
    if(!mesh.isMesh)return;
    const source=mesh.userData.original??mesh;
    const materials=source.userData.viewportOriginalMaterials??[source.material].flat();
    if(!materials.some(m=>(m.userData.sourceMaterial||m.name)===slot))return;
    let owner=source;
    while(owner&&owner.userData.modelingObject===undefined)owner=owner.parent;
    const id=owner?.userData.modelingObject;
    if(!Number.isInteger(id))return;
    const name=owner.userData.modelingLabel||owner.name;
    objects.set(id,names?.[name]||name||'物体 '+id);
    if(components)surfaces.push({mesh,id,materials,slot});
  });
  return {objects,surfaces,bounds};
}

// Read the rendered triangles without welding, editing indices or touching UVs.
// Lookup by the raycaster's mesh + faceIndex, including indexed material groups.
export function componentSurface(surfaces){
  const ranges=[],lookup=new Map();
  let count=0;
  for(const {mesh,id,materials,slot} of surfaces){
    const {index,attributes:{position,uv},groups}=mesh.geometry;
    const source=mesh.userData.original??mesh;
    if(!position||!uv||mesh.isInstancedMesh||mesh.isSkinnedMesh||source.isInstancedMesh||source.isSkinnedMesh)throw Error('连通块保护需要有 UV 的静态网格');
    const length=index?.count??position.count;
    const parts=Array.isArray(mesh.material)?groups:[{start:0,count:length,materialIndex:0}];
    for(const part of parts){
      const m=materials[part.materialIndex??0];
      if(!m||(m.userData.sourceMaterial||m.name)!==slot)continue;
      if(part.start%3||part.count%3||part.start+part.count>length)throw Error('网格面范围无效');
      const range={mesh,id,first:part.start/3,length:part.count/3,offset:count};
      ranges.push(range);count+=range.length;
      if(!lookup.has(mesh))lookup.set(mesh,[]);
      lookup.get(mesh).push(range);
    }
  }
  if(!count||count>2000000)throw Error('当前纹理集为空或超过 200 万个三角面');
  const rows=new Uint32Array(count*16),data=new Float32Array(rows.buffer);
  const p=new THREE.Vector3();
  for(const {mesh,id,first,length,offset} of ranges){
    const {index,attributes:{position,uv}}=mesh.geometry;
    mesh.updateWorldMatrix(true,false);
    for(let i=0;i<length;i++){
      const start=(offset+i)*16;
      rows[start]=id;
      for(let k=0;k<3;k++){
        const v=(first+i)*3+k,j=start+1+k*5,n=index?index.getX(v):v;
        p.fromBufferAttribute(position,n).applyMatrix4(mesh.matrixWorld).toArray(data,j);
        data[j+3]=uv.getX(n);data[j+4]=uv.getY(n);
        if(!(data[j+3]>=0&&data[j+3]<=1&&data[j+4]>=0&&data[j+4]<=1))throw Error('当前纹理集有越界 UV，连通块保护仅支持单个 0–1 区域');
      }
    }
  }
  const labels=materialComponents(rows),parts=new Map();
  // Orientation-independent signature. Match only similar size AND topology.
  const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();
  for(let i=0;i<count;i++){
    const k=labels[i],j=i*16;
    if(!parts.has(k))parts.set(k,{k,id:rows[j],count:0,area:0,edges:0});
    const part=parts.get(k);
    a.fromArray(data,j+1);b.fromArray(data,j+6);c.fromArray(data,j+11);
    part.count++;
    part.edges+=a.distanceTo(b)+b.distanceTo(c)+c.distanceTo(a);
    part.area+=b.sub(a).cross(c.sub(a)).length()/2;
  }
  function face(hit){
    const i=hit?.faceIndex;
    const range=lookup.get(hit?.mesh)?.find(r=>i>=r.first&&i<r.first+r.length);
    return range&&range.offset+i-range.first;
  }
  function pick(hit){return labels[face(hit)];}
  function similar(seed,all){
    const q=parts.get(seed);
    if(!q||!q.area)return [];
    return [...parts.values()].filter(p=>(all||p.id===q.id)&&p.count===q.count&&
      Math.abs(p.edges-q.edges)<=.04*q.edges&&Math.abs(p.area-q.area)<=.08*q.area).map(p=>p.k);
  }
  function positions(selected){
    let n=0;
    for(const key of selected)n+=parts.get(key).count;
    const xyz=new Float32Array(n*9);
    for(let i=0,j=0;i<count;i++)if(selected.has(labels[i])){
      for(let k=1;k<16;k+=5){
        const start=i*16+k;
        xyz[j++]=data[start];xyz[j++]=data[start+1];xyz[j++]=data[start+2];
      }
    }
    return xyz;
  }
  return {pick,face,similar,positions,parts,rows,labels,ranges,mask:(selected,options)=>componentMask(rows,labels,selected,options)};
}

async function encodeMask({width,height,pixels}){
  const canvas=new OffscreenCanvas(width,height),ctx=canvas.getContext('2d',{alpha:false});
  const band=ctx.createImageData(width,64),rgba=new Uint32Array(band.data.buffer);
  for(let y=0;y<height;y+=64){
    for(let i=0;i<rgba.length;i++)rgba[i]=pixels[y*width+i]?0xffffffff:0xff000000;
    ctx.putImageData(band,0,y);
  }
  try{return await canvas.convertToBlob({type:'image/png'});}
  finally{canvas.width=canvas.height=1;}
}

export function protectionAction(model,layer,status,apply){
  let pending;
  return {
    reset(){pending=null;},
    prepare(selected,exclude=true){
      if(!selected.size||apply.disabled)return;
      if(!pending){
        const mask=model.mask(selected,{exclude});
        if(!mask.covered){status.value=mask.shared?'选区全部共享 UV，无法单独包含':'选区缺少有效 UV 像素';return;}
        pending=mask;
        if(mask.shared){
          status.value=mask.shared+' 个共享像素也将被排除';
          apply.textContent='确认排除';return;
        }
      }
      const mask=pending;
      return {png:()=>encodeMask(mask),name:'连通块保护 · '+(exclude?'排除':'仅含')+selected.size+' 块 · '+layer.name.slice(0,32)+'.png'};
    }
  };
}

export function componentTool({view,tools,status,apply,layer}){
  const model=componentSurface(view.surfaces),selected=new Set();
  const select=(title,choices)=>{
    const el=document.createElement('select');el.setAttribute('aria-label',title);
    choices.forEach((label,i)=>el.add(new Option(label,String(i))));
    tools.append(el);return el;
  };
  const action=(label,fn)=>{
    const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;tools.append(b);return b;
  };
  const mode=select('保护方式',['排除所选','仅包含所选']);
  const scope=select('相似范围',['同一物体','当前纹理集']);
  const match=action('选相似',()=>{
    for(const key of model.similar(seed,scope.selectedIndex===1))selected.add(key);
    refresh();
  });
  match.title='按三角面数、总面积和边长筛选，点击可逐件取消';
  const clear=action('清空',()=>{selected.clear();seed=undefined;refresh();});
  const overlay=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial({
    color:0xff962d,side:THREE.DoubleSide,transparent:true,opacity:.82,depthWrite:false,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,toneMapped:false
  }));
  overlay.raycast=()=>{};overlay.renderOrder=999;
  view.scene.add(overlay);
  let seed;
  const actionMask=protectionAction(model,layer,status,apply);
  function refresh(){
    actionMask.reset();apply.textContent='应用';
    match.disabled=seed==null;apply.disabled=clear.disabled=!selected.size;
    const xyz=model.positions(selected);
    status.value=selected.size?'已选 '+selected.size+' 块 · '+xyz.length/9+' 面':'点击零件增减选择 · '+model.parts.size+' 块';
    overlay.geometry.dispose();overlay.geometry=new THREE.BufferGeometry();
    overlay.visible=!!xyz.length;
    if(xyz.length)overlay.geometry.setAttribute('position',new THREE.BufferAttribute(xyz,3));
    view.request();
  }
  mode.onchange=refresh;
  refresh();
  return {
    down(e){
      const key=model.pick(view.pick(e.clientX,e.clientY));
      if(key==null){status.value='请点选当前纹理集中的零件';return;}
      if(selected.delete(key)){if(seed===key)seed=[...selected].at(-1);}
      else {selected.add(key);seed=key;}
      refresh();
    },
    prepare:()=>actionMask.prepare(selected,mode.selectedIndex===0),
    dispose(){
      view.scene.remove(overlay);overlay.geometry.dispose();overlay.material.dispose();view.request();
    }
  };
}
