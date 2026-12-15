import * as THREE from 'three';
import {FullScreenQuad} from 'three/addons/postprocessing/Pass.js';
import {capacity,planRenderTextures,renderTextureShader} from './uv-selection-geometry.mjs';

function resizeTexture(source,width,height){
  if(source.isCompressedTexture||source.isDataTexture)throw Error('当前设备无法缩小此贴图格式，请降低出图尺寸或转换贴图');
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
// at its own size inside a layer and wrap/filter within that occupied region.
export function useRenderTextureAtlas(engine,renderer,settings){
  const material=engine._pathTracer.material;
  const originalTexture=material.textures;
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
  const maxLayers=Math.min(gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS),Math.max(0,renderer.capabilities.maxFragmentUniforms-96));
  const originalShader=material.fragmentShader;
  let plan={atlas:[1,1],layers:[],reduced:false},sources=[];
  target.texture.setTextures=(output,textures)=>{
    sources=textures.map(texture=>[texture.image?.width,texture.image?.height]);
    const previous=output.getRenderTarget(),autoClear=output.autoClear;
    let maxEdge=gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const limits={maxLayers,memoryMiB:capacity.memoryMiB,width:settings.width,height:settings.height,
      software:settings.device==='cpu'||/swiftshader|llvmpipe|software/i.test(device)};
    try{
      while(true){
        plan=planRenderTextures(sources,{...limits,maxEdge});
        target.setSize(...plan.atlas,Math.max(1,textures.length));
        output.setRenderTarget(target,0);
        const allocated=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
        output.setRenderTarget(previous);
        if(allocated)break;
        const edge=Math.max(...plan.atlas);
        if(gl.isContextLost()||edge<=1)throw Error('当前设备无法分配贴图缓存，请降低输出分辨率后重试');
        maxEdge=Math.max(1,Math.floor(edge/2));
      }
    }finally{output.setRenderTarget(previous);}
    if(textures.length){
      material.fragmentShader=renderTextureShader(originalShader,textures.length);
      material.uniforms.arachneTextureSizes={value:plan.layers.map(size=>new THREE.Vector2(...size))};
      material.needsUpdate=true;
    }
    try{
      output.autoClear=false;
      if(!textures.length){
        output.setRenderTarget(target,0);
        output.clearColor();
      }
      for(const [index,source] of textures.entries()){
        const [width,height]=plan.layers[index],size=sources[index];
        const texture=width===size[0]&&height===size[1]?source:resizeTexture(source,width,height);
        const min=texture.minFilter,mipmaps=texture.generateMipmaps;
        try{
          texture.minFilter=THREE.LinearFilter;texture.generateMipmaps=false;
          target.viewport.set(0,0,width,height);
          output.setRenderTarget(target,index);
          quad.material.uniforms.sourceImage.value=texture;
          quad.render(output);
        }finally{
          texture.minFilter=min;texture.generateMipmaps=mipmaps;
          // The worker only samples the atlas after this upload.
          texture.dispose();
        }
      }
    }finally{
      quad.material.uniforms.sourceImage.value=null;
      output.setRenderTarget(previous);
      output.autoClear=autoClear;
    }
  };
  material.textures=target.texture;
  return {
    report:()=>({...plan,sources}),
    dispose(){material.textures=originalTexture;target.dispose();quad.material.dispose();quad.dispose();}
  };
}
