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

// Each imported plane keeps its own aspect ratio. Never infer an N map
// resolution from the colour map (small accessories often differ).
export function vehicleTarget(dimensions){
  if(!Array.isArray(dimensions)||dimensions.length!==2||
    !dimensions.every(n=>Number.isInteger(n)&&n>0&&n<=16384&&!(n&(n-1))))
    throw Error('需要已加载且宽高为 2 的幂的原图，请核对原始贴图');
  const scale=Math.min(2,4096/Math.max(...dimensions));
  const target=dimensions.map(n=>n*scale);
  if(!target.every(Number.isInteger))throw Error('原图比例无法在 4K 内保持');
  return target;
}

export function vehicleTargets({colorSize,normalSize},normal){
  const color=vehicleTarget(colorSize);
  return [color,normal?vehicleTarget(normalSize):color];
}
