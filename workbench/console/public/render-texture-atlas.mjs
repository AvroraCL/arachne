import * as THREE from 'three';
import {tracePageTable} from './trace-page-table.mjs';
import {resourceBudget} from './resource-budget.mjs';
import {FullScreenQuad} from 'three/addons/postprocessing/Pass.js';
import {capacity,planRenderTextures,renderTextureShader} from './uv-selection-geometry.mjs';

const wrapCode=mode=>mode===THREE.ClampToEdgeWrapping?1:mode===THREE.MirroredRepeatWrapping?2:0;

function resizeTexture(source,width,height){
  // Typed/float and compressed maps cannot be drawn into a canvas. Let the
  // copy pass resample these on the GPU without discarding the data channels.
  if(source.isCompressedTexture||source.isDataTexture||source.isRenderTargetTexture)return source;
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const context=canvas.getContext('2d');
  if(!context)throw Error('无法准备贴图缩小缓冲区');
  context.imageSmoothingQuality='high';
  context.drawImage(source.image,0,0,width,height);
  const texture=new THREE.CanvasTexture(canvas);
  texture.flipY=source.flipY;
  texture.colorSpace=source.colorSpace;
  texture.premultiplyAlpha=source.premultiplyAlpha;
  return texture;
}

// The pinned tracer stores material indices in a 2D array. Place each source
// in its own rectangle. The Rust planner retains small maps at native size
// while sharing pages. Normals and scalar maps are never colour-converted.
export function useRenderTextureAtlas(engine,renderer,settings,{shared=false,sequence=false}={}){
  const material=engine._pathTracer.material;
  const pageTable=tracePageTable(material);
  const originalTexture=material.textures;
  if(settings?.bitDepth>8||settings?.fileFormat==='OPEN_EXR')material.defines.ARACHNE_PRECISE_MAPS=1;
  const target=new THREE.WebGLArrayRenderTarget(1,1,1,{
    depthBuffer:false,wrapS:THREE.RepeatWrapping,wrapT:THREE.RepeatWrapping,
    minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter
  });
  const quad=new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms:{sourceImage:{value:null}},
    vertexShader:'varying vec2 uvCopy; void main(){ uvCopy=uv; gl_Position=vec4(position.xy,0.,1.); }',
    fragmentShader:'uniform sampler2D sourceImage; varying vec2 uvCopy; void main(){ gl_FragColor=texture2D(sourceImage,uvCopy); }',
    depthTest:false,depthWrite:false,blending:THREE.NoBlending,toneMapped:false
  }));
  const gl=renderer.getContext();
  const debug=gl.getExtension('WEBGL_debug_renderer_info');
  const device=debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):'';
  const maxLayers=gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS);
  const maxTiles=Math.max(0,renderer.capabilities.maxFragmentUniforms-160);
  let layerCount=0,uploaded=[],uploads=0,pages=1;
  const size=new THREE.Vector2();
  const reset=()=>{uploaded=[];};
  renderer.domElement.addEventListener('webglcontextrestored',reset);
  let plan={atlas:[1,1],layers:[],reduced:false},sources=[];
  target.texture.setTextures=(output,input)=>{
    const tiled=pageTable.expand(input),textures=tiled?.textures??input;
    sources=textures.map(texture=>[texture.image?.width,texture.image?.height]);
    const previous=output.getRenderTarget(),autoClear=output.autoClear;
    const face=output.getActiveCubeFace(),mip=output.getActiveMipmapLevel();
    let maxEdge=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    output.getDrawingBufferSize(size);
    const limits={pack:true,maxLayers,maxTiles,memoryMiB:capacity.memoryMiB,
      budgetMiB:shared&&!sequence?resourceBudget.traceMiB:0,
      width:settings?.width??size.x,height:settings?.height??size.y,
      software:settings?.device==='cpu'||/swiftshader|llvmpipe|software/i.test(device)};
    try{
      while(true){
        plan=planRenderTextures(sources,{...limits,maxEdge});
        pages=(plan.offsets||[]).reduce((n,entry)=>Math.max(n,entry[2]+1),1);
        const [width,height]=plan.atlas;
        if(target.width!==width||target.height!==height||target.depth!==pages){
          target.setSize(width,height,pages);
          reset();
        }
        output.setRenderTarget(target,0);
        const allocated=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
        output.setRenderTarget(previous,face,mip);
        if(allocated)break;
        const edge=Math.max(...plan.atlas);
        if(gl.isContextLost()||edge<=1)throw Error('当前设备无法分配贴图缓存，请降低输出分辨率后重试');
        maxEdge=Math.max(1,Math.floor(edge/2));
      }
    }finally{output.setRenderTarget(previous,face,mip);}
    if(input.length&&input.length!==layerCount){
      // Other extensions (ocean, studio floor) may have patched this shader
      // after the first upload. Resize only our uniform on subsequent loads.
      const current=material.fragmentShader;
      material.fragmentShader=layerCount?
        current.replace('arachneTiles['+layerCount+']','arachneTiles['+input.length+']'):
        renderTextureShader(current,input.length,sequence);
      layerCount=input.length;
      material.uniforms.arachneTiles={value:new Int32Array(4*layerCount)};
      material.needsUpdate=true;
    }
    uploaded.length=textures.length;
    try{
      output.autoClear=false;
      if(!textures.length){
        output.setRenderTarget(target,0);
        output.clearColor();
      }
      for(const [index,source] of textures.entries()){
        const [width,height]=plan.layers[index],size=sources[index];
        const [x,y,page]=plan.offsets[index];
        const modes=wrapCode(source.wrapS)+3*wrapCode(source.wrapT);
        const rect=[x+modes*plan.atlas[0],y+page*plan.atlas[1],width,height];
        if(index<layerCount)material.uniforms.arachneTiles.value.set(rect,index*4);
        const key=[source.id,source.version,source.source?.version,...rect].join('/');
        if(shared&&uploaded[index]===key&&!source.isVideoTexture&&!source.isRenderTargetTexture)continue;
        const texture=width===size[0]&&height===size[1]?source:resizeTexture(source,width,height);
        const min=texture.minFilter,mipmaps=texture.generateMipmaps;
        try{
          if(!shared||texture!==source){
            texture.minFilter=THREE.LinearFilter;texture.generateMipmaps=false;
          }
          target.viewport.set(x,y,width,height);
          output.setRenderTarget(target,page);
          quad.material.uniforms.sourceImage.value=texture;
          quad.render(output);
          uploaded[index]=key;
          uploads++;
        }finally{
          texture.minFilter=min;texture.generateMipmaps=mipmaps;
          // The still worker owns its sources. A live editor or a sequence
          // keeps them for later frames, raster previews and texture edits.
          if(!shared||texture!==source)texture.dispose();
        }
      }
      if(tiled)tiled.bind(plan,material.uniforms.arachneTiles.value);
    }finally{
      quad.material.uniforms.sourceImage.value=null;
      output.setRenderTarget(previous,face,mip);
      output.autoClear=autoClear;
    }
  };
  material.textures=target.texture;
  return {
    report:()=>({...plan,sources,pages,uploads}),
    dispose(){
      renderer.domElement.removeEventListener('webglcontextrestored',reset);
      pageTable.dispose();
      material.textures=originalTexture;target.dispose();quad.material.dispose();quad.dispose();
    }
  };
}
