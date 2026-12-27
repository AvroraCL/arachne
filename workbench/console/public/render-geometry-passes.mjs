// Pixel-centre geometry passes. Reuse the path tracer's world-space BVH for
// hard light visibility without tracing a second beauty or quantizing IDs.
import * as T from 'three';
import {BVHShaderGLSL} from 'three-mesh-bvh';
import {processRenderOutput} from './uv-selection-geometry.mjs';
import {checkRenderedFrame} from './render-validation.mjs';

// As in the path tracer each material map selects its own UV channel. Bind
// the actual geometry attributes (also normalized/interleaved buffer views).
const vertexShader=(mask,base)=>`
${[...new Set([mask,base])].filter(key=>key!=='uv').map(key=>'in vec2 '+key+';').join('\n')}
uniform mat3 maskUV,baseUV;
out vec3 worldPoint;
out vec3 worldNormal;
out vec2 maskCoord,baseCoord;
out float vertexAlpha;
void main(){
  worldPoint=(modelMatrix*vec4(position,1.)).xyz;
  worldNormal=transpose(mat3(viewMatrix))*normalMatrix*normal;
  maskCoord=(maskUV*vec3(${mask},1.)).xy;
  baseCoord=(baseUV*vec3(${base},1.)).xy;
  #ifdef USE_COLOR_ALPHA
    vertexAlpha=color.a;
  #else
    vertexAlpha=1.;
  #endif
  gl_Position=projectionMatrix*viewMatrix*vec4(worldPoint,1.);
}`;
const fragmentShader=`
precision highp usampler2D;
precision highp isampler2D;
${BVHShaderGLSL.common_functions}
${BVHShaderGLSL.bvh_struct_definitions}
${BVHShaderGLSL.bvh_ray_functions}
uniform BVH bvh;
uniform vec4 lightSource;
uniform vec2 ids;
uniform float bias;
uniform sampler2D maskMap;
uniform sampler2D baseMap;
uniform vec4 coverage;
uniform float cutoff,facing;
in float vertexAlpha;
in vec2 maskCoord,baseCoord;
in vec3 worldNormal;
in vec3 worldPoint;
layout(location=0) out vec4 geometryData;
layout(location=1) out vec4 maskData;
void main(){
  if(gl_FrontFacing ? facing<0. : facing>0.)discard;
  float alpha=coverage.x;
  if(coverage.y>0.)alpha*=texture(maskMap,maskCoord).g;
  if(coverage.z>0.)alpha*=texture(baseMap,baseCoord).a;
  if(coverage.w>0.)alpha*=vertexAlpha;
  if(alpha<cutoff)discard;
  vec3 normal=normalize(worldNormal)*(gl_FrontFacing?1.:-1.);
  geometryData=vec4(normal,-(viewMatrix*vec4(worldPoint,1.)).z);
  float shadow=0.;
  if(lightSource.w>=0.){
    vec3 delta=lightSource.xyz-worldPoint*lightSource.w;
    vec3 ray=normalize(delta);
    uvec4 face=uvec4(0);vec3 fn=vec3(0.),bary=vec3(0.);
    float side=0.,distanceHit=0.;
    if(dot(normal,ray)>0. && bvhIntersectFirstHit(bvh,worldPoint+normal*bias,ray,face,fn,bary,side,distanceHit))
       shadow=float(lightSource.w==0.||distanceHit<length(delta)-bias);
  }
  maskData=vec4(ids,shadow,1.);
}`;

import {bandStrips} from './render-bands.mjs';
export async function downloadGeometryPasses(renderer,engine,scene,camera,region,radius,band){
  const state=band?.state??{};
  const frame=engine._pathTracer._primaryTarget;
  const {output,left,strips}=processRenderOutput({action:'exrStrips',frame:[band?.width??frame.width,band?.height??frame.height],region});
  const light=scene.children.find(l=>l.isLight&&l.visible&&l.intensity>0);
  const lightSource=new T.Vector4(0,0,0,-1);
  if(light){
    const p=light.position.clone();
    if(light.isDirectionalLight)p.sub(light.target.position).normalize();
    lightSource.set(p.x,p.y,p.z,light.isDirectionalLight?0:1);
  }
  const labels=state.labels??={objects:{},materials:{},shadowLight:light?.name??null};
  const materials=state.materials??=new Map();
  const uniforms={bvh:{value:engine._pathTracer.material.bvh},lightSource:{value:lightSource},
    ids:{value:new T.Vector2()},bias:{value:Math.max(1e-6,radius*1e-4)},coverage:{value:new T.Vector4()},
    cutoff:{value:0},facing:{value:0},maskUV:{value:new T.Matrix3()},baseUV:{value:new T.Matrix3()},
    maskMap:{value:null},baseMap:{value:null}};
  const shaders=new Map();
  const cutoffOf=mat=>mat.alphaTest||(mat.transparent ? .5 : 0);
  const uv=map=>Number.isInteger(map?.channel)&&map.channel>0?'uv'+map.channel:'uv';
  function shaderFor(mat){
    const cutoff=cutoffOf(mat),mask=uv(cutoff&&mat.alphaMap),base=uv(cutoff&&mat.map);
    const key=mask+':'+base;
    if(!shaders.has(key))shaders.set(key,new T.ShaderMaterial({
      glslVersion:T.GLSL3,vertexShader:vertexShader(mask,base),fragmentShader,uniforms,
      vertexColors:true,side:T.DoubleSide,blending:T.NoBlending
    }));
    return shaders.get(key);
  }
  const target=new T.WebGLRenderTarget(frame.width,frame.height,{count:2,type:T.FloatType,minFilter:T.NearestFilter,magFilter:T.NearestFilter});
  const layer=new T.Scene(),previous=renderer.getRenderTarget(),clear=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha();
  const oldError=renderer.debug.onShaderError;
  try{
    renderer.debug.onShaderError=(gl,program,vs,fs)=>{throw Error('多层渲染着色器失败 '+gl.getShaderInfoLog(fs)+gl.getShaderInfoLog(vs));};
    scene.updateMatrixWorld(true);
    scene.traverseVisible(node=>{
      if(!node.isMesh)return;
      if(node.isInstancedMesh||node.isSkinnedMesh)throw Error('请先将实例或骨骼烘焙为网格');
      const ref=node.userData.passObject,objectId=ref?ref.index+1:0;
      if(ref)labels.objects[objectId]=ref.name;
      const mesh=new T.Mesh(node.geometry,Array.isArray(node.material)?node.material.map(shaderFor):shaderFor(node.material));
      mesh.matrixAutoUpdate=false;mesh.matrix.copy(node.matrixWorld);
      mesh.onBeforeRender=(_r,_s,_c,_g,shader,group)=>{
        const mat=Array.isArray(node.material)?node.material[group.materialIndex]:node.material;
        const name=mat.userData.sourceMaterial||mat.name||'默认材质';
        if(!materials.has(name))materials.set(name,materials.size+1);
        const id=materials.get(name);
        if(ref)labels.materials[id]=name;
        uniforms.ids.value.set(objectId,ref?id:0);
        // The tracer needs both entry and exit faces for solid transmission.
        const solid=mat.transmission>0&&(mat.thickness>0||Number.isFinite(mat.attenuationDistance));
        uniforms.facing.value=solid||mat.side===T.DoubleSide?0:mat.side===T.BackSide?-1:1;
        // Match the tracer's green-channel alpha map. For blended
        // surfaces keep a deterministic halfway cutoff for the hard IDs.
        const cutoff=cutoffOf(mat);
        const mask=cutoff&&mat.alphaMap||null,base=cutoff&&mat.map||null;
        if(mask?.matrixAutoUpdate)mask.updateMatrix();
        if(base?.matrixAutoUpdate)base.updateMatrix();
        if(mask)uniforms.maskUV.value.copy(mask.matrix);
        if(base)uniforms.baseUV.value.copy(base.matrix);
        uniforms.cutoff.value=cutoff;
        uniforms.coverage.value.set(mat.opacity,+!!mask,+!!base,+!!mat.vertexColors);
        uniforms.baseMap.value=base;
        uniforms.maskMap.value=mask;
        shader.uniformsNeedUpdate=true;
      };
      layer.add(mesh);
    });
    renderer.setClearColor(0,0);renderer.setRenderTarget(target);renderer.clear();
    renderer.render(layer,camera);checkRenderedFrame(renderer);
    const chunks=state.geometry??=[];
    // Use the beauty's crop plan, reversing WebGL rows only within each strip.
    for(const {first,rows,read,top} of bandStrips(strips,band)){
      const data=new Float32Array(rows*output[0]*8);
      if(read){
        const count=read[2]*4,pixels=new Float32Array(count*read[3]);
        for(let attachment=0;attachment<2;attachment++){
          await renderer.readRenderTargetPixelsAsync(target,...read,pixels,undefined,attachment);
          for(let i=0;i<read[3];i++){
            const row=top-first+read[3]-1-i;
            data.set(pixels.subarray(i*count,(i+1)*count),((row*2+attachment)*output[0]+left)*4);
          }
        }
      }
      chunks.push(new Blob([data]));
    }
    if(band&&!band.last)return;
    const metadata=new TextEncoder().encode(JSON.stringify(labels));
    chunks.unshift(new Uint32Array([metadata.length]),metadata);
    const anchor=document.createElement('a');
    anchor.href=URL.createObjectURL(new Blob(chunks,{type:'application/octet-stream'}));
    anchor.download='geometry.bin';anchor.click();
  }finally{
    renderer.debug.onShaderError=oldError;renderer.setRenderTarget(previous);renderer.setClearColor(clear,alpha);
    for(const shader of shaders.values())shader.dispose();
    target.dispose();
  }
}
