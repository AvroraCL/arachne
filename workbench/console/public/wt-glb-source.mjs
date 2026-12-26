import {vehicleTextureSources,vehicleTargets} from './vehicle-texture-source.mjs';

// Read only the tightly packed subset emitted by wt-assets. Reject transformed,
// sparse or renamed resources instead of guessing their UV or channel semantics.
export function originalRegions(buffer){
  const view=new DataView(buffer);
  const check=(ok,msg='当前模型不符合 wt-assets 原始 GLB 格式')=>{if(!ok)throw Error(msg);};
  const u32=i=>view.getUint32(i,true);
  check(buffer.byteLength>=28&&u32(0)===0x46546c67&&u32(4)===2&&u32(8)===buffer.byteLength&&u32(16)===0x4e4f534a);
  const end=20+u32(12),base=end+8;
  check(base<=buffer.byteLength&&u32(end+4)===0x004e4942&&base+u32(end)===buffer.byteLength);
  const gltf=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,end-20)));
  const sources=vehicleTextureSources(gltf);
  check(sources.size,'需要带内嵌贴图的战雷导入模型');
  function bytes(id){
    const v=gltf.bufferViews[id],start=v?.byteOffset??0;
    check(v?.buffer===0&&!v.byteStride&&Number.isSafeInteger(start)&&start>=0&&
      Number.isSafeInteger(v.byteLength)&&v.byteLength>0&&base+start+v.byteLength<=buffer.byteLength);
    return new Uint8Array(buffer,base+start,v.byteLength);
  }
  function attribute(id,uv){
    const a=gltf.accessors[id];
    check(a&&!a.sparse&&!a.byteOffset&&!a.normalized&&a.type===(uv?'VEC2':'SCALAR')&&a.componentType===(uv?5126:5125));
    const data=bytes(a.bufferView);
    check(data.length===a.count*(uv?8:4));
    return data;
  }
  function image(binding){
    const texture=gltf.textures[binding?.index],img=gltf.images[texture?.source];
    check(!binding?.texCoord&&!binding?.extensions&&texture?.sampler==null&&img?.mimeType==='image/png'&&!img.uri);
    return bytes(img.bufferView);
  }
  function maps(slot,includeNormal){
    const source=sources.get(slot);
    check(source?.colorLoaded,'未找到 '+slot+' 的内嵌颜色原图');
    check(!includeNormal||source.normalLoaded,'未找到 '+slot+' 成对的 N 图来源');
    const index=gltf.materials.findIndex(m=>m.name===slot);
    check(index>=0&&gltf.materials.filter(m=>m.name===slot).length===1,'材质名称重复，请先检查材质绑定');
    const mat=gltf.materials[index],pbr=mat.pbrMetallicRoughness;
    const images=[image(pbr.baseColorTexture)];
    if(includeNormal)images.push(image(mat.normalTexture),image(pbr.metallicRoughnessTexture));
    return {images,index,source};
  }
  function dimensions(data){
    const png=new DataView(data.buffer,data.byteOffset,data.length);
    check(data.length>=33&&png.getUint32(0)===0x89504e47&&png.getUint32(4)===0x0d0a1a0a&&
      png.getUint32(8)===13&&png.getUint32(12)===0x49484452,'原图 PNG 头无效');
    return [png.getUint32(16),png.getUint32(20)];
  }
  function collect(slots,objects){
    const wanted=new Set(objects),seen=new Set(),used=new Set(),others=new Set();
    const meshes=[];
    for(const node of gltf.nodes){
      const protect=objects===null||wanted.has(node.name);
      check(!seen.has(node.name),'原始物体重名，无法安全保护');
      seen.add(node.name);
      for(const p of gltf.meshes[node.mesh]?.primitives??[]){
        if(!slots.has(p.material)){
          if(protect&&gltf.materials[p.material]?.name)others.add(gltf.materials[p.material].name);
          continue;
        }
        check((p.mode??4)===4);
        const uv=attribute(p.attributes.TEXCOORD_0,true),indices=attribute(p.indices,false);
        meshes.push({uv,indices,protect});
        if(protect)used.add(node.name);
      }
    }
    check(!objects||objects.every(name=>seen.has(name)),'部分合集成员不在原始模型中，请重新核对');
    check(used.size,'所选合集没有使用当前纹理集的物体');
    return {meshes,count:used.size,others:[...others]};
  }
  function regions(slot,objects,includeNormal){
    check(Array.isArray(objects),'请指定保护对象');
    const {images,index,source}=maps(slot,includeNormal);
    const slots=new Set([index]);
    gltf.materials.forEach((mat,i)=>{
      const ref=sources.get(mat.name);
      if(ref?.colorLoaded&&ref.colorFrom===source.colorFrom&&
        (!includeNormal||ref.normalLoaded&&ref.normalFrom===source.normalFrom))slots.add(i);
    });
    return {images,source,...collect(slots,objects)};
  }
  // A color alias can have its own N map and vice versa. Reserve the union
  // of all users of this particular plane, independent of protection rules.
  regions.padding=(slot,material)=>{
    const {index,source}=maps(slot,false),slots=new Set([index]);
    const key=material?'normalFrom':'colorFrom';
    if(source[key])gltf.materials.forEach((mat,i)=>{
      if(sources.get(mat.name)?.[key]===source[key])slots.add(i);
    });
    return collect(slots,null).meshes;
  };
  regions.targets=(slot,normal)=>{
    const {images}=maps(slot,normal);
    const normalSize=normal?dimensions(images[1]):null;
    if(normal&&dimensions(images[2]).some((v,i)=>v!==normalSize[i]))throw Error('N 图通道尺寸不一致');
    return vehicleTargets({colorSize:dimensions(images[0]),normalSize},normal);
  };
  regions.geometry=(slot,visit)=>{
    const {source,index}=maps(slot,false),seen=new Set();
    const floats=(id,type,dim)=>{
      const a=gltf.accessors[id];
      check(a&&!a.sparse&&!a.byteOffset&&!a.normalized&&a.type===type&&a.componentType===5126);
      const b=bytes(a.bufferView);
      check(b.length===a.count*dim*4&&b.byteOffset%4===0);
      return new Float32Array(buffer,b.byteOffset,b.length/4);
    };
    for(const [id,node] of gltf.nodes.entries()){
      check(node.name&&!seen.has(node.name)&&!node.children&&!node.matrix&&!node.translation&&
        !node.rotation&&!node.scale&&node.skin==null,'仅支持未变换、无重名的原始战雷部件');
      seen.add(node.name);
      for(const p of gltf.meshes[node.mesh].primitives){
        check((p.mode??4)===4&&!p.targets);
        const ref=sources.get(gltf.materials[p.material]?.name);
        const same=ref?.colorFrom===source.colorFrom;
        const positions=floats(p.attributes.POSITION,'VEC3',3);
        const uv=same?floats(p.attributes.TEXCOORD_0,'VEC2',2):null;
        const b=attribute(p.indices,false);
        check(b.byteOffset%4===0&&(!uv||positions.length*2===uv.length*3));
        visit({id,name:node.name,material:gltf.materials[p.material]?.name,positions,uv,indices:new Uint32Array(buffer,b.byteOffset,b.length/4),
          active:p.material===index,same});
      }
    }
  };
  return regions;
}

export async function originalBuffer(id,model){
  const res=await fetch('/api/projects/'+id+'/viewport',{cache:'no-store'});
  if(!res.ok)throw Error('无法核对原始模型');
  const meta=await res.json();
  if(!meta.modelSha256||model&&model!==meta.modelSha256)throw Error('模型已更换，请重新设置原图保护');
  const url=new URL(meta.modelUrl,location.href);
  if(url.origin!==location.origin||!url.pathname.startsWith('/api/projects/'+id+'/viewport/files/'))
    throw Error('模型来源不匹配');
  const data=await fetch(url);
  if(!data.ok)throw Error('无法读取原始 GLB');
  const buffer=await data.arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');
  if(hash!==meta.modelSha256)throw Error('原始模型指纹不匹配');
  return {model:hash,buffer};
}

export function rasterUV(encoder,meshes,size){
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const [width,height]=Array.isArray(size)?size:[size,size];
  const ptr=encoder.protection_rect(width,height);
  check(ptr,'UV 蒙版尺寸无效');
  function input(length){
    const addr=encoder.protection_buffer(length);
    check(addr,'原始数据块过大');
    return new Uint8Array(encoder.memory.buffer,addr,length);
  }
  for(const {uv,indices,protect} of meshes){
    const dest=input(uv.length+indices.length);
    dest.set(uv);dest.set(indices,uv.length);
    check(encoder.protection_mesh(uv.length,protect),'UV 或三角形索引无效');
  }
  return {mask:new Uint8Array(encoder.memory.buffer,ptr,width*height),check,input};
}
