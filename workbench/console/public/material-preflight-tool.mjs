import * as THREE from 'three';
import {componentSurface,protectionAction} from './material-components.mjs';
import {activeExtension} from './extension-center.mjs';
import {componentStats,layerFootprint,preflightPlan,qualityRisk,riskParts} from './material-preflight.mjs';

// One transient draw call. Class is constant per triangle; coverage is sampled
// at the fragment UV, so a decal need not cover any vertex on a large plate.
function coverageOverlay(view,{rows,labels}){
  const geometry=new THREE.BufferGeometry();
  const data=new Float32Array(rows.buffer),verts=new THREE.InterleavedBuffer(new Float32Array(labels.length*15),5);
  const flags=new THREE.BufferAttribute(new Uint8Array(labels.length*3),1);
  for(let i=0;i<labels.length;i++)for(let j=0;j<15;j++)verts.array[i*15+j]=data[i*16+j+1];
  geometry.setAttribute('position',new THREE.InterleavedBufferAttribute(verts,3,0));
  geometry.setAttribute('uv',new THREE.InterleavedBufferAttribute(verts,2,3));
  geometry.setAttribute('risk',flags);
  const folds=new THREE.BufferAttribute(new Uint8Array(labels.length*3),1);
  geometry.setAttribute('fold',folds);
  const uniforms={coverage:{value:null},issuesOnly:{value:false}};
  const material=new THREE.ShaderMaterial({
    uniforms,side:THREE.DoubleSide,transparent:true,depthWrite:false,toneMapped:false,
    polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,
    vertexShader:`
      attribute float risk;
      attribute float fold;
      varying vec3 edge;
      varying float state;
      varying vec2 st;
      void main(){
        st=uv; state=risk;
        edge=vec3(0.);
        edge[gl_VertexID%3]=1.;
        edge=max(edge,1.-mod(floor(fold/vec3(1.,2.,4.)),2.));
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      uniform sampler2D coverage;
      uniform bool issuesOnly;
      varying vec3 edge;
      varying float state;
      varying vec2 st;
      void main(){
        float sampleFlag=texture2D(coverage,st).r*255.;
        bool groove=any(lessThan(edge,3.*fwidth(edge)));
        bool sharedInk=sampleFlag>2.5;
        bool blocked=state>3.5||(sampleFlag>1.5&&!sharedInk);
        if(state<.5||(!blocked&&!sharedInk&&(sampleFlag<.5||(issuesOnly&&state<1.5&&!groove)))) discard;
        vec3 color=blocked?vec3(.90,.038,.065):groove?vec3(.56,.06,1.):sharedInk?vec3(.025,.56,1.):state>2.5?vec3(1.,.19,.01):
          state>1.5?vec3(1.,.73,.015):vec3(.018,.72,.32);
        gl_FragColor=vec4(color,(blocked||sharedInk||groove||state>1.5) ? .85 : .56);
        #include <colorspace_fragment>
      }`
  });
  const mesh=new THREE.Mesh(geometry,material);
  mesh.visible=false;mesh.raycast=()=>{};mesh.renderOrder=999;
  view.scene.add(mesh);
  return {
    load(pixels,side,creases){
      for(let i=0;i<creases.length;i++)folds.array.fill(creases[i],i*3,i*3+3);
      folds.needsUpdate=true;
      const map=new THREE.DataTexture(pixels,side,side,THREE.RedFormat);
      map.needsUpdate=true;
      uniforms.coverage.value?.dispose();uniforms.coverage.value=map;mesh.visible=true;
    },
    paint(metrics,line,protectedKeys,risks,only,hidden){
      uniforms.issuesOnly.value=only;
      let low=0;
      for(let i=0;i<labels.length;i++){
        const key=labels[i],warn=qualityRisk(metrics[4*i],metrics[4*i+1],line);
        const flag=hidden.has(key)?0:protectedKeys.has(key)?4:risks.has(key)?3:warn?2:1;
        flags.array.fill(flag,3*i,3*i+3);
        if(flag&&flag!==4&&warn&&metrics[4*i+2])low++;
      }
      flags.needsUpdate=true;view.request();return low;
    },
    dispose(){
      view.scene.remove(mesh);geometry.dispose();material.dispose();uniforms.coverage.value?.dispose();view.request();
    }
  };
}

export function preflightTool({view,project,layer,root,tools,status,apply,signal,blocked}){
  const plan=preflightPlan(project,layer),model=componentSurface(view.surfaces);
  const selected=new Set(),protectedKeys=new Set(),action=protectionAction(model,layer,status,apply);
  const hidden=new Set();
  for(const range of model.ranges){
    const {mesh}=range;
    for(let node=mesh;node;node=node.parent){
      if(node.visible&&(node!==mesh||mesh.layers.test(view.getCamera().layers)))continue;
      for(let i=0;i<range.length;i++)hidden.add(model.labels[range.offset+i]);
      break;
    }
  }
  const span=view.bounds.getSize(new THREE.Vector3()).length();
  const geometry=layer.geometryMask;
  if(geometry?.enabled){
    const ids=new Set(geometry.objects);
    for(const [key,part] of model.parts)if(ids.has(part.id)===!!geometry.exclude)protectedKeys.add(key);
  }
  const worker=new Worker(new URL('./material-preflight-worker.mjs',import.meta.url),{type:'module'});
  const overlay=coverageOverlay(view,model);
  root.classList.add('material-preflight');
  tools.innerHTML=`<label>最细线宽 <input type="number" aria-label="最细线宽 (mm)" value="5" min="0.1" max="1000" step="any"> mm</label>
    <button type="button" aria-pressed="false">只看风险</button>
    <button type="button" disabled>选中疑似件</button><button type="button" disabled>清空</button>`;
  const line=tools.querySelector('input'),[only,pick,clear]=tools.querySelectorAll('button');
  const legend=document.createElement('div');
  legend.className='preflight-legend';
  legend.innerHTML=`<span>覆盖</span><span>拉伸 / 欠采样</span><span>疑似误涂</span><span>保护</span><span>跨凹边</span><span>共享覆盖</span><small></small>`;
  root.append(legend);
  const info=legend.querySelector('small');
  const hint=blocked?'只读 · '+blocked:'点击零件切换保护 · Esc 取消';
  let help=plan.output.join(' × ')+' · '+hint;
  info.textContent=help;
  line.title='估算最弱方向，线宽不足 2 像素或拉伸达到 2 倍时标黄';
  pick.title='批量选择跳过有共享覆盖的零件。可单独点选，确认排除后才添加蒙版。';
  apply.disabled=true;apply.textContent='排除所选';
  if(blocked)apply.hidden=pick.hidden=clear.hidden=true;
  status.value='正在检查覆盖…';
  let metrics,stats,risks=new Map(),batch=[],sharedCount=0,final=false,failed=false,inspect,hoverFrame,creases;
  function refresh(){
    if(!metrics||failed)return;
    const mm=line.validity.valid&&line.valueAsNumber>0?line.valueAsNumber:5;
    const low=overlay.paint(metrics,mm,new Set([...protectedKeys,...selected]),risks,only.getAttribute('aria-pressed')==='true',hidden);
    clear.disabled=!selected.size;
    pick.disabled=!final||!batch.length;
    apply.disabled=!!blocked||!final||!selected.size;
    action.reset();apply.textContent='排除所选';
    status.value=final?'采样 4K · '+risks.size+' 个疑似件 · '+low+' 个风险面'+(sharedCount?' · 共享覆盖 '+sharedCount+' 件':'')+(blocked?' · 只读':' · 已选 '+selected.size):'快速预览 · 正在复核 4K…';
  }
  only.onclick=()=>{only.setAttribute('aria-pressed',String(only.getAttribute('aria-pressed')!=='true'));refresh();};
  line.oninput=refresh;
  pick.onclick=()=>{for(const key of batch)selected.add(key);refresh();};
  clear.onclick=()=>{selected.clear();refresh();};
  function fail(error){
    if(signal.aborted)return;
    failed=true;worker.terminate();
    pick.disabled=clear.disabled=apply.disabled=true;
    status.value=(metrics?'仅快速预览 · ':'')+(error.message||'无法完成图层预检');
  }
  async function request(side){
    const pixels=await layerFootprint(plan,side,signal);
    if(signal.aborted||failed)return;
    worker.postMessage({plan,side,pixels,rows:metrics?undefined:model.rows},[pixels.buffer]);
  }
  worker.onerror=fail;
  worker.onmessage=({data})=>{
    if(signal.aborted||failed)return;
    if(data.error)return fail(Error(data.error));
    metrics=data.metrics;creases=data.creases;final=data.side===4096;
    overlay.load(data.pixels,data.side,creases);
    if(final){
      worker.terminate();
      stats=componentStats(model,metrics,data.shared);
      risks=riskParts(stats,span,inspect);
      for(const key of protectedKeys)risks.delete(key);
      for(const key of hidden)risks.delete(key);
      for(const [key,p] of stats)if(p.shared&&!hidden.has(key)&&!protectedKeys.has(key))sharedCount++;
      batch=[...risks.keys()].filter(key=>!stats.get(key).shared);
    }
    refresh();
    if(!final)request(4096).catch(fail);
  };
  async function start(){
    if(activeExtension('wt-assist')){
      const plugin=await import('./wt-assist-core.mjs').catch(()=>null);
      if(activeExtension('wt-assist')){
        inspect=plugin?.hardwareCandidate;
        const target=plugin?.sourceExportSize(view.textureSource);
        if(target){
          plan.output=target;
          info.textContent=help='插件默认输出 '+target.join(' × ')+' · '+hint;
        }
      }
    }
    if(!signal.aborted)await request(512);
  }
  start().catch(fail);
  return {
    hover(e){
      if(!final||hoverFrame)return;
      hoverFrame=requestAnimationFrame(()=>{
        hoverFrame=null;
        const i=model.face(view.pick(e.clientX,e.clientY)),key=model.labels[i];
        if(key==null){info.textContent=help;return;}
        const p=stats.get(key),density=metrics[4*i],ratio=metrics[4*i+1];
        const label=selected.has(key)||protectedKeys.has(key)?'保护':risks.get(key)||view.objects.get(p.id);
        const percent=p.total?(100*p.hit/p.total).toFixed(1)+'%':'无采样';
        info.textContent=label+(p.shared?' · 含共享覆盖':'')+(creases[i]?' · 跨凹边':'')+' · 覆盖 '+percent+' · '+Math.round(density)+' px/m · 拉伸 '+ratio.toFixed(1)+'×';
      });
    },
    down(e){
      if(!final||failed||blocked)return;
      const key=model.pick(view.pick(e.clientX,e.clientY));
      if(key==null||protectedKeys.has(key))return;
      if(!selected.delete(key))selected.add(key);
      refresh();
    },
    prepare:()=>action.prepare(selected),
    dispose(){
      cancelAnimationFrame(hoverFrame);worker.terminate();overlay.dispose();
    }
  };
}
