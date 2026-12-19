// Static tables are packed by gpu_surface.rs. Each fragment evaluates one
// point, then transform feedback writes ordinary position and normal buffers
// shared by all material, outline and shadow passes.
const common=`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
vec4 readRow(sampler2D tableData,int i){
  int width=textureSize(tableData,0).x;
  return texelFetch(tableData,ivec2(i%width,i/width),0);
}
`;
const triangle=common+`
void main(){
  vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const grid=common+`
uniform int width,count;
out vec4 result;
int row(){return int(gl_FragCoord.y)*width+int(gl_FragCoord.x);}
`;
const skin=grid+`
uniform sampler2D source,influence,palette;
uniform int shapeBase;
void main(){
  int i=row();
  if(i>=count)discard;
  vec3 p=readRow(source,i*2).xyz;
  ivec3 span=ivec3(readRow(source,i*2+1).xyz);
  for(int j=span.x;j<span.y;j++){
    vec4 d=readRow(influence,j);
    p+=d.xyz*readRow(palette,shapeBase+int(d.w)).x;
  }
  vec3 sum=vec3(0.);
  float w=0.;
  for(int j=span.y;j<span.z;j++){
    vec4 bone=readRow(influence,j);
    int b=int(bone.w)*4;
    mat4 m=mat4(readRow(palette,b),readRow(palette,b+1),readRow(palette,b+2),readRow(palette,b+3));
    vec4 q=m*vec4(p,1.);
    sum+=q.xyz*(bone.x/q.w);
    w+=bone.x;
  }
  result=vec4(w>1.?sum/w:sum+p*(1.-w),1.);
}`;
const refine=grid+`
uniform sampler2D cage,spans,terms;
void main(){
  int i=row();
  if(i>=count)discard;
  ivec2 span=ivec2(readRow(spans,i).xy);
  vec3 p=vec3(0.);
  for(int j=span.x;j<span.y;j++){
    vec2 term=readRow(terms,j).xy;
    p+=readRow(cage,int(term.x)).xyz*term.y;
  }
  result=vec4(p,1.);
}`;
const normals=common+`
uniform sampler2D points,vertices,neighbors;
uniform int smoothFan;
out vec3 deformed;
out vec3 surfaceNormal;
void main(){
  ivec3 v=ivec3(readRow(vertices,gl_VertexID).xyz);
  vec3 p=readRow(points,v.x).xyz;
  vec3 sum=vec3(0.);
  for(int j=v.y;j<v.z;j++){
    ivec2 ids=ivec2(readRow(neighbors,j).xy);
    vec3 a=readRow(points,ids.x).xyz-p;
    vec3 b=readRow(points,ids.y).xyz-p;
    vec3 n=cross(a,b);
    float len=length(n);
    if(len>0.)sum+=smoothFan==0?n:n*(atan(len,dot(a,b))/len);
  }
  deformed=p;
  surfaceNormal=length(sum)>0.?normalize(sum):vec3(0.);
  gl_Position=vec4(0.,0.,0.,1.);
  gl_PointSize=1.;
}`;

export function playbackPrograms(gl,release){
  function link(vs,fs,samplers,uniforms,feedback=false){
    const program=gl.createProgram();
    release.push(()=>gl.deleteProgram(program));
    for(const [type,source] of [[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){
      const shader=gl.createShader(type);
      gl.shaderSource(shader,source);gl.compileShader(shader);
      gl.attachShader(program,shader);gl.deleteShader(shader);
    }
    if(feedback)gl.transformFeedbackVaryings(program,['deformed','surfaceNormal'],gl.SEPARATE_ATTRIBS);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program)||'GPU shader link failed');
    gl.useProgram(program);
    samplers.forEach((name,i)=>gl.uniform1i(gl.getUniformLocation(program,name),i));
    const locations=uniforms.map(name=>gl.getUniformLocation(program,name));
    return (textures,...values)=>{
      gl.useProgram(program);
      textures.forEach(({texture},i)=>{gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,texture);});
      locations.forEach((loc,i)=>gl.uniform1i(loc,values[i]));
    };
  }
  return {
    skin:link(triangle,skin,['source','influence','palette'],['width','count','shapeBase']),
    refine:link(triangle,refine,['cage','spans','terms'],['width','count']),
    normals:link(normals,common+'void main(){}',['points','vertices','neighbors'],['smoothFan'],true)
  };
}
