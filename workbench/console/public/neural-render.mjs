// Official, opt-in AEP module. Borrow the existing OIDN pass and its guides.
// A positive log-depth pair fits in 24 bits. Store its bits verbatim in
// disjoint normal float ranges for the 32 selected slots; negative = ocean.
// The stock temporal pass decodes the exact pair and keeps its own history.
import * as T from 'three';
import {FullScreenQuad} from 'three/addons/postprocessing/Pass.js';

export function checkScope(options){
  const {materials,water,detail,stability}=options;
  if(!Array.isArray(materials)||materials.length>32||materials.some(m=>typeof m!=='string'||!m.trim())||
    new Set(materials).size!==materials.length||typeof water!=='boolean'||(!water&&!materials.length))
    throw Error('请勾选海面或选择 1 至 32 个不同材质');
  const {relief=[],reliefStrength=70,waves=0}=options;
  if(!Array.isArray(relief)||new Set(relief).size!==relief.length||relief.some(name=>!materials.includes(name)))
    throw Error('表面起伏只适用于已选材质且不能重复');
  if(waves&&!water)throw Error('请先选择海面');
  if(![detail,stability,reliefStrength,waves].every(n=>Number.isInteger(n)&&n>=0&&n<=100))throw Error('神经重建强度应在 0 至 100 之间');
}

function attach(engine,names){
  const shader=engine._pathTracer.material;
  const signal='recordMotion(pt,oldPt,false);';
  if(!shader.fragmentShader.includes(signal))throw Error('神经重建需要运动与深度通道');
  // In three-gpu-pathtracer 0.0.24 the last alphaMap UV row uses
  // RGB only. Reuse its padding: full scenes already use all 16 samplers.
  if(shader.defines.MATERIAL_PIXELS!==47)throw Error('神经重建与当前材质表不兼容');
  shader.fragmentShader=shader.fragmentShader.replace(signal,signal+`
    uint slot=uint(texelFetch1D(materials,materialIndex*47u+46u).w);
    if(slot>0u && velocityDepth.z>0.) {
      velocityDepth.z=uintBitsToFloat(0x4c000000u+((slot-1u)<<24u)+uint(velocityDepth.z));
    }`);
  return ()=>{
    const table=shader.materials;
    const data=table.image.data;
    let dirty=false;
    engine._materials.forEach((m,i)=>{
      const at=(i+1)*47*4-1;
      const id=names.indexOf(m.userData.sourceMaterial||m.name)+1;
      if(data[at]!==id){data[at]=id;dirty=true;}
    });
    if(dirty)table.needsUpdate=true;
  };
}

export async function createNeuralRender(engine,width,height,options){
  checkScope(options);
  const res=await fetch('/neural-render.wasm',{cache:'no-store'});
  if(!res.ok)throw Error('请先安装并启用神经重建与材质细节插件');
  const {instance:{exports:kernel}}=await WebAssembly.instantiate(await res.arrayBuffer());
  if(!kernel.init(width,height))throw Error('神经重建尺寸超出范围');
  const {relief=[],reliefStrength=70,waves=0}=options;
  const mask=relief.reduce((bits,name)=>bits|(1<<options.materials.indexOf(name)),0);
  kernel.set_relief(mask,reliefStrength,waves);
  const pixels=width*height*4;
  const floats=i=>new Float32Array(kernel.memory.buffer,kernel.buffer(i),pixels);
  const bytes=i=>new Uint8Array(kernel.memory.buffer,kernel.buffer(i),pixels);
  const sync=attach(engine,options.materials);
  const layer=new T.DataTexture(null,width,height,T.RGBAFormat,T.FloatType);
  const dest=new T.WebGLRenderTarget(width,height,{depthBuffer:false,type:T.HalfFloatType,
    minFilter:T.NearestFilter,magFilter:T.NearestFilter});
  const uniforms={baseMap:{value:null},detailMap:{value:layer}};
  const quad=new FullScreenQuad(new T.ShaderMaterial({uniforms,depthTest:false,depthWrite:false,
    blending:T.NoBlending,toneMapped:false,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`uniform sampler2D baseMap,detailMap;
    void main(){
      ivec2 p=ivec2(gl_FragCoord.xy);
      vec4 d=texelFetch(detailMap,p,0);
      gl_FragColor=d.a>0.?d:texelFetch(baseMap,p,0);
    }`}));
  let affected=0,resets=0,frames=0;
  return {
    sync,
    read(renderer,target){
      if(target.width!==width||target.height!==height||target.textures.length!==4)throw Error('神经重建需要原生尺寸与材质辅助通道');
      return renderer.readRenderTargetPixelsAsync(target,0,0,width,height,floats(1),undefined,3);
    },
    render(renderer,base,inputs,filtered,reset){
      floats(0).set(filtered);
      bytes(2).set(inputs.normal.data);bytes(3).set(inputs.albedo.data);
      const count=kernel.reconstruct(reset,options.water,options.stability,options.detail);
      if(reset)resets++;
      frames++;affected+=count;
      if(!count||(!options.stability&&!options.detail&&!waves&&!(mask&&reliefStrength)))return base;
      // Wasm allocations can grow memory. Never cache views across a call.
      layer.image.data=floats(0);layer.needsUpdate=true;
      uniforms.baseMap.value=base;
      const old=renderer.getRenderTarget();
      try{renderer.setRenderTarget(dest);quad.render(renderer);return dest.texture;}
      finally{renderer.setRenderTarget(old);}
    },
    report(){return {...options,frames,resets,affectedPixels:affected};},
    dispose(){dest.dispose();layer.dispose();quad.material.dispose();quad.dispose();}
  };
}

// Mounted only for the active official plugin. Rebuild the list from the
// current viewport whenever the exporter opens, never from a saved project.
export function controls({el,num,field,body,session,update}){
  const root=el('div','motion-neural');
  const enable=el('input');enable.type='checkbox';enable.setAttribute('aria-label','神经重建');
  field(root,'神经重建',enable);
  const panel=el('div'),list=el('div','motion-neural-list');
  const summary=el('span','motion-tip');
  const options=[];
  function add(label,water){
    const row=el('label'),box=el('input');
    box.type='checkbox';box.onchange=update;
    row.append(box,el('span','',label));
    const line=el('div','motion-neural-slot');
    line.append(row);
    let relief;
    if(!water){
      const extra=el('label');
      relief=el('input');relief.type='checkbox';
      relief.setAttribute('aria-label',label+' 表面起伏');
      relief.onchange=()=>{if(relief.checked)box.checked=true;update();};
      box.onchange=()=>{if(!box.checked)relief.checked=false;update();};
      extra.append(relief,el('span','','起伏'));
      extra.title='在这个材质上增强明暗和纹理，适合暗色金属。与角色或标识共用贴图时请谨慎开启。';
      line.append(extra);
    }
    list.append(line);options.push({label,water,box,relief});
  }
  if(session.document.paint.renderLighting?.world?.ocean)add('海面',true);
  let timer,ready=false;
  // Switching workspaces replaces the viewport. It can finish loading after
  // this dialog has opened. Preserve the user's selections as slots arrive.
  function readSlots(){
    const view=session.getView();
    if(view){
      for(const name of view.animationMaterials())add(name,false);
      ready=true;
      return true;
    }
    timer=setTimeout(()=>{
      if(root.closest('dialog')?.open&&readSlots())update();
    },200);
    return false;
  }
  readSlots();
  const detail=field(panel,'材质细节 %',num('材质细节',35,0,100,1,update));
  const stability=field(panel,'时序稳定 %',num('时序稳定',65,0,100,1,update));
  panel.append(summary,list);
  const strength=field(panel,'表面起伏 %',num('表面起伏',70,0,100,1,update));
  const waves=field(panel,'海浪层次 %',num('海浪层次',0,0,100,1,update));
  waves.title='增强浪峰、泡沫和反光对比，0 为关闭';
  panel.append(el('small','motion-tip','未选材质保留原效果。起伏适合暗色金属，建议先试渲染检查涂装。'));
  enable.onchange=update;
  root.append(panel);body.insertBefore(root,body.querySelector('output'));
  return {
    sync(available){
      root.hidden=!available;panel.hidden=!enable.checked;
      strength.parentNode.hidden=!options.some(o=>o.relief?.checked);
      waves.parentNode.hidden=!options.some(o=>o.water&&o.box.checked);
      summary.textContent='处理范围　'+options.filter(o=>o.box.checked).length+' / '+options.length;
      return available&&enable.checked;
    },
    value(){
      if(!ready)throw Error('请等待三维视口载入材质');
      const selected=options.filter(o=>o.box.checked);
      const cfg={materials:selected.filter(o=>!o.water).map(o=>o.label),water:selected.some(o=>o.water),
        detail:Number(detail.value),stability:Number(stability.value)};
      const relief=selected.filter(o=>o.relief?.checked).map(o=>o.label);
      if(relief.length)Object.assign(cfg,{relief,reliefStrength:Number(strength.value)});
      if(cfg.water)cfg.waves=Number(waves.value);
      checkScope(cfg);
      return cfg;
    },
    busy(on){for(const n of root.querySelectorAll('input'))n.disabled=on;},
    dispose(){clearTimeout(timer);root.remove();}
  };
}
