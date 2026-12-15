import {Vector3} from 'three';
import {surfaceQuality} from './uv-selection-geometry.mjs';
import {basis,imageAspect} from './chromove-decal-group.mjs';
import {sourceWarnings} from './chromove-master.mjs';
import {layerIsVisible} from './paint-layer-tree.mjs';

const labels=['','接缝色差','UV 边缘漏色','金属度或粗糙度差异','投射可能覆盖背面','UV 超出当前瓦片'];
function triangles(mesh,name){
  const {index,attributes:{position,uv},groups}=mesh.geometry;
  if(!position||!uv)return;
  const count=index?.count??position.count;
  const ranges=Array.isArray(mesh.material)?groups:[{start:0,count,materialIndex:0}];
  const active=ranges.filter(range=>{
    const m=Array.isArray(mesh.material)?mesh.material[range.materialIndex]:mesh.material;
    return m&&(m.userData.sourceMaterial||m.name)===name;
  });
  const length=r=>Math.max(0,Math.min(count-r.start,r.count));
  const data=new Float32Array(active.reduce((sum,r)=>sum+length(r),0)*5);
  const v=new Vector3();
  let at=0;
  for(const r of active)for(let i=r.start;i<r.start+length(r);i++){
    const j=index?index.getX(i):i;
    v.fromBufferAttribute(position,j).applyMatrix4(mesh.matrixWorld);
    data[at++]=v.x;data[at++]=-v.z;data[at++]=v.y;
    data[at++]=uv.getX(j);data[at++]=uv.getY(j);
  }
  return data;
}

export function qualityPanel({doc,model,uv,surface,hit,hint,panel,el,svg,render,signal}){
  panel.hidden=false;
  const {layers,assets}=doc.paint;
  const projections=layers.filter(l=>l.projector&&!l.reference&&l.opacity!==0&&layerIsVisible(layers,l)).map(l=>{
    const p=l.projector,{right,up,normal}=basis(p);
    return {center:p.center,normal:normal.toArray(),right:right.toArray(),up:up.toArray(),depth:p.depth,
      half:imageAspect(assets[l.image]).map(v=>v*p.size/2)};
  });
  let pin=null;
  const draw=()=>{
    for(const f of [model,uv])f.overlay.replaceChildren();
    if(!pin)return;
    const mark=(f,p)=>{if(p)svg(f.overlay,'circle',{cx:p[0],cy:p[1],r:8,class:'pin'});};
    mark(uv,uv.point(pin));
    for(const h of hit(pin))mark(model,model.point(h.point));
  };
  async function run(){
    hint.textContent='正在检查可见表面…';
    const size=512;
    const response=await fetch('/api/projects/'+doc.id+'/paint/live',{method:'POST',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:doc.revision,textureSet:doc.textureSetName,resolution:size,format:'pbr8'})});
    if(!response.ok||response.status===204)throw Error('无法读取当前贴图，请确认材质有可见图层');
    const pixels=new Uint8Array(await response.arrayBuffer());
    const stride=pixels.length/(size*size);
    if(![6,15].includes(stride))throw Error('材质预览数据不完整');
    const meshes=[];
    surface.root.traverse(mesh=>{if(mesh.isMesh&&surface.visible(mesh))meshes.push(mesh);});
    let count=0;
    const issues=new Map();
    for(const mesh of meshes){
      if(signal.aborted)return;
      const data=triangles(mesh,surface.material);
      if(!data?.length)continue;
      count+=data.length/15;
      const found=surfaceQuality({size,stride,projections},data,pixels);
      for(const [kind,p] of found){
        const key=kind+':'+p.map(x=>Math.floor(x*16)).join(',');
        if(!issues.has(key))issues.set(key,{kind,p});
      }
      if(performance.now()-last>12){await new Promise(requestAnimationFrame);last=performance.now();}
    }
    if(signal.aborted)return;
    if(!count)throw Error('当前材质没有可检查的可见网格');
    el(panel,'strong','',surface.material+'　'+count.toLocaleString()+' 三角面');
    const warnings=sourceWarnings(doc,[doc.source.material]);
    for(const item of warnings)el(panel,'div','','低分辨率原稿　'+item);
    for(const {kind,p} of issues.values()){
      const b=el(panel,'button','',labels[kind]+'　'+p.map(x=>x.toFixed(3)).join(', '));
      b.type='button';b.onclick=()=>{pin=p;render();};
    }
    hint.textContent=size+' px 采样　'+(issues.size?issues.size+' 处风险，点击定位':'当前采样未发现接缝或背面风险');
  }
  let last=performance.now();
  void run().catch(e=>{if(!signal.aborted)hint.textContent=e.message;});
  return {draw};
}
