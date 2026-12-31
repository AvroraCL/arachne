import {Vector3} from 'three';

// Ephemeral per-replay marker, never serialized into the mesh recipe.
export const reversedShellFaces=Symbol('reversed extrusion shell faces');
export const copiedRigRow=Symbol('original binding of a copied corner');

// Tangents follow the linear transform. A reflection also changes the
// handedness of the tangent frame. Source attributes may belong to other faces.
export function tangentTransform(matrix){
  const sign=matrix.determinant()<0?-1:1,direction=new Vector3();
  return extra=>{
    const t=extra.TANGENT;
    const out=direction.fromArray(t).transformDirection(matrix).toArray();
    out.push(t[3]*sign);
    return {...extra,TANGENT:out};
  };
}

export function flipTangent(extra){
  const [x,y,z,w]=extra.TANGENT;
  return {...extra,TANGENT:[x,y,z,-w]};
}

// Wall vertices inherit the source positions, skin and colors. Their UVs and
// tangent frames are new. Evaluate morph directions from the displaced wall.
export function shellCornerData(names=[]){
  const tangent=names.includes('TANGENT');
  const uv=names.filter(name=>name.startsWith('TEXCOORD_'));
  const targets=names.filter(name=>/^\$morph_\d+_(NORMAL|TANGENT)$/.test(name));
  const normals=targets.filter(name=>name.endsWith('_NORMAL'));
  if(!tangent&&!uv.length&&!targets.length)return;
  function frame([a,b,c,d]){
    const u=a.clone().sub(b).add(d.clone().sub(c)).normalize();
    const v=c.clone().sub(b).add(d.clone().sub(a));
    return {TANGENT:u,NORMAL:v.cross(u).normalize()};
  }
  return {
    inside(extra){
      if(!tangent&&!normals.length)return extra;
      const next=tangent?flipTangent(extra):{...extra};
      for(const name of normals)next[name]=extra[name].map(v=>-v);
      return next;
    },
    rim(face){
      const attrs={};
      if(tangent||targets.length){
        const base=frame(face.map(c=>c.p));
        if(tangent)attrs.TANGENT=[...base.TANGENT.toArray(),-1];
        for(const name of targets){
          const key=name.replace(/(NORMAL|TANGENT)$/,'POSITION'),kind=name.slice(name.lastIndexOf('_')+1);
          const moved=face[0].extra[key]&&frame(face.map(c=>c.p.clone().add(new Vector3(...c.extra[key]))));
          attrs[name]=moved?.[kind].lengthSq()?moved[kind].sub(base[kind]).toArray():[0,0,0];
        }
      }
      for(const c of face){
        c.extra={...c.extra,...attrs};
        for(const name of uv)c.extra[name]=c.uv.toArray();
      }
    }
  };
}

// Extra glTF streams belong to face corners, never to position-welded IDs.
// Keep them immutable, including across undo, previews and shared cage copies.
export function readCornerData(doc,part,skin,count,read){
  const attrs=part.attributes,streams=[];
  const joints=attrs.JOINTS_0!=null;
  if(joints!==(attrs.WEIGHTS_0!=null)||skin!=null&&(!joints||!doc.skins?.[skin]?.joints?.length))
    throw Error('蒙皮缺少配对的骨骼索引、权重或骨架');
  for(const [name,id] of Object.entries(attrs)){
    if(['POSITION','NORMAL','TEXCOORD_0'].includes(name))continue;
    const a=doc.accessors[id],type=a?.type;
    const valid=/^_ARACHNE_(?:[A-F0-9]{2}){1,192}$/.test(name)?type==='SCALAR'&&a.componentType===5126:
      /^TEXCOORD_[1-9]\d*$/.test(name)?type==='VEC2':
      /^COLOR_\d+$/.test(name)?['VEC3','VEC4'].includes(type):
      ['JOINTS_0','WEIGHTS_0','TANGENT'].includes(name)&&type==='VEC4';
    if(!valid||a.count!==count)throw Error('该网格的顶点属性暂不支持编辑：'+name);
    if(name==='JOINTS_0'&&(![5121,5123].includes(a.componentType)||a.normalized))
      throw Error('蒙皮骨骼索引格式无效');
    streams.push({name,data:read(id,type),size:type==='SCALAR'?1:Number(type[3])});
  }
  for(const [index,target] of (part.targets??[]).entries()){
    if(!target||!Object.keys(target).length)throw Error('形态键为空');
    for(const [key,id] of Object.entries(target)){
      const a=doc.accessors[id];
      if(!['POSITION','NORMAL','TANGENT'].includes(key)||a?.type!=='VEC3'||a.count!==count||a.componentType!==5126)
        throw Error('形态键与网格不匹配');
      streams.push({name:'$morph_'+index+'_'+key,data:read(id,'VEC3'),size:3});
    }
  }
  if(!streams.length)return null;
  return i=>{
    const row={};
    for(const {name,data,size} of streams){
      const values=new Array(size);
      for(let k=0;k<size;k++){
        const value=data[i*size+k];
        if(!Number.isFinite(value))throw Error('顶点属性无效：'+name);
        values[k]=value;
      }
      row[name]=values;
    }
    if(joints){
      if(skin!=null&&row.JOINTS_0.some(j=>j>=doc.skins[skin].joints.length))throw Error('蒙皮骨骼索引越界');
      if(row.WEIGHTS_0.some(w=>w<0)||!row.WEIGHTS_0.some(w=>w>0))throw Error('蒙皮权重无效');
    }
    return row;
  };
}

export function blendData(rows,weights){
  const first=rows[0];
  if(!first)return;
  const out={};
  for(const name in first){
    if(name==='JOINTS_0'||name==='WEIGHTS_0')continue;
    out[name]=first[name].map((_,k)=>rows.reduce((s,row,i)=>s+row[name][k]*weights[i],0));
  }
  if(out.TANGENT){
    const [x,y,z,w]=out.TANGENT,n=Math.hypot(x,y,z);
    out.TANGENT=n?[x/n,y/n,z/n,w<0?-1:1]:first.TANGENT.slice();
  }
  if(first.JOINTS_0){
    const totals=new Map();
    rows.forEach((row,i)=>row.JOINTS_0.forEach((joint,k)=>{
      const w=row.WEIGHTS_0[k]*weights[i];
      if(w>0)totals.set(joint,(totals.get(joint)??0)+w);
    }));
    const top=[...totals].sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,4);
    const total=top.reduce((s,p)=>s+p[1],0);
    if(!total)throw Error('插值后没有有效的蒙皮权重');
    while(top.length<4)top.push([0,0]);
    out.JOINTS_0=top.map(p=>p[0]);out.WEIGHTS_0=top.map(p=>p[1]/total);
  }
  return out;
}

// Match the Rust stencil's child order. A UV seam may have two different
// midpoints even when the position stencil shares one geometric vertex.
export function refineCornerData(rows,levels){
  for(let i=0;i<levels;i++){
    const next=[];
    for(const face of rows){
      const n=face.length;
      const center=blendData(face,Array(n).fill(1/n));
      const mids=face.map((a,j)=>blendData([a,face[(j+1)%n]],[.5,.5]));
      face.forEach((a,j)=>next.push([a,mids[j],center,mids[(j+n-1)%n]]));
    }
    rows=next;
  }
  return rows;
}

export function writeCornerData(mesh,out){
  const sample=mesh.faces.values().next().value?.[0]?.extra;
  if(!sample&&!mesh.channelNames)return {};
  const names=mesh.channelNames??Object.keys(sample);
  let rows=0;
  for(const face of mesh.faces.values())rows+=face.length;
  const channels=names.map(name=>{
    const Type=name==='JOINTS_0'?Uint16Array:Float32Array;
    const size=sample?.[name]?.length;
    return {name,size,buffer:new Type(rows*(size??0))};
  });
  let row=0;
  for(const face of mesh.faces.values())for(const {extra} of face){
    if(!extra||Object.keys(extra).length!==names.length)throw Error('操作无法完整保留附加顶点属性');
    for(const {name,size,buffer} of channels){
      const values=extra[name];
      if(!values||values.length!==size)throw Error('顶点属性不匹配：'+name);
      const offset=row*size;
      for(let j=0;j<size;j++)buffer[offset+j]=values[j];
    }
    row++;
  }
  return Object.fromEntries(channels.map(({name,size,buffer})=>[name,
    out.attribute(buffer,size===1?'SCALAR':'VEC'+size,name==='JOINTS_0'?5123:5126)]));
}
