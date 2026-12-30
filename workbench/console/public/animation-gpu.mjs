import {Box3,BufferAttribute,BufferGeometry,GLBufferAttribute,Matrix4,Sphere,Vector3} from 'three';
import {gpuSurfacePlan,capacity} from './uv-selection-geometry.mjs';
import {playbackPrograms} from './animation-gpu-shaders.mjs';

// Bone transforms, residual weights and Catmull-Clark stencils all preserve
// convex bounds. Include every local transform and the active morph envelope
// so culling and camera clipping never require GPU -> CPU readback.
function poseBounds(base,geometry,skin){
  const rest=new Box3().setFromBufferAttribute(base.attributes.position);
  const {deltas,values,matrices}=skin,extent=new Float64Array(values.length*3);
  for(let i=0;i<deltas.length;i+=5){
    const j=deltas[i+1]*3;
    for(let d=0;d<3;d++)extent[j+d]=Math.max(extent[j+d],Math.abs(deltas[i+2+d]));
  }
  const source=new Box3(),box=new Box3(),matrix=new Matrix4(),margin=new Vector3(),delta=new Vector3();
  const result=geometry.boundingBox=new Box3(),sphere=geometry.boundingSphere=new Sphere();
  return ()=>{
    margin.setScalar(0);
    for(let j=0;j<values.length;j++)margin.addScaledVector(delta.fromArray(extent,j*3),Math.abs(values[j]));
    source.copy(rest).expandByVector(margin);
    result.copy(source);
    for(let i=0;i<matrices.length;i+=18)result.union(box.copy(source).applyMatrix4(matrix.fromArray(matrices,i)));
    result.getBoundingSphere(sphere);
  };
}

function prepare(gl,programs,base,skin,mode,plan,limit,max,release){
  let bytes=0;
  function reserve(size){
    bytes+=size;
    if(bytes>limit)throw Error('GPU 预览缓存已满');
  }
  function table(data,channels=4,count=data.length/channels){
    const width=Math.min(1024,Math.max(1,count)),height=Math.max(1,Math.ceil(count/width));
    if(height>max)throw Error('GPU 预览表过大');
    reserve(width*height*channels*4);
    const texture=gl.createTexture();
    if(!texture)throw Error('GPU 预览纹理分配失败');
    release.push(()=>gl.deleteTexture(texture));
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texStorage2D(gl.TEXTURE_2D,1,channels===4?gl.RGBA32F:gl.RG32F,width,height);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    if(data){
      let pixels=data;
      if(data.length!==width*height*channels){
        pixels=new Float32Array(width*height*channels);pixels.set(data);
      }
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,height,channels===4?gl.RGBA:gl.RG,gl.FLOAT,pixels);
    }
    return {texture,width,height,count};
  }
  function target(count){
    const image=table(null,4,count),fb=gl.createFramebuffer();
    if(!fb)throw Error('GPU 预览缓冲区不可用');
    release.push(()=>gl.deleteFramebuffer(fb));
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,image.texture,0);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('GPU 浮点渲染不可用');
    return {...image,fb};
  }
  function pass({fb,width,height,count},bind,inputs,extra){
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.viewport(0,0,width,height);
    bind(inputs,width,count,extra);
    gl.drawArrays(gl.TRIANGLES,0,3);
  }
  const geometry=mode?new BufferGeometry():base.clone();
  release.push(()=>geometry.dispose());
  if(mode){
    reserve(plan.index.byteLength+plan.uv.byteLength);
    geometry.setIndex(new BufferAttribute(plan.index,1));
    if(base.attributes.uv)geometry.setAttribute('uv',new BufferAttribute(plan.uv,2));
  }
  const count=plan.vertex.length/4;
  function output(name){
    reserve(count*12);
    const buffer=gl.createBuffer();
    if(!buffer)throw Error('GPU 预览顶点缓冲区分配失败');
    release.push(()=>gl.deleteBuffer(buffer));
    gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,count*12,gl.DYNAMIC_COPY);
    gl.bindBuffer(gl.ARRAY_BUFFER,null);
    geometry.setAttribute(name,new GLBufferAttribute(buffer,gl.FLOAT,3,4,count));
    return buffer;
  }
  const position=output('position'),normal=output('normal'),bounds=poseBounds(base,geometry,skin);
  const {matrices,values}=skin,shapeBase=matrices.length/18*4;
  const palette=table(null,4,shapeBase+values.length),pixels=new Float32Array(palette.width*palette.height*4);
  const cage=target(plan.source.length/8),refined=mode===2?target(plan.range.length/2):null;
  const sources=[table(plan.source),table(plan.influence),palette];
  const stencil=refined&&[cage,table(plan.range,2),table(plan.weights,2)];
  const surface=[refined||cage,table(plan.vertex),table(plan.adjacent,2)];
  if(gl.getError()!==gl.NO_ERROR)throw Error('GPU 预览资源分配失败');
  let initialized=false;
  function update(){
    let first=pixels.length,last=-1;
    function write(index,value){
      value=Math.fround(value);
      if(pixels[index]===value)return;
      pixels[index]=value;
      first=Math.min(first,index);last=index;
    }
    for(let i=0,j=0;i<matrices.length;i+=18)for(let k=0;k<16;k++)write(j++,matrices[i+k]);
    for(let i=0;i<values.length;i++)write((shapeBase+i)*4,values[i]);
    if(initialized&&last<0)return geometry;
    const stride=palette.width*4;
    const top=initialized?Math.floor(first/stride):0;
    const end=initialized?Math.floor(last/stride)+1:palette.height;
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,palette.texture);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,top,palette.width,end-top,gl.RGBA,gl.FLOAT,pixels,top*stride);
    initialized=true;
    pass(cage,programs.skin,sources,shapeBase);
    if(refined)pass(refined,programs.refine,stencil);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    programs.normals(surface,mode?1:0);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,0,position);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,1,normal);
    gl.enable(gl.RASTERIZER_DISCARD);
    try{
      gl.beginTransformFeedback(gl.POINTS);
      try{gl.drawArrays(gl.POINTS,0,count);}finally{gl.endTransformFeedback();}
    }finally{
      gl.disable(gl.RASTERIZER_DISCARD);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,0,null);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,1,null);
    }
    bounds();
    return geometry;
  }
  return {bytes,update,geometry};
}

function surfaceMode(mesh,settings){
  const g=mesh.geometry;
  if(g.drawRange.start||g.drawRange.count<(g.index?.count??g.attributes.position.count)||
    Object.keys(g.morphAttributes).length||mesh.isSkinnedMesh)return -1;
  if(!settings)return 0;
  if(!['smooth','original'].includes(settings.mode)||g.userData.arachneFaceGroups?.length||
    mesh.material.flatShading||Array.isArray(mesh.material)||Object.keys(g.attributes).some(n=>!['position','uv','normal','tangent','_arachne_edge'].includes(n)))return -1;
  return settings.subdivision===1?2:settings.subdivision?-1:1;
}

// One cache per viewport. A changed binding/attribute creates a new skin in
// animation-skin. No programs or buffers are allocated for rigid playback.
export function createGpuPlayback(renderer){
  const gl=renderer.getContext(),canvas=renderer.domElement;
  const cache=new Map(),release=[],max=gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const limit=Math.min(256,capacity.memoryMiB/32)*1024**2;
  let programs,used=0,running=false,disabled=false,frame=0,count=0;
  function free(entry){
    used-=entry.bytes;
    for(const dispose of entry.release)dispose();
    entry.release.length=entry.bytes=0;
  }
  function reset(){
    for(const entry of cache.values())free(entry);
    cache.clear();
    for(const dispose of release)dispose();
    release.length=0;programs=null;disabled=false;
  }
  canvas.addEventListener('webglcontextlost',reset);
  function begin(){
    running=true;
    renderer.resetState();
    gl.bindVertexArray(null);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);
    programs??=playbackPrograms(gl,release);
  }
  function deform(mesh,skin,settings){
    if(disabled||renderer.getRenderTarget()||gl.isContextLost())return;
    const mode=surfaceMode(mesh,settings);
    if(mode<0)return;
    let entry=cache.get(mesh);
    if(entry?.skin!==skin||entry.mode!==mode){
      if(entry)free(entry);
      entry={skin,mode,bytes:0,release:[]};
      cache.set(mesh,entry);
    }
    entry.frame=frame;
    if(entry.failed)return;
    try{
      if(!programs&&!gl.getExtension('EXT_color_buffer_float')){disabled=true;return;}
      if(entry.revision===skin.revision){count++;return entry.geometry;}
      if(!running)begin();
      if(!entry.update){
        const plan=gpuSurfacePlan(mesh.geometry,skin,mode);
        if(!plan){entry.failed=true;return;}
        Object.assign(entry,prepare(gl,programs,mesh.geometry,skin,mode,plan,limit-used,max,entry.release));
        used+=entry.bytes;
      }
      const geometry=entry.update();
      if(entry.revision===undefined&&gl.getError()!==gl.NO_ERROR)throw Error('GPU 预览首次计算失败');
      entry.revision=skin.revision;
      count++;
      return geometry;
    }catch(error){
      free(entry);entry.failed=true;
      if(!programs)disabled=true;
      console.warn('GPU 预览回退到 Rust',error.message);
    }
  }
  let rendered=0;
  function finish(){
    for(const [mesh,entry] of cache)if(entry.frame!==frame){free(entry);cache.delete(mesh);}
    frame++;
    rendered=count;count=0;
    if(!running)return;
    running=false;
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    for(let i=0;i<3;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,null);}
    renderer.resetState();
  }
  return {deform,finish,get count(){return rendered;},dispose(){
    canvas.removeEventListener('webglcontextlost',reset);reset();
  }};
}
