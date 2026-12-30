import * as T from 'three';
import {FullScreenQuad} from 'three/addons/postprocessing/Pass.js';

// History is linear HDR. Its alpha stores the current log depth, never
// coverage. Reject each bilinear tap before interpolation at silhouettes.
const fragmentShader=`
uniform sampler2D frame,velocity,history;
uniform vec2 offset;
uniform float strength;
uniform bool reset;
varying vec2 vUv;
vec3 rgb(ivec2 p){
  return texelFetch(frame,clamp(p,ivec2(0),textureSize(frame,0)-1),0).rgb;
}
void main(){
  vec2 size=vec2(textureSize(frame,0));
  vec2 p=vUv*size-.5-offset;
  ivec2 base=ivec2(floor(p));
  vec2 f=fract(p);
  vec3 a=rgb(base),b=rgb(base+ivec2(1,0)),c=rgb(base+ivec2(0,1)),d=rgb(base+1);
  vec3 color=mix(mix(a,b,f.x),mix(c,d,f.x),f.y);
  ivec2 nearest=clamp(ivec2(floor(p+.5)),ivec2(0),ivec2(size)-1);
  vec3 motion=texelFetch(velocity,nearest,0).xyz;
  float z=mod(abs(motion.z),4096.);
  float expected=floor(abs(motion.z)/4096.);
  vec2 uv=vUv+motion.xy/size;
  if(!reset&&strength>0.&&z>0.&&all(greaterThanEqual(uv,vec2(0.)))&&all(lessThan(uv,vec2(1.)))){
    vec2 h=uv*vec2(textureSize(history,0))-.5;
    ivec2 q=ivec2(floor(h));
    vec2 w=fract(h);
    vec3 sum=vec3(0.);
    float valid=0.;
    for(int i=0;i<4;i++){
      ivec2 delta=ivec2(i%2,i/2);
      vec2 weights=mix(1.-w,w,vec2(delta));
      float k=weights.x*weights.y;
      if(k==0.)continue;
      vec4 old=texelFetch(history,clamp(q+delta,ivec2(0),textureSize(history,0)-1),0);
      if(abs(old.a-expected)<=2.){
        sum+=old.rgb*k;
        valid+=k;
      }
    }
    if(valid<=0.){gl_FragColor=vec4(color,z);return;}
    vec3 prior=sum/max(valid,1.e-6);
    vec3 lo=min(min(a,b),min(c,d)),hi=max(max(a,b),max(c,d));
    vec3 pad=.05*color+vec3(.001);
    vec3 error=abs(prior-color)/(max(color,prior)+.025);
    float trust=1.-smoothstep(.08,.55,max(error.x,max(error.y,error.z)));
    float blend=strength*valid*trust*(motion.z<0.?.18:1.);
    color=mix(color,clamp(prior,lo-pad,hi+pad),blend);
  }
  gl_FragColor=vec4(color,z);
}`;

// Low-discrepancy offsets in input pixels. Native 1:1 exports keep the
// original stable sample pattern. A camera cut restarts the phase.
export function jitter(i){
  function radical(n,b){
    let r=0,w=1;
    while(n){w/=b;r+=w*(n%b);n=Math.floor(n/b);}
    return r-.5;
  }
  return new T.Vector2(radical(i%16+1,2),radical(i%16+1,3));
}

export function createTemporalResolve(width,height,tagged=false){
  const make=()=>new T.WebGLRenderTarget(width,height,{depthBuffer:false,type:T.HalfFloatType,
    minFilter:T.NearestFilter,magFilter:T.NearestFilter});
  const history=[make(),make()];
  const uniforms={frame:{value:null},velocity:{value:null},history:{value:null},
    offset:{value:null},strength:{value:0},reset:{value:true}};
  const quad=new FullScreenQuad(new T.ShaderMaterial({uniforms,
    fragmentShader:tagged?fragmentShader.replace('float z=mod(',`
      if(motion.z>=33554432.)motion.z=float(floatBitsToUint(motion.z)&0xffffffu);
      float z=mod(`):fragmentShader,
    vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
    depthTest:false,depthWrite:false,blending:T.NoBlending,toneMapped:false}));
  return {
    render(renderer,target,filtered,offset,reset,strength){
      const old=renderer.getRenderTarget();
      uniforms.frame.value=filtered||target.texture;
      uniforms.velocity.value=target.textures.at(-1);
      uniforms.history.value=history[0].texture;
      uniforms.offset.value=offset;
      uniforms.reset.value=reset;
      uniforms.strength.value=strength;
      try{
        renderer.setRenderTarget(history[1]);
        quad.render(renderer);
        history.reverse();
        return history[0].texture;
      }finally{renderer.setRenderTarget(old);}
    },
    dispose(){
      quad.material.dispose();quad.dispose();
      for(const t of history)t.dispose();
    }
  };
}

export function useTraceHistory(options){
  return !!(options.trace&&options.temporal&&!options.transparent&&(options.blur??1)===1&&!options.resume);
}

export function traceScale(options){
  const mode=options.upscale||'native';
  if(mode==='native')return 1;
  if(!useTraceHistory(options)||!['quality','balanced','metalfx'].includes(mode))throw Error('时序重建需要连续的不透明路径追踪画面');
  return mode==='quality' ? .75 : 2/3;
}
