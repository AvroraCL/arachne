import {vehicleTextureSources} from './vehicle-texture-source.mjs';

// Read only the tightly packed subset emitted by wt-assets. Reject transformed,
// sparse or renamed resources instead of guessing their UV or channel semantics.
export function readOriginalModel(buffer){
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
  return (encoder,slot,objects,size,includeNormal)=>{
    const source=sources.get(slot);
    check(source?.colorLoaded,'未找到 '+slot+' 的内嵌颜色原图');
    check(!includeNormal||source.normalLoaded,'未找到 '+slot+' 成对的 N 图来源');
    const index=gltf.materials.findIndex(m=>m.name===slot);
    check(index>=0&&gltf.materials.filter(m=>m.name===slot).length===1,'材质名称重复，请先检查材质绑定');
    const mat=gltf.materials[index],pbr=mat.pbrMetallicRoughness;
    const images=[image(pbr.baseColorTexture)];
    if(includeNormal)images.push(image(mat.normalTexture),image(pbr.metallicRoughnessTexture));
    const wanted=new Set(objects),seen=new Set(),used=new Set(),others=new Set();
    const ptr=encoder.protection_reset(size);
    check(ptr,'保护蒙版尺寸无效');
    function input(length){
      const addr=encoder.protection_buffer(length);
      check(addr,'原始数据块过大');
      return new Uint8Array(encoder.memory.buffer,addr,length);
    }
    for(const node of gltf.nodes){
      const protect=wanted.has(node.name);
      check(!seen.has(node.name),'原始物体重名，无法安全保护');
      seen.add(node.name);
      for(const p of gltf.meshes[node.mesh]?.primitives??[]){
        if(p.material!==index){
          if(protect&&gltf.materials[p.material]?.name)others.add(gltf.materials[p.material].name);
          continue;
        }
        check((p.mode??4)===4);
        const uv=attribute(p.attributes.TEXCOORD_0,true),indices=attribute(p.indices,false);
        const dest=input(uv.length+indices.length);
        dest.set(uv);dest.set(indices,uv.length);
        check(encoder.protection_mesh(uv.length,protect),'UV 或三角形索引无效，已停止保护');
        if(protect)used.add(node.name);
      }
    }
    check(objects.every(name=>seen.has(name)),'部分合集成员不在原始模型中，请重新核对');
    check(used.size,'所选合集没有使用当前纹理集的物体');
    const mask=new Uint8Array(encoder.memory.buffer,ptr,size*size);
    let pixels=0,overlap=0;
    for(const value of mask){pixels+=value&1;if(value===3)overlap++;}
    check(pixels,'当前尺寸下没有可保护的 UV 像素');
    return {mask,pixels,overlap,count:used.size,others:[...others],source,restore(){
      images.forEach((data,plane)=>{
        input(data.length).set(data);
        check(encoder.protection_restore(plane),'无法从导入原图恢复 '+slot+' 的通道');
      });
    }};
  };
}

export async function loadOriginalModel(id,model){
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
  return {model:hash,prepare:readOriginalModel(buffer)};
}
