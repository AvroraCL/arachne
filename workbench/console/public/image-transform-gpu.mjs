// Transient document preview. The saved compositor remains authoritative.
// All texture coordinates refer to top-left document pixels, regardless of zoom.
import {workingColorCurve} from './image-display-rgb.mjs';
import {editingSide} from './image-document-size.mjs';

const vertex=`#version 300 es
layout(location=0) in vec2 destination;
layout(location=1) in vec2 source;
layout(location=2) in float weight;
uniform vec4 region;
uniform bool backdrop;
out vec2 uv;
void main(){
  uv=source*${editingSide}.0;
  if(backdrop){
    gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);
  }else{
    vec2 p=(destination*${editingSide}.0-region.xy)/region.zw;
    gl_Position=vec4(vec2(2.,-2.)*p+vec2(-1.,1.),0.,1.)*weight;
  }
}`;

// Normal, Multiply and Screen are affine in the moving color. The saved
// composite already includes the stationary foreground, so apply the same
// operations to the incoming color only. Overlay requires its real underlay.
const artwork=`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 uv;
out vec4 result;
uniform vec4 region,original;
uniform vec2 raster,origin,backOrigin;
uniform bool backdrop,empty,hasBack,moving;
uniform sampler2D ink,base,back,decodeTable,encodeTable,underlay;
uniform sampler2D planes[4];
uniform ivec3 fronts[4];
uniform int count;

bool inside(ivec2 p,ivec2 size){
  return all(greaterThanEqual(p,ivec2(0)))&&all(lessThan(p,size));
}
vec4 fetch(sampler2D t,ivec2 p){
  return inside(p,textureSize(t,0))?texelFetch(t,p,0):vec4(0.);
}
float decode(float v){return texelFetch(decodeTable,ivec2(int(v*255.+.5),0),0).r;}
vec3 linearRGB(vec3 c){return vec3(decode(c.r),decode(c.g),decode(c.b));}
float encode(float v){
  int i=int(clamp(v,0.,1.)*65535.+.5);
  return texelFetch(encodeTable,ivec2(i & 255,i >> 8),0).r;
}
vec4 rgba(vec3 c,float a){return vec4(encode(c.r),encode(c.g),encode(c.b),a);}
vec4 premul(ivec2 p){
  vec4 t=fetch(ink,p);
  return vec4(linearRGB(t.rgb)*t.a,t.a);
}
vec4 artwork(){
  vec2 p=uv-original.xy;
  if(moving){
    vec4 t=fetch(ink,ivec2(floor(p)));
    return vec4(linearRGB(t.rgb),t.a);
  }
  vec2 f=fract(p-.5);
  ivec2 i=ivec2(floor(p-.5));
  vec4 t=mix(mix(premul(i),premul(i+ivec2(1,0)),f.x),
             mix(premul(i+ivec2(0,1)),premul(i+ivec2(1)),f.x),f.y);
  return vec4(t.rgb/max(t.a,1e-7),t.a);
}
`;

// Isolated artwork has no backdrop or foreground stack to composite. Compile
// only the common sampling/colour path until the first real overlap.
const isolated=artwork+`
void main(){
  vec4 s=artwork();
  result=s.a<=0.?vec4(0.):rgba(s.rgb,s.a);
}`;
const fragment=artwork+`
vec4 background(ivec2 p){
  if(empty)return vec4(0.);
  if(inside(p-ivec2(original.xy),ivec2(original.zw))){
    return hasBack?fetch(back,p-ivec2(backOrigin)):vec4(0.);
  }
  return texelFetch(base,(p-ivec2(origin))%textureSize(base,0),0);
}
vec3 tint(vec3 src,vec4 t,int mode){
  vec3 c=linearRGB(t.rgb);
  if(mode==1)c*=src;
  if(mode==2)c=src+c*(1.-src);
  return mix(src,c,t.a);
}
void main(){
  ivec2 p=ivec2(floor(region.xy+vec2(gl_FragCoord.x,raster.y-gl_FragCoord.y)*region.zw/raster));
  vec4 ground=background(p);
  if(backdrop){result=ground;return;}
  vec4 s=artwork();
  if(s.a<=0.){result=ground;return;}
  if(empty){result=rgba(s.rgb,s.a);return;}
  vec4 upper=vec4(0.);
  if(count>0){
    ivec2 q=p-fronts[0].xy;
    vec4 t=fetch(planes[0],q);
    if(fronts[0].z==3){
      if(t.a>0.){ground=fetch(underlay,q);upper=t;}
    }else s.rgb=tint(s.rgb,t,fronts[0].z);
  }
  if(count>1)s.rgb=tint(s.rgb,fetch(planes[1],p-fronts[1].xy),fronts[1].z);
  if(count>2)s.rgb=tint(s.rgb,fetch(planes[2],p-fronts[2].xy),fronts[2].z);
  if(count>3)s.rgb=tint(s.rgb,fetch(planes[3],p-fronts[3].xy),fronts[3].z);
  float remain=ground.a*(1.-s.a),a=s.a+remain;
  vec3 c=(s.rgb*s.a+linearRGB(ground.rgb)*remain)/a;
  if(upper.a>0.){
    vec3 u=linearRGB(upper.rgb);
    vec3 overlay=mix(2.*c*u,1.-2.*(1.-c)*(1.-u),greaterThan(c,vec3(.5)));
    float sum=upper.a+a*(1.-upper.a);
    c=(c*a*(1.-upper.a)+upper.a*mix(u,overlay,a))/sum;
    a=sum;
  }
  result=rgba(c,a);
}`;

const modes={normal:0,multiply:1,screen:2,overlay:3};
const tileSize=512;
function pipeline(gl,simple){
  const program=gl.createProgram();
  for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,simple?isolated:fragment]]){
    const shader=gl.createShader(type);
    gl.shaderSource(shader,source);gl.compileShader(shader);
    gl.attachShader(program,shader);gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)){
    const reason=gl.getProgramInfoLog(program)||gl.getAttachedShaders(program).map(s=>gl.getShaderInfoLog(s)).join(' ');
    gl.deleteProgram(program);throw Error(reason);
  }
  gl.useProgram(program);
  gl.disable(gl.DITHER);
  const buffer=gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  for(const [slot,size,offset] of [[0,2,0],[1,2,8],[2,1,16]]){
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribPointer(slot,size,gl.FLOAT,false,20,offset);
  }
  const u={};
  for(const name of ['original','region','raster','origin','backOrigin','backdrop','empty','hasBack','moving','count','fronts[0]'])
    u[name]=gl.getUniformLocation(program,name);
  for(const [unit,name] of ['ink','base','back','decodeTable','encodeTable','underlay'].entries())
    gl.uniform1i(gl.getUniformLocation(program,name),unit);
  gl.uniform1iv(gl.getUniformLocation(program,'planes[0]'),[6,7,8,9]);
  return {program,buffer,u,simple};
}

export function createTransformGPU(page,onLoss){
  const canvas=page.createElement('canvas');
  canvas.width=canvas.height=1;
  canvas.dataset.preview='webgl2';
  let gl,pipe,blocked=false,owner,curve;
  const textures=new Map(),tiles=new Map();
  let atlasWidth=0,atlasHeight=0;
  function clear(){
    if(gl)for(const {texture} of textures.values())gl.deleteTexture(texture);
    textures.clear();tiles.clear();owner=curve=null;atlasWidth=atlasHeight=0;
  }
  function retire(){
    clear();
    if(pipe){gl.deleteBuffer(pipe.buffer);gl.deleteProgram(pipe.program);pipe=null;}
  }
  canvas.addEventListener('webglcontextlost',event=>{
    event.preventDefault();blocked=true;retire();
    if(canvas.isConnected)onLoss();
  });
  canvas.addEventListener('webglcontextrestored',()=>{blocked=false;});
  function bind(unit,bytes,w=1,h=1,format,type){
    const previous=textures.get(unit);
    gl.activeTexture(gl.TEXTURE0+unit);
    if(previous&&previous.key===bytes&&previous.w===w&&previous.h===h){gl.bindTexture(gl.TEXTURE_2D,previous.texture);return false;}
    if(previous)gl.deleteTexture(previous.texture);
    const texture=gl.createTexture();
    textures.set(unit,{texture,key:bytes,w,h});
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D,0,format??gl.RGBA8,w,h,0,format?gl.RED:gl.RGBA,type??gl.UNSIGNED_BYTE,bytes??null);
    return true;
  }
  function init(empty){
    if(blocked)return false;
    if(pipe?.simple&&!empty)retire();
    if(!pipe){
      gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:false,depth:false,antialias:false});
      if(!gl||gl.getParameter(gl.MAX_TEXTURE_SIZE)<editingSide){blocked=true;return false;}
      pipe=pipeline(gl,empty);
    }
    return !gl.isContextLost();
  }

  function fail(error){
    if(!blocked)console.warn('变换预览切回软件合成',error);
    blocked=true;retire();
  }
  // A toroidal cache keeps one extra tile per axis so sliding the active
  // rectangle by one pixel never aliases its left and right edges. A typical
  // 1K logo reserves 16 MiB including space for the first few scaling steps.
  function uploadBase(image,box,ox,oy){
    const {width,height,data}=image;
    const [l,t,r,b]=box;
    const capacity=n=>Math.min(editingSide,(Math.ceil(n*1.2/tileSize)+1)*tileSize);
    atlasWidth=Math.max(atlasWidth,capacity(r-l));
    atlasHeight=Math.max(atlasHeight,capacity(b-t));
    if(bind(1,null,atlasWidth,atlasHeight))tiles.clear();
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH,width);
    try{
      for(let y=Math.floor((t-oy)/tileSize)*tileSize;y<b-oy;y+=tileSize){
        for(let x=Math.floor((l-ox)/tileSize)*tileSize;x<r-ox;x+=tileSize){
          const id=y*width+x,tx=x%atlasWidth,ty=y%atlasHeight,slot=ty*atlasWidth+tx;
          if(tiles.get(slot)===id)continue;
          gl.texSubImage2D(gl.TEXTURE_2D,0,tx,ty,Math.min(tileSize,width-x),Math.min(tileSize,height-y),
            gl.RGBA,gl.UNSIGNED_BYTE,data,id*4);
          tiles.set(slot,id);
        }
      }
    }finally{gl.pixelStorei(gl.UNPACK_ROW_LENGTH,0);}
  }
  function draw({part,view,front,vertices,space,image,ox,oy,scale,moving}){
    if(!view.visible||front.length>4||front.some(layer=>!layer||!(layer.blend in modes)||
        layer.blend==='overlay'&&(!layer.underlay||front.length!==1)))return;
    if(!init(view.empty&&part.isolated))return;
    const {u}=pipe,{sprite,painted,back}=part;
    if(owner!==part){
      clear();owner=part;
      bind(0,sprite.data,sprite.width,sprite.height);
      if(back){
        const [x,y,side]=part.source.window;
        bind(2,back,side,side);gl.uniform2f(u.backOrigin,x,y);
      }else bind(2);
      for(const i of [1,5,6,7,8,9])bind(i);
      gl.uniform1i(u.hasBack,!!back);
      gl.uniform4f(u.original,painted[0],painted[1],sprite.width,sprite.height);
    }
    const table=workingColorCurve(space);
    if(curve!==table){
      bind(3,table.linear,256,1,gl.R32F,gl.FLOAT);
      bind(4,table.byte,256,256,gl.R8);
      curve=table;
    }
    const [x,y,r,b]=view.visible,width=r-x,height=b-y;
    const density=Math.min(1,Math.max(scale,0.125),3072/Math.max(width,height));
    // Reallocating the swap chain on every degree of rotation forces some
    // drivers to flush. Round up and keep the precise bounds in the shader.
    const bucket=(n,allocated)=>{
      const needed=Math.ceil(n*density);
      if(allocated>=needed&&allocated<=Math.max(384,needed*2))return allocated;
      return Math.min(3072,Math.ceil(needed*1.55/128)*128);
    };
    const w=bucket(width,canvas.width),h=bucket(height,canvas.height);
    if(canvas.width!==w)canvas.width=w;
    if(canvas.height!==h)canvas.height=h;
    gl.viewport(0,0,w,h);
    if(!view.empty)uploadBase(image,view.visible,ox,oy);
    const info=new Int32Array(12);
    for(const [i,layer] of front.entries()){
      const [px,py,pw,ph=pw]=layer.window;
      bind(6+i,layer.ink,pw,ph);
      if(layer.underlay)bind(5,layer.underlay,pw,ph);
      info.set([px,py,modes[layer.blend]],i*3);
    }
    gl.uniform3iv(u['fronts[0]'],info);
    gl.uniform1i(u.count,front.length);
    gl.uniform2f(u.origin,ox,oy);
    gl.uniform4f(u.region,x,y,width,height);
    gl.uniform2f(u.raster,w,h);
    gl.uniform1i(u.empty,view.empty);
    gl.uniform1i(u.moving,moving);
    gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.STREAM_DRAW);
    if(!moving){
      if(view.empty)gl.clear(gl.COLOR_BUFFER_BIT);
      else{gl.uniform1i(u.backdrop,1);gl.drawArrays(gl.TRIANGLES,0,3);}
    }
    gl.uniform1i(u.backdrop,0);gl.drawArrays(gl.TRIANGLES,0,vertices.length/5);
    if(gl.isContextLost())return;
    return canvas;
  }
  return {clear,dispose:retire,render(input){
    try{return draw(input);}catch(error){fail(error);}
  }};
}
