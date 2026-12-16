// wt-assets 0.1.6 emits two images from the same N texture. Only accept an
// exact pair bound to this material, never infer N from a colour or slot name.
export function vehicleTextureSources(doc){
  const sources=new Map();
  if(doc.asset?.generator!=='Arachne wt-assets / wt-unpack')return sources;
  const image=info=>doc.images?.[doc.textures?.[info?.index]?.source]?.name;
  for(const mat of doc.materials??[]){
    const ref=mat.extras?.arachneTexture;
    if(!ref||!mat.name)continue;
    const pbr=mat.pbrMetallicRoughness;
    const normal=image(mat.normalTexture);
    const key=typeof normal==='string'&&normal.endsWith('_normal')?normal.slice(0,-7):'';
    const paired=key&&image(pbr?.metallicRoughnessTexture)===key+'_metal_rough';
    const color=typeof ref.key==='string'?ref.key:'';
    const normalFrom=typeof ref.normalKey==='string'?ref.normalKey:paired?key:'';
    sources.set(mat.name,{colorFrom:color,normalFrom,
      colorLoaded:!!color&&image(pbr?.baseColorTexture)===color,
      normalLoaded:!!paired&&key===normalFrom});
  }
  return sources;
}
