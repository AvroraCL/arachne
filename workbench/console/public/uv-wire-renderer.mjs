// Each instance is a pair of endpoints in UV space. Expand in screen space so
// line widths and vertex markers stay constant at every zoom level.
const vertex=`#version 300 es
layout(location=0) in vec4 ends;
uniform vec2 extent, origin, scale;
uniform float pixel, radius;
uniform bool marker, fillFaces;
out vec2 local;
flat out float halfLength;
void main(){
  if(fillFaces){
    vec2 pos=origin+ends.xy*scale;
    gl_Position=vec4(pos/extent*vec2(2.0,-2.0)+vec2(-1.0,1.0),0.0,1.0);
    return;
  }
  vec2 delta=(ends.zw-ends.xy)*scale;
  float len=length(delta);
  vec2 dir=len>0.0 ? delta/len : vec2(1.0,0.0);
  vec2 corner=vec2(gl_VertexID & 1,gl_VertexID >> 1)*2.0-1.0;
  halfLength=marker ? radius : len*0.5;
  local=corner*(vec2(halfLength,radius)+pixel*0.5);
  vec2 pos=origin+ends.xy*scale+delta*0.5+mat2(dir,vec2(-dir.y,dir.x))*local;
  gl_Position=vec4(pos/extent*vec2(2.0,-2.0)+vec2(-1.0,1.0),0.0,1.0);
}`;

const fragment=`#version 300 es
precision highp float;
in vec2 local;
flat in float halfLength;
uniform float radius, innerRadius, pixel;
uniform vec4 outerColor, innerColor;
uniform bool fillFaces;
out vec4 color;
float coverage(float d){return clamp(d/pixel+0.5,0.0,1.0);}
void main(){
  if(fillFaces){
    color=vec4(255.0,146.0,45.0,255.0)*(88.0/(255.0*255.0));
    return;
  }
  float cap=coverage(halfLength-abs(local.x));
  float outside=outerColor.a*coverage(radius-abs(local.y))*cap;
  float inside=innerColor.a*coverage(innerRadius-abs(local.y))*cap;
  color=vec4(innerColor.rgb,1.0)*inside+vec4(outerColor.rgb,1.0)*outside*(1.0-inside);
}`;

function pack(mesh,mode,selected,vertices){
  const {points,edges}=mesh,markers=mode===0||mode===2?mesh.groups[mode]:[];
  const counts=[0,0,0,0,0],kind=new Uint8Array(edges.length);
  for(let i=0;i<edges.length;i++){
    const {ids:[a,b],boundary}=edges[i];
    const active=mode===1?selected.has(i):vertices.has(a)&&vertices.has(b);
    kind[i]=active?2:boundary?1:0;
    counts[kind[i]]++;
  }
  if(markers.length){
    counts[3]=markers.length-selected.size;
    counts[4]=selected.size;
  }
  let offset=0;
  const starts=counts.map(n=>{const start=offset;offset+=n;return start;});
  const fillStart=offset*4;
  const fill=mode>=2&&selected.size?mesh.triangles.filter(t=>selected.has(mode===2?t.face:t.island)):[];
  const next=starts.slice(),data=new Float32Array(fillStart+fill.length*6);
  for(let i=0;i<edges.length;i++){
    const [a,b]=edges[i].ids,j=next[kind[i]]++*4;
    data[j]=points[a][0];data[j+1]=points[a][1];data[j+2]=points[b][0];data[j+3]=points[b][1];
  }
  markers.forEach((ids,i)=>{
    let x=0,y=0;
    for(const id of ids){x+=points[id][0];y+=points[id][1];}
    const j=next[selected.has(i)?4:3]++*4;
    data[j]=data[j+2]=x/ids.length;data[j+1]=data[j+3]=y/ids.length;
  });
  let j=fillStart;
  for(const {ids} of fill)for(const id of ids){
    data[j++]=points[id][0];data[j++]=points[id][1];
  }
  return {data,starts,counts,fillStart,fillCount:fill.length*3};
}

export function createUVRenderer(){
  const canvas=document.createElement('canvas');
  const gl=canvas.getContext('webgl2',{antialias:false,depth:false,stencil:true});
  if(!gl)return null;
  function release(){gl.getExtension('WEBGL_lose_context')?.loseContext();}
  if(!gl.getContextAttributes()?.stencil){release();return null;}
  const program=gl.createProgram();
  for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const shader=gl.createShader(type);
    gl.shaderSource(shader,source);gl.compileShader(shader);gl.attachShader(program,shader);gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)){
    console.warn('UV overlay',gl.getProgramInfoLog(program));gl.deleteProgram(program);release();
    return null;
  }
  const buffer=gl.createBuffer(),uniform={};
  for(const key of ['extent','origin','scale','pixel','marker','radius','innerRadius','outerColor','innerColor','fillFaces'])
    uniform[key]=gl.getUniformLocation(program,key);
  gl.useProgram(program);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  gl.enableVertexAttribArray(0);gl.vertexAttribDivisor(0,1);
  gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  let starts,counts,fillStart,fillCount;
  function upload(mesh,mode,selected,vertices){
    const batch=pack(mesh,mode,selected,vertices);
    gl.bufferData(gl.ARRAY_BUFFER,batch.data,gl.STATIC_DRAW);
    ({starts,counts,fillStart,fillCount}=batch);
    return gl.getError()===gl.NO_ERROR;
  }
  function rgba(location,hex,opacity){
    gl.uniform4f(location,(hex>>>24)/255,((hex>>>16)&255)/255,((hex>>>8)&255)/255,(hex&255)*opacity/255);
  }
  function batch(i,radius,color,innerRadius=0,inner=0,opacity=1){
    if(!counts[i]||!opacity)return;
    gl.vertexAttribPointer(0,4,gl.FLOAT,false,16,starts[i]*16);
    gl.uniform1i(uniform.marker,i>=3);
    gl.uniform1f(uniform.radius,radius);gl.uniform1f(uniform.innerRadius,innerRadius);
    rgba(uniform.outerColor,color,opacity);rgba(uniform.innerColor,inner,opacity);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,counts[i]);
  }
  function drawSelection(){
    // Match Canvas evenodd: toggle parity, then shade odd pixels only once.
    gl.uniform1i(uniform.fillFaces,1);
    gl.vertexAttribDivisor(0,0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,fillStart*4);
    gl.enable(gl.STENCIL_TEST);gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.colorMask(false,false,false,false);
    gl.stencilFunc(gl.ALWAYS,0,1);gl.stencilOp(gl.KEEP,gl.KEEP,gl.INVERT);
    gl.drawArrays(gl.TRIANGLES,0,fillCount);
    gl.colorMask(true,true,true,true);
    gl.stencilFunc(gl.NOTEQUAL,0,1);gl.stencilOp(gl.KEEP,gl.KEEP,gl.ZERO);
    gl.drawArrays(gl.TRIANGLES,0,fillCount);
    gl.disable(gl.STENCIL_TEST);gl.vertexAttribDivisor(0,1);
    gl.uniform1i(uniform.fillFaces,0);
  }
  function draw(g,ratio,left,top,size,sizeY,mode,options){
    if(gl.isContextLost())return false;
    const {width,height}=g.canvas;
    if(canvas.width!==width)canvas.width=width;
    if(canvas.height!==height)canvas.height=height;
    if(gl.drawingBufferWidth!==width||gl.drawingBufferHeight!==height)return false;
    gl.viewport(0,0,width,height);gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uniform.extent,width/ratio,height/ratio);gl.uniform2f(uniform.origin,left,top);
    gl.uniform2f(uniform.scale,size,sizeY);gl.uniform1f(uniform.pixel,1/ratio);
    if(fillCount)drawSelection();
    if(options.wire)batch(0,.65,0x141519da,.325,0xe0e0e0b0,options.wireOpacity/100);
    batch(1,1,0x141416c9,.45,0xe4e4e4ff);
    batch(2,1.2,0x452818c9,.8,0xff972fff);
    batch(3,mode===0?1.65:1.15,0x191919ff);batch(4,2.4,0xffb24eff);
    g.save();g.resetTransform();g.drawImage(canvas,0,0);g.restore();
    return true;
  }
  function dispose(){
    gl.deleteBuffer(buffer);gl.deleteProgram(program);
    release();
  }
  return {draw,upload,dispose};
}
