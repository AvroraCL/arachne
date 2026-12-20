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
  function regions(slot,objects,includeNormal){
    const {images,index,source}=maps(slot,includeNormal);
    const slots=new Set([index]);
    gltf.materials.forEach((mat,i)=>{
      const ref=sources.get(mat.name);
      if(ref?.colorLoaded&&ref.colorFrom===source.colorFrom&&
        (!includeNormal||ref.normalLoaded&&ref.normalFrom===source.normalFrom))slots.add(i);
    });
    const wanted=new Set(objects),seen=new Set(),used=new Set(),others=new Set();
    const meshes=[];
    for(const node of gltf.nodes){
      const protect=wanted.has(node.name);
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
    check(objects.every(name=>seen.has(name)),'部分合集成员不在原始模型中，请重新核对');
    check(used.size,'所选合集没有使用当前纹理集的物体');
    return {images,meshes,count:used.size,others:[...others],source};
  }
  regions.targets=(slot,normal)=>{
    const {images}=maps(slot,normal);
    const normalSize=normal?dimensions(images[1]):null;
    if(normal&&dimensions(images[2]).some((v,i)=>v!==normalSize[i]))throw Error('N 图通道尺寸不一致');
    return vehicleTargets({colorSize:dimensions(images[0]),normalSize},normal);
  };
  return regions;
}
