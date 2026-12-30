// Opaque animation exports only. Mirror native-paint/animation_output.rs
// without reading each shutter sample back across the WASM boundary.
import {graphicsBackend} from './graphics-backend.mjs';

const vertex=`#version 300 es
void main(){
  gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);
}`;
const header=`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D frame,previous,flow;
uniform float weight;
out vec4 color;
vec4 at(ivec2 p){return floor(texelFetch(frame,p,0)*255.+.5);}
`;
const add=`
void main(){
  vec3 p=texelFetch(frame,ivec2(gl_FragCoord.xy),0).rgb;
  vec3 linear=mix(pow((p+.055)/1.055,vec3(2.4)),p/12.92,lessThanEqual(p,vec3(.04045)));
  color=vec4(linear,1.)*(255.*weight);
}`;
const resolve=`
void main(){
  vec4 sum=texelFetch(frame,ivec2(gl_FragCoord.xy),0);
  vec3 x=floor(sum.rgb*(4096./max(sum.a,1.e-8))+.5)/4096.;
  vec3 s=mix(1.055*pow(x,vec3(1./2.4))-.055,12.92*x,lessThanEqual(x,vec3(.0031308)));
  color=vec4(floor(s*255.+.5)/255.,1.);
}`;
const motion=`
float score(ivec2 p,ivec2 shift){
  ivec2 q=p+shift;
  if(any(lessThan(q,ivec2(0)))||any(greaterThan(q+16,textureSize(frame,0))))return 1.e8;
  float cost=float(2*(abs(shift.x)+abs(shift.y)));
  for(int y=2;y<16;y+=4)for(int x=2;x<16;x+=4){
    ivec2 o=ivec2(x,y);
    vec3 old=floor(texelFetch(previous,q+o,0).rgb*255.+.5);
    cost+=dot(abs(at(p+o).rgb-old),vec3(1.,2.,1.));
  }
  return cost;
}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy)*16;
  ivec2 best=ivec2(0);
  float error=score(p,best);
  if(error>64.&&error<1.e8){
    const ivec2 dirs[4]=ivec2[](ivec2(-1,0),ivec2(1,0),ivec2(0,-1),ivec2(0,1));
    for(int stepSize=8;stepSize>0;stepSize/=2){
      ivec2 origin=best;
      for(int i=0;i<4;i++){
        ivec2 d=origin+dirs[i]*stepSize;
        float v=score(p,d);
        if(v<error){error=v;best=d;}
      }
    }
  }
  color=vec4(vec2(best+16)/255.,0.,1.);
}`;
const temporal=`
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  ivec2 shift=ivec2(texelFetch(flow,p/16,0).rg*255.+.5)-16;
  vec4 old=floor(texelFetch(previous,p+shift,0)*255.+.5);
  vec4 now=at(p);
  vec3 diff=abs(old.rgb-now.rgb);
  float d=max(diff.x,max(diff.y,diff.z));
  if(d>0.&&d<32.&&now.a==old.a&&now.a!=0.){
    ivec2 bound=textureSize(frame,0)-1;
    vec3 a=at(max(p-ivec2(1,0),ivec2(0))).rgb,b=at(min(p+ivec2(1,0),bound)).rgb;
    vec3 c=at(max(p-ivec2(0,1),ivec2(0))).rgb,e=at(min(p+ivec2(0,1),bound)).rgb;
    vec3 lo=min(now.rgb,min(min(a,b),min(c,e)))-4.;
    vec3 hi=max(now.rgb,max(max(a,b),max(c,e)))+4.;
    float k=1.-(d/32.)*(d/32.);
    now.rgb=floor(now.rgb+weight*(k*k)*(clamp(old.rgb,lo,hi)-now.rgb)+.5);
  }
  color=now/255.;
}`;

export function gpuExposure(width,height,blur,history){
  if(typeof document==='undefined'||width*height>4096*2160)return;
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  const gl=canvas.getContext('webgl2',{alpha:false,depth:false,antialias:false,failIfMajorPerformanceCaveat:true});
  if(!gl)return;
  const dispose=()=>gl.getExtension('WEBGL_lose_context')?.loseContext();
  try{
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    if(info&&graphicsBackend(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))==='Software'||
      blur&&(!gl.getExtension('EXT_color_buffer_float')||!gl.getExtension('EXT_float_blend'))||
      gl.drawingBufferWidth!==width||gl.drawingBufferHeight!==height)return dispose();
    gl.disable(gl.DITHER);
    function target(w=width,h=height,format=gl.RGBA8){
      const tex=gl.createTexture(),fb=gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D,tex);
      gl.texStorage2D(gl.TEXTURE_2D,1,format,w,h);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
      if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('动画帧缓冲不可用');
      return {tex,fb,w,h};
    }
    function pass(source){
      const program=gl.createProgram();
      for(const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,header+source]]){
        const shader=gl.createShader(type);
        gl.shaderSource(shader,code);gl.compileShader(shader);
        gl.attachShader(program,shader);gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      for(const [i,name] of ['frame','previous','flow'].entries())gl.uniform1i(gl.getUniformLocation(program,name),i);
      const uniform=gl.getUniformLocation(program,'weight');
      return (out,weight,...inputs)=>{
        gl.bindFramebuffer(gl.FRAMEBUFFER,out.fb);
        gl.viewport(0,0,out.w,out.h);
        gl.useProgram(program);
        gl.uniform1f(uniform,weight);
        for(const [i,input] of inputs.entries()){
          gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,input.tex);
        }
        gl.drawArrays(gl.TRIANGLES,0,3);
      };
    }
    const sum=blur&&target(width,height,gl.RGBA32F);
    const vectors=history&&target(Math.ceil(width/16),Math.ceil(height/16));
    const accumulate=blur&&pass(add),encode=blur&&pass(resolve);
    const search=history&&pass(motion),filter=history&&pass(temporal);
    let prior=history&&target(),spare=history&&target(),input=target(),valid=false;
    if(gl.getError()!==gl.NO_ERROR)return dispose();
    return {dispose,sample(src,i,count){
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,input.tex);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,src);
      if(blur){
        if(!i){gl.bindFramebuffer(gl.FRAMEBUFFER,sum.fb);gl.clear(gl.COLOR_BUFFER_BIT);}
        gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE);
        accumulate(sum,1/count,input);
        gl.disable(gl.BLEND);
      }
    },finish(ctx,strength,reset){
      if(blur)encode(input,0,sum);
      if(history){
        if(valid&&!reset&&strength>0){
          search(vectors,0,input,prior);
          filter(spare,Math.min(.85,strength),input,prior,vectors);
          [spare,prior]=[prior,spare];
        }else{
          [input,prior]=[prior,input];
          valid=true;
        }
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,(prior||input).fb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,null);
      gl.blitFramebuffer(0,0,width,height,0,height,width,0,gl.COLOR_BUFFER_BIT,gl.NEAREST);
      if(gl.getError()!==gl.NO_ERROR||gl.isContextLost())throw Error('动画后处理设备中断');
      ctx.drawImage(canvas,0,0);
    }};
  }catch(error){
    dispose();console.warn('动画后处理改用 Rust',error);
  }
}
