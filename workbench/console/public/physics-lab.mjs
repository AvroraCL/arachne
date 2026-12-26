import * as THREE from 'three';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';

// Freeze visible triangles once. A changed project must start a fresh session.
export function snapshot({root,visible}){
  const meshes=[],box=new THREE.Box3(),v=new THREE.Vector3(),matrix=new THREE.Matrix4();
  root.updateWorldMatrix(true,true);
  let count=0;
  root.traverse(node=>{
    if(!node.isMesh||!visible(node))return;
    const {index,attributes}=node.geometry;
    const length=Math.floor((index??attributes.position).count/3)*3;
    const copies=node.isInstancedMesh?node.count:1;
    count+=length*copies;
    if(count>3000000)throw Error('超过 100 万个三角面，请先隐藏部分物体');
    meshes.push({node,index,length,copies});
  });
  if(!count)throw Error('没有可模拟的可见网格');
  const mesh=new Float32Array(count*3);
  let off=0;
  for(const {node,index,length,copies} of meshes){
    for(let k=0;k<copies;k++){
      if(node.isInstancedMesh){node.getMatrixAt(k,matrix);matrix.premultiply(node.matrixWorld);}
      else matrix.copy(node.matrixWorld);
      for(let i=0;i<length;i++){
        node.getVertexPosition(index?index.getX(i):i,v).applyMatrix4(matrix);
        box.expandByPoint(v);v.toArray(mesh,off);off+=3;
      }
    }
  }
  const size=box.getSize(v),span=Math.max(...size.toArray());
  if(!(span>0&&Number.isFinite(span)))throw Error('模型范围无效');
  const origin=box.getCenter(new THREE.Vector3());origin.y=box.min.y;
  for(let i=0;i<mesh.length;i+=3)v.fromArray(mesh,i).sub(origin).divideScalar(span).toArray(mesh,i);
  return {mesh,origin,span,height:(box.max.y-box.min.y)/span};
}

function faces({n,kind}){
  const index=[];
  if(kind===1)return index;
  for(let j=1;j<n;j++)for(let i=1;i<n;i++){
    const a=j*n+i;
    index.push(a-n-1,a-1,a,a-n-1,a,a-n);
  }
  return index;
}
export function sampleFrame(points,{n},frame){
  const size=n*n*3;
  return points.subarray(frame*size,(frame+1)*size);
}
// Big-endian MDD point cache and matching OBJ. Both use the same world axes.
export function exportCache(points,settings,{origin,span}){
  const {frames,n,fps,kind}=settings,count=n*n;
  const data=new Uint8Array(8+frames*4+points.byteLength),view=new DataView(data.buffer);
  view.setUint32(0,frames);view.setUint32(4,count);
  const obj=[],offset=origin.toArray(),indices=faces(settings);
  let cursor=8+frames*4;
  for(let frame=0;frame<frames;frame++){
    view.setFloat32(8+frame*4,frame/fps);
    const slice=sampleFrame(points,settings,frame);
    for(let i=0;i<slice.length;i++){
      view.setFloat32(cursor,slice[i]*span+offset[i%3]);cursor+=4;
      if(!frame&&i%3===2)obj.push('v '+[12,8,4].map(d=>view.getFloat32(cursor-d)).join(' '));
    }
  }
  if(kind===1)for(let i=1;i<=count;i++)obj.push('p '+i);
  else for(let i=0;i<indices.length;i+=3)obj.push('f '+indices.slice(i,i+3).map(i=>i+1).join(' '));
  return zipSync({'simulation.obj':strToU8(obj.join('\n')+'\n'),'simulation.mdd':data,
    'settings.json':strToU8(JSON.stringify(settings))},{level:0});
}

// Use a triangle surface for particles too, so path tracing and raster export
// see the same motion. Allocate buffers once, then interpolate in place.
export function playback(points,settings,model){
  const {n,frames,fps,kind}=settings,particles=kind===1;
  const geometry=new THREE.BufferGeometry(),water=kind===2;
  const position=new THREE.BufferAttribute(new Float32Array(n*n*(particles?12:3)),3);
  geometry.setAttribute('position',position);
  const offsets=[1,1,1,-1,-1,1,-1,1,-1,1,-1,-1];
  if(particles){
    const indices=[];
    for(let i=0;i<4*n*n;i+=4)indices.push(i,i+2,i+1,i,i+1,i+3,i,i+3,i+2,i+1,i+2,i+3);
    geometry.setIndex(indices);
  }else geometry.setIndex(faces(settings));
  const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({
    color:water?0x248cc4:particles?0xff9e30:0xeb7340,side:THREE.DoubleSide,
    transparent:water,opacity:water ? .68 : 1,roughness:water ? .18 : .85,flatShading:particles}));
  mesh.frustumCulled=false;mesh.castShadow=true;mesh.receiveShadow=true;
  mesh.scale.setScalar(model.span);mesh.position.copy(model.origin);
  let last=-1;
  function seek(seconds){
    const t=Math.min(frames-1,Math.max(0,seconds*fps));
    if(t===last)return;
    last=t;
    const first=Math.floor(t),f=t-first;
    const a=sampleFrame(points,settings,first),b=sampleFrame(points,settings,Math.min(first+1,frames-1));
    const dst=position.array;
    for(let i=0;i<a.length;i++){
      const value=a[i]+(b[i]-a[i])*f;
      if(particles){
        const axis=i%3,base=(i-axis)*4;
        for(let j=axis;j<12;j+=3)dst[base+j]=value+.004*offsets[j];
      }else dst[i]=value;
    }
    position.needsUpdate=true;
    geometry.computeVertexNormals();
    geometry.boundingBox=geometry.boundingSphere=null;
  }
  return {mesh,seek,dispose(){mesh.removeFromParent();geometry.dispose();mesh.material.dispose();}};
}

export async function bakePlayback(host,settings,signal){
  signal.throwIfAborted();
  const model=snapshot(host),worker=new Worker('/physics-worker.mjs',{type:'module'});
  let abort;
  try{
    const points=await new Promise((resolve,reject)=>{
      abort=()=>reject(Error('模拟已取消'));
      signal.addEventListener('abort',abort,{once:true});
      worker.onerror=e=>reject(Error(e.message||'模拟插件加载失败'));
      worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.points);
      worker.postMessage({settings,height:model.height,mesh:model.mesh},[model.mesh.buffer]);
    });
    return playback(points,settings,model);
  }finally{
    signal.removeEventListener('abort',abort);worker.terminate();
  }
}

export function simulationClip(previous,settings){
  const clip={...previous};
  if(!settings){delete clip.simulation;return clip;}
  if(!previous)Object.assign(clip,{start:1,end:1,tracks:[],fps:settings.fps});
  clip.end=Math.max(clip.end,clip.start+Math.ceil((settings.frames-1)*clip.fps/settings.fps));
  clip.simulation=settings;
  return clip;
}

export function openPhysics(viewport,signal,project){
  const host=viewport.simulationSurface();
  const previous=project?.document.paint.animation,origin=project?.origin();
  const existing=document.querySelector('dialog.physics-lab');
  if(existing){existing.focus();return;}
  const model=snapshot(host);
  const panel=document.createElement('dialog');
  panel.className='paint-form-dialog physics-lab';
  panel.style.cssText='position:fixed;inset:12vh 2vw auto auto;width:min(292px,95vw);margin:0;z-index:200';
  panel.innerHTML=`<form>
    <header><h2>物理模拟</h2><button type="button" aria-label="关闭">×</button></header>
    <fieldset class="paint-form-content">
      <label>模拟类型<select name="kind"><option value="0">布料（固定两角）</option><option value="1">粒子</option><option value="2">浅水波</option></select></label>
      <div class="paint-text-fields" style="grid-template-columns:1fr 1fr">
      <label>每边采样数<input required type="number" min="4" max="64" value="24" name="n"></label>
      <label>总帧数<input required type="number" min="2" max="600" value="120" name="frames"></label>
      <label>帧率<input required type="number" min="12" max="120" value="24" name="fps"></label>
      <label>重力<input required type="number" min="0.1" max="30" step="any" value="9.81" name="gravity"></label>
      <label>风力 Z<input required type="number" min="-10" max="10" step="any" value="0.1" name="wind"></label>
      <label>种子<input required type="number" min="0" max="4294967295" value="1" name="seed"></label></div>
      <small>按可见模型最大跨度归一化。碰撞取自上方高度图，加入时间轴后按当前静态模型重新计算，修改模型后请重开。</small>
      <button class="primary">烘焙模拟</button>
    </fieldset>
    <div class="paint-form-content"><output role="status"></output>
    <input type="range" min="1" max="120" value="1" aria-label="模拟帧" disabled></div>
    <footer class="paint-form-footer"><button type="button" disabled>播放</button>
    <button type="button" disabled>加入时间轴</button>
    <button type="button">移除模拟</button>
    <button type="button" disabled>导出 OBJ + MDD</button></footer></form>`;
  const form=panel.firstElementChild,fields=form.querySelector('fieldset'),input=form.elements;
  const [close,play,apply,remove,save]=form.querySelectorAll('button[type=button]');
  remove.hidden=!previous?.simulation;
  apply.hidden=!project;
  if(previous?.simulation){
    apply.textContent='更新模拟';
    for(const [k,v] of Object.entries(previous.simulation))if(input.namedItem(k))input.namedItem(k).value=v;
  }
  async function store(value){
    pause();apply.disabled=remove.disabled=fields.disabled=true;
    try{
      await project.commands([{op:'animation',clip:simulationClip(previous,value)}],origin);
      dispose();
    }catch(e){apply.disabled=!points;remove.disabled=false;fail(e.message);}
  }
  apply.onclick=()=>store(settings);
  remove.onclick=()=>store(null);
  const seek=form.querySelector('[type=range]'),status=form.querySelector('output');
  const worker=new Worker('/physics-worker.mjs',{type:'module'});
  let points,settings,overlay,clock,raf,start,disposed=false,initialized=false;
  function pause(){
    cancelAnimationFrame(raf);raf=null;play.textContent='播放';
  }
  function clear(){
    pause();
    if(overlay){
      overlay.dispose();overlay=null;
      host.request();
    }
    points=null;
    seek.disabled=play.disabled=apply.disabled=save.disabled=true;
  }
  function dispose(){
    if(disposed)return;
    disposed=true;clearInterval(clock);worker.terminate();clear();
    panel.close();panel.remove();
    signal.removeEventListener('abort',dispose);
    window.removeEventListener('arachne-extensions',dispose);
  }
  function show(frame){
    overlay.seek(frame/settings.fps);
    seek.value=frame+1;
    status.textContent='帧 '+(frame+1)+' / '+settings.frames+'　缓存 '+(points.byteLength/1048576).toFixed(2)+' MiB';
    host.request();
  }
  function tick(time){
    if(start==null)start=time-(Number(seek.value)-1)*1000/settings.fps;
    const frame=Math.floor((time-start)*settings.fps)%settings.frames;
    if(frame+1!==Number(seek.value))show(frame);
    raf=requestAnimationFrame(tick);
  }
  function fail(message){
    fields.disabled=false;status.textContent=message;
  }
  worker.onerror=e=>fail(e.message||'模拟插件加载失败，请重开');
  worker.onmessage=({data})=>{
    if(disposed)return;
    if(data.error){initialized=false;fail(data.error);return;}
    points=data.points;
    overlay=playback(points,settings,model);
    host.scene.add(overlay.mesh);
    fields.disabled=seek.disabled=play.disabled=apply.disabled=save.disabled=false;
    seek.max=settings.frames;show(0);play.click();
  };
  function changed(){
    clear();
    input.namedItem('seed').disabled=input.namedItem('kind').value==='0';
    input.namedItem('wind').disabled=input.namedItem('kind').value==='2';
    status.textContent='准备模拟';
  }
  fields.oninput=changed;
  fields.onchange=changed;
  form.onsubmit=e=>{
    e.preventDefault();clear();
    settings=Object.fromEntries([...new FormData(form)].map(([k,v])=>[k,Number(v)]));
    settings.wind??=0;settings.seed??=1;
    fields.disabled=true;status.textContent='正在烘焙…';
    worker.postMessage({settings,height:model.height,mesh:initialized?null:model.mesh});
    initialized=true;
  };
  close.onclick=dispose;panel.onclose=dispose;
  play.onclick=()=>{
    if(raf!=null){pause();return;}
    start=null;play.textContent='暂停';raf=requestAnimationFrame(tick);
  };
  seek.oninput=()=>{pause();show(Number(seek.value)-1);};
  save.onclick=()=>{
    pause();
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([exportCache(points,settings,model)],{type:'application/zip'}));
    a.download='Arachne-simulation.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  };
  document.body.append(panel);changed();panel.show();
  clock=setInterval(()=>{if(!host.valid())dispose();},300);
  signal.addEventListener('abort',dispose,{once:true});
  window.addEventListener('arachne-extensions',dispose,{once:true});
}
