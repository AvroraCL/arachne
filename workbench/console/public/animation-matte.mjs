// Replay each sampled pose with a float ID pass. Read the previous depth
// from a different target so overlapping alpha surfaces can both contribute.
import * as T from 'three';
import {createMatteFrame} from './uv-selection-geometry.mjs';
import {applyProjectLens} from './path-trace-camera.mjs';
import {checkRenderedFrame} from './render-validation.mjs';

const vertexShader=`
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
varying vec4 coords;
#ifdef USE_COLOR_ALPHA
  varying float vertexAlpha;
#endif
void main(){
  coords=vec4(MATTE_BASE_UV,MATTE_MASK_UV);
  #ifdef USE_COLOR_ALPHA
    vertexAlpha=color.a;
  #endif
  #include <skinbase_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
}`;
const fragmentShader=`
#include <common>
#include <alphahash_pars_fragment>
uniform vec2 ids;
uniform sampler2D base,mask,previous;
uniform mat3 baseUV,maskUV;
uniform bool peel,hasBase,hasMask,blend;
uniform float opacity,cutoff;
varying vec4 coords;
#ifdef USE_COLOR_ALPHA
  varying float vertexAlpha;
#endif
void main(){
  if(peel){
    vec4 front=texelFetch(previous,ivec2(gl_FragCoord.xy),0);
    if(front.b<=0.||front.b>=1.||gl_FragCoord.z<=front.a)discard;
  }
  float a=opacity;
  #ifdef USE_COLOR_ALPHA
    a*=vertexAlpha;
  #endif
  if(hasBase)a*=texture2D(base,(baseUV*vec3(coords.xy,1.)).xy).a;
  if(hasMask)a*=texture2D(mask,(maskUV*vec3(coords.zw,1.)).xy).g;
  if(a<cutoff||a<=0.)discard;
  #ifdef USE_ALPHAHASH
    if(a<getAlphaHashThreshold(vPosition))discard;
  #endif
  gl_FragColor=vec4(ids,blend?clamp(a,0.,1.):1.,gl_FragCoord.z);
}`;

function sampleCamera(camera,optics,target,i,n,w,h){
  const copy=camera.clone(false);
  const phase=(i+.5)*2.399963229728653;
  const radius=Math.sqrt((i+.5)/n);
  const m=copy.projectionMatrix.elements;
  if(copy.isPerspectiveCamera){
    if(optics?.enabled){
      applyProjectLens(copy,optics,target);
      const {apertureBlades:b,anamorphicRatio:r,focusDistance}=copy;
      const edge=b>=3?Math.cos(Math.PI/b)/Math.cos(phase%(2*Math.PI/b)-Math.PI/b):1;
      const size=copy.getFocalLength()/copy.fStop*.0005*radius*edge;
      const dx=Math.cos(phase+copy.apertureRotation)*size*Math.min(1,r);
      const dy=Math.sin(phase+copy.apertureRotation)*size*Math.min(1,1/r);
      copy.translateX(dx);copy.translateY(dy);
      m[8]-=m[0]*dx/focusDistance;m[9]-=m[5]*dy/focusDistance;
    }
  }
  const j=copy.isPerspectiveCamera?8:12;
  m[j]+=2*((i+.5)/n-.5)/w;
  m[j+1]+=2*(((i*3)%n+.5)/n-.5)/h;
  copy.projectionMatrixInverse.copy(copy.projectionMatrix).invert();
  copy.updateMatrixWorld();
  return copy;
}

export function createMattePass(renderer,width,height){
  if(!renderer.extensions.has('EXT_color_buffer_float'))throw Error('此设备不支持浮点遮罩');
  const targets=[0,1].map(()=>new T.WebGLRenderTarget(width,height,{
    type:T.FloatType,minFilter:T.NearestFilter,magFilter:T.NearestFilter
  }));
  const pixels=new Float32Array(width*height*4);
  const labels={objects:{},materials:{}},objects=new Map(),materials=new Map(),names=new Set();
  const id=(map,key,name,table)=>{
    if(!map.has(key)){
      const index=map.size+1;
      map.set(key,index);
      let label=name;
      if(map===objects){
        while(names.has(label))label+=' #'+index;
        names.add(label);
      }
      table[index]=label;
    }
    return map.get(key);
  };
  const uniforms=Object.fromEntries(['ids','base','mask','opacity','cutoff','hasBase','hasMask','blend','peel','previous',
    'baseUV','maskUV'].map(key=>[key,{value:null}]));
  const shaders=new Map(),channels=['uv','uv1','uv2','uv3'];
  const usesAlpha=mat=>!!(mat.transparent||mat.alphaTest>0||mat.alphaHash);
  function proxy(mat){
    // Base alpha and the opacity mask may sample different UV sets.
    const channel=tex=>usesAlpha(mat)&&channels[tex?.channel]||'uv';
    const base=channel(mat.map),mask=channel(mat.alphaMap);
    const vertexColors=usesAlpha(mat)&&mat.vertexColors;
    const key=mat.side+'/'+base+'/'+mask+'/'+vertexColors+'/'+mat.alphaHash;
    if(!shaders.has(key)){
      const defines={MATTE_BASE_UV:base,MATTE_MASK_UV:mask};
      for(const uv of [base,mask])if(uv!=='uv')defines['USE_'+uv.toUpperCase()]=true;
      shaders.set(key,new T.ShaderMaterial({
        vertexShader,fragmentShader,defines,uniforms,vertexColors,alphaHash:mat.alphaHash,blending:T.NoBlending,side:mat.side
      }));
    }
    return shaders.get(key);
  }
  let frame;
  return {
    draw(root,camera,project,poseIndex,poseCount){
      frame??=createMatteFrame(width,height);
      const clear=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha();
      const previous=renderer.getRenderTarget(),restore=[];
      try{
        root.traverseVisible(node=>{
          if(!node.isMesh){
            if(node.isLine||node.isPoints||node.isSprite){restore.push(()=>node.visible=true);node.visible=false;}
            return;
          }
          const original=node.material,before=node.onBeforeRender;
          const data=node.userData;
          const name=data.modelingLabel||node.name||node.parent?.name||'Mesh';
          const object=id(objects,data.modelingObject??node.uuid,name,labels.objects);
          restore.push(()=>{node.material=original;node.onBeforeRender=before;});
          node.material=Array.isArray(original)?original.map(proxy):proxy(original);
          node.onBeforeRender=(_r,_s,_c,_g,shader,group)=>{
            const mat=Array.isArray(original)?original[group.materialIndex]:original;
            const label=mat.userData.sourceMaterial||mat.name||'默认材质';
            const material=id(materials,label,label,labels.materials);
            uniforms.ids.value=new T.Vector2(object,material);
            // Opaque materials ignore texture alpha unless testing or hashing is enabled.
            const alpha=usesAlpha(mat);
            uniforms.opacity.value=mat.visible?(alpha?mat.opacity:1):0;
            uniforms.cutoff.value=mat.alphaTest||0;
            uniforms.blend.value=!!mat.transparent;
            for(const [key,tex,flag] of [['base',mat.map,'hasBase'],['mask',mat.alphaMap,'hasMask']]){
              if(tex?.matrixAutoUpdate)tex.updateMatrix();
              uniforms[key].value=tex??null;uniforms[flag].value=alpha&&!!tex;
              uniforms[key+'UV'].value=tex?.matrix??new T.Matrix3();
            }
            shader.uniformsNeedUpdate=true;
          };
        });
        renderer.setClearColor(0,0);
        const samples=Math.max(4,poseCount);
        for(let i=poseIndex;i<samples;i+=poseCount){
          const cam=sampleCamera(camera,project.optics,project.focusTarget,i,samples,width,height);
          for(let layer=0;layer<8;layer++){
            const output=targets[layer%2];
            uniforms.peel.value=layer>0;
            uniforms.previous.value=layer?targets[1-layer%2].texture:null;
            renderer.setRenderTarget(output);renderer.clear();
            renderer.render(root,cam);checkRenderedFrame(renderer);
            renderer.readRenderTargetPixels(output,0,0,width,height,pixels);
            if(!frame.sample(pixels,layer===0?1/samples:0))break;
          }
        }
      }finally{
        for(const undo of restore)undo();
        renderer.setRenderTarget(previous);renderer.setClearColor(clear,alpha);
      }
    },
    finish(){
      try{return frame.encode(labels);}
      finally{frame.dispose();frame=null;}
    },
    dispose(){frame?.dispose();for(const s of shaders.values())s.dispose();for(const t of targets)t.dispose();}
  };
}
