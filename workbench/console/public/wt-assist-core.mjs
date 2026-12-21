// Coordinates are wt-assets GLB coordinates (+X forward, +Y up).
export const width=960,height=600;
export const patterns=['部件蒙版','轮圈','环形刻度','轴向色带'];
export const views=['右侧','左侧','正面','背面','顶部','底部'];
const check=(ok,message)=>{if(!ok)throw Error(message);};
function input(engine,length){
  const ptr=engine.assist_buffer(length);
  check(ptr,'模型数据过大');
  return new Uint32Array(engine.memory.buffer,ptr,length);
}
export function inventory(engine,regions,slot,protectedNames=[]){
  const size=regions.targets(slot,false)[0],parts=[],keep=new Set(protectedNames);
  check(engine.assist_init(...size),'贴图尺寸无效');
  regions.geometry(slot,({id,name,positions,uv,indices,active,same})=>{
    const n=positions.length/3;
    const buf=input(engine,n*5+indices.length),f=new Float32Array(buf.buffer,buf.byteOffset,buf.length);
    const part=parts[id]??={id,name,min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity],active:false};
    if(active)part.active=true;
    for(let i=0;i<n;i++){
      for(let j=0;j<3;j++){
        const value=positions[i*3+j];
        f[i*5+j]=value;
        if(active){part.min[j]=Math.min(part.min[j],value);part.max[j]=Math.max(part.max[j],value);}
      }
      f[i*5+3]=uv?.[2*i]??0;f[i*5+4]=uv?.[2*i+1]??0;
    }
    buf.set(indices,n*5);
    check(engine.assist_mesh(id,(active?1:0)|(same?2:0)|(keep.has(name)?4:0),n),'部件索引、坐标或 UV 无效，无法生成蒙版');
  });
  for(const p of parts){
    if(!p?.active)continue;
    p.protected=keep.has(p.name);
    p.center=p.min.map((m,i)=>(m+p.max[i])/2);
    p.size=p.min.map((m,i)=>p.max[i]-m);
    const [x,y,z]=p.size;
    const longest=Math.max(x,y,z);
    const round=Math.min(x,y)>.94*Math.max(x,y);
    p.wheel=round&&z<x*1.1&&x>.22&&p.center[1]<1.35&&Math.abs(p.center[2])>z*.5;
    p.axis=p.wheel?2:p.size.indexOf(longest);
    p.barrel=!p.wheel&&x>4*Math.max(y,z)&&Math.min(y,z)>.7*Math.max(y,z)&&p.center[1]>1;
    p.label=p.wheel?'轮组候选':p.barrel?'管状候选':longest<.55?'小件':'部件';
  }
  // Preserve anonymous part names. Matching is a suggestion, never an edit.
  for(const p of parts){
    if(!p?.active||p.label!=='小件'||Math.abs(p.center[2])<.3)continue;
    if(parts.some(q=>q?.active&&q!==p&&q.size.every((n,j)=>Math.abs(n-p.size[j])<.01)&&
      q.center.every((n,j)=>Math.abs((j===2?-n:n)-p.center[j])<.02)))p.label='对称小件';
  }
  return {parts,size};
}
export function similar(parts,seed){
  return parts.filter(p=>p.active&&p.label===seed.label&&p.size.every((n,i)=>
    Math.abs(n-seed.size[i])<=Math.max(.003,Math.max(n,seed.size[i])*(p.wheel ? (i===2 ? .32 : .035) : .08))));
}
export function patternFrame(part,axis){
  const k=axis<0?part.axis:axis,s=part.size;
  return [k,Math.max(.00001,Math.max(s[(k+1)%3],s[(k+2)%3])/2),Math.max(.00001,s[k])];
}
export function render(engine,{parts,size},{selected,kind,axis,center,band,count,view,shared,front,focus,color}){
  const ids=new Set(selected);
  check(ids.size&&selected.every(i=>parts[i]?.active),'请选择当前纹理集中的部件');
  check(patterns[kind]&&views[view]&&[-1,0,1,2].includes(axis)&&Number.isInteger(count)&&count>0&&count<=128&&
    Number.isFinite(center)&&center>=0&&center<=100&&Number.isFinite(band)&&band>0&&band<=100&&/^#[0-9a-f]{6}$/i.test(color),'请检查装饰参数');
  const buf=input(engine,parts.length*10),floats=new Float32Array(buf.buffer,buf.byteOffset,buf.length);
  buf.fill(0);
  for(const p of parts){
    if(!p)continue;
    const i=p.id*10;
    buf[i]=+ids.has(p.id);
    const [direction,radius,len]=p.active?patternFrame(p,axis):[0,1,1];
    floats.set(p.center??[0,0,0],i+1);buf[i+4]=direction;
    floats.set([radius,len,center/100,band/100,kind===3?1:count],i+5);
  }
  check(engine.assist_draw(view,kind,+shared+2*front+4*focus),'投影面积过大或模型坐标异常');
  const mem=engine.memory.buffer,n=width*height,[w,h]=size;
  const mask=new Uint8Array(mem,engine.assist_output(0),w*h);
  const objects=new Uint32Array(mem,engine.assist_output(1),n);
  const texels=new Uint32Array(mem,engine.assist_output(2),n);
  const shade=new Uint8Array(mem,engine.assist_output(3),n);
  const rgba=new Uint8ClampedArray(n*4),rgb=color.slice(1).match(/../g).map(v=>parseInt(v,16));
  let pixels=0,overlap=0,mirror=0,protectedPixels=0,blocked=0;
  for(let i=0;i<mask.length;i++){
    const b=mask[i];if(!(b&1))continue;
    if(b&128)pixels++;
    if(b&4)overlap++;
    if((b&24)===24)mirror++;
    if(b&32)protectedPixels++;
    if(b&64)blocked++;
  }
  const amber=[253,155,57],red=[244,78,82],blue=[78,145,220],gray=[143,148,156],dark=[69,72,78];
  for(let i=0;i<n;i++){
    if(!objects[i])continue;
    const b=mask[texels[i]]??0;
    const ink=texels[i]===0xffffffff||!ids.has(objects[i]-1)?dark:b&32?blue:b&128?rgb:
      !(b&1)?gray:(b&24)===24?red:b&4?amber:gray;
    const light=.32+shade[i]/275;
    for(let j=0;j<3;j++)rgba[4*i+j]=ink[j]*light;
    rgba[4*i+3]=255;
  }
  return {mask,rgba,objects:objects.slice(),pixels,overlap,mirror,protectedPixels,blocked};
}
