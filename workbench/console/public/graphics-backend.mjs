// ANGLE can run the existing WebGL2 shaders over Vulkan on these targets.
// A browser tab or WKWebView does not own its GPU process or backend choice.
export function preferVulkan(platform,mode){
  return (platform==='win32'||platform==='linux')&&(mode==null||mode==='auto'||mode==='vulkan');
}

export function graphicsBackend(name){
  if(/swiftshader|llvmpipe|lavapipe|software|microsoft basic render|WARP\b/i.test(name))return 'Software';
  if(/\bVulkan\b/i.test(name))return 'Vulkan';
  if(/\bMetal\b/i.test(name))return 'Metal';
  if(/Direct3D|D3D11|D3D12/i.test(name))return 'Direct3D';
  if(/OpenGL/i.test(name))return 'OpenGL';
  return 'WebGL2';
}

// This function executes in an isolated about:blank document in both
// Chromium and Electron. A switch alone is not proof of hardware support.
export function probeGraphics(){
  const gl=document.createElement('canvas').getContext('webgl2');
  if(!gl)return null;
  try{
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    if(!info||!gl.getExtension('EXT_color_buffer_float'))return null;
    const renderer=gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32F,1,1);
    gl.bindFramebuffer(gl.FRAMEBUFFER,gl.createFramebuffer());
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,gl.getParameter(gl.TEXTURE_BINDING_2D),0);
    if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)return null;
    gl.clearColor(.25,.5,.75,1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pixel=new Float32Array(4);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.FLOAT,pixel);
    return gl.getError()===gl.NO_ERROR&&pixel.every((v,i)=>v===(i+1)/4)?renderer:null;
  }finally{gl.getExtension('WEBGL_lose_context')?.loseContext();}
}

export async function verifyVulkan(probe,timeout=6000){
  let timer;
  try{
    const name=await Promise.race([probe(),new Promise(resolve=>{timer=setTimeout(resolve,timeout);})]);
    return graphicsBackend(name)==='Vulkan';
  }catch{return false;}
  finally{clearTimeout(timer);}
}
