import {polygonNormal} from './mesh-glb.mjs';

export function attributeKey(name){
  if(!/^[\p{L}_][\p{L}\p{N}_-]{0,47}$/u.test(name))throw Error('属性名请使用字母、汉字、数字、下划线或短横线');
  return '_ARACHNE_'+Buffer.from(name).toString('hex').toUpperCase();
}
export function domainCorners(mesh,domain){
  const records=[];
  if(domain==='face')return [...mesh.faces.values()];
  const seen=new Map();
  for(const f of mesh.faces.values())for(const c of f){
    if(domain==='vertex'){
      if(!seen.has(c.id)){const list=[];seen.set(c.id,list);records.push(list);}
      seen.get(c.id).push(c);
    }else records.push([c]);
  }
  return records;
}
export function bindAttributes(field,records){
  if(!field.some(x=>x.type==='named'||x.type==='exists'))return field;

  return field.map(item=>{
    if(item.type!=='named'&&item.type!=='exists')return item;
    const key=attributeKey(item.name);
    if(!records)throw Error('命名属性需要顶点、面或面角输入');
    if(item.type==='exists')return {type:'named',values:records.map(cs=>+cs.every(c=>c.extra?.[key]!=null))};
    return {type:'named',values:records.map(cs=>cs.reduce((sum,c)=>sum+(c.extra?.[key]?.[0]??item.fallback),0)/cs.length)};
  });
}
function projectUV(mesh,n,rows,u,v){
  let index=0;
  for(const f of mesh.faces.values()){
    let axis=n.plane;
    if(axis==='box'){
      const [x,z,y]=polygonNormal(f).toArray().map(Math.abs);
      axis=z>=x&&z>=y?'xy':x>=y?'yz':'xz';
    }
    const a=axis==='yz'?1:0,b=axis==='xy'?1:2;
    for(const c of f){
      const r=rows[index];
      const s=u?.[index]??(r[a]/n.size+.5),t=v?.[index]??(.5-r[b]/n.size);
      if(![s+n.u,t+n.v].every(value=>Number.isFinite(value)&&Math.abs(value)<1e7))throw Error('UV 超出有效范围');
      c.uv.set(s+n.u,t+n.v);
      if(c.extra?.TANGENT){c.extra={...c.extra};delete c.extra.TANGENT;}
      index++;
    }
  }
  if(mesh.channelNames?.includes('TANGENT')){
    mesh.channelNames=mesh.channelNames.filter(k=>k!=='TANGENT');mesh.staleTangent=true;
  }
}
function assign(mesh,material,values,extras){
  if(material===mesh.material)return;
  const selected=new Map();let k=0;
  for(const [id,f] of mesh.faces)if(values[k++]>0)selected.set(id,f);
  if(!selected.size)return;
  if(selected.size===mesh.faces.size){mesh.material=material;return;}
  for(const id of selected.keys())mesh.faces.delete(id);
  extras.push({...mesh,material,faces:selected});
}
export function materialIndex(doc,name){
  const materials=doc.materials??[];
  const index=materials.findIndex(m=>m.name===name||m.extras?.sourceMaterial===name);
  if(!name||index<0)throw Error('工程中找不到材质 '+name+'，请重新选择');
  return index;
}
export async function editAttributes(parts,n,ports,ctx,metric,pivot,sample,meshSamples,row,info){
  if(n.type==='removeAttribute'||n.type==='renameAttribute'){
    const key=attributeKey(n.name),to=n.type==='renameAttribute'?attributeKey(n.destination):null;
    if(key===to)return;
    for(const mesh of parts){
      if(!mesh.channelNames?.includes(key))continue;
      if(to&&mesh.channelNames.includes(to))throw Error('目标属性已存在');
      for(const face of mesh.faces.values())for(const c of face){
        if(!c.extra?.[key])continue;
        c.extra={...c.extra};
        if(to)c.extra[to]=c.extra[key];
        delete c.extra[key];
        if(!Object.keys(c.extra).length)delete c.extra;
      }
      mesh.channelNames=mesh.channelNames.filter(k=>k!==key);
      if(to)mesh.channelNames.push(to);
      if(!mesh.channelNames.length)delete mesh.channelNames;
    }
    return;
  }
  const extras=[],domain=n.type==='material'?'face':n.type==='uv'?'corner':n.domain;
  const target=n.type==='material'?materialIndex(ctx.doc,n.material):-1;
  const inverse=metric.clone().invert();
  let start=0;
  for(const mesh of parts){
    ctx.transform(mesh,metric);
    const rows=[];
    if(domain==='corner'){
      for(const f of mesh.faces.values()){
        const normal=polygonNormal(f);
        for(const c of f)rows.push(row(c.p.clone().sub(pivot),c.n??normal,start+rows.length,c.uv.x,c.uv.y));
      }
    }
    const data=domain==='corner'?rows:meshSamples(mesh,domain,pivot,start);
    const read=name=>sample(ports.get(name),domain,data,info,mesh);
    start+=data.length;
    if(n.type==='uv'){
      projectUV(mesh,n,data,ports.has('u')?await read('u'):null,ports.has('v')?await read('v'):null);
    }else if(n.type==='store'){
      const key=attributeKey(n.name),values=await read('value');
      const records=domainCorners(mesh,domain);
      records.forEach((cs,i)=>{
        const v=Math.fround(values[i]);if(!Number.isFinite(v))throw Error('属性值超出单精度范围');
        for(const c of cs)c.extra={...c.extra,[key]:[v]};
      });
      mesh.channelNames=[...new Set([...(mesh.channelNames??[]),key])];
    }
    ctx.transform(mesh,inverse);
    if(n.type==='material')assign(mesh,target,await read('selection'),extras);
  }
  parts.push(...extras);
}
