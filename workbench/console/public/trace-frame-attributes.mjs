// Three's AttributesTextureArray stores normals, tangents, UVs and colors
// in four RGBA32F layers. During a BVH refit, equal attribute versions do
// not imply equal data. Compare actual float bits, including signed zero.
const words=array=>new Uint32Array(array.buffer,array.byteOffset,array.length);
const ONE=0x3f800000;

function updateLayer(data,start,end,attribute,keepPair){
  const source=words(attribute.array),stride=attribute.itemSize;
  const alpha=stride===3?ONE:0;
  let i=0,j=start;
  for(;i<source.length;i+=stride,j+=4){
    if(data[j]!==source[i]||data[j+1]!==source[i+1]||
       !keepPair&&(data[j+2]!==(stride===2?0:source[i+2])||
        data[j+3]!==(stride===4?source[i+3]:alpha)))break;
  }
  const tail=start+attribute.count*4;
  if(i===source.length){
    // A smaller mesh can fit the same square. Match the original zero fill.
    while(j<end&&data[j]===0)j++;
    if(j===end)return false;
  }else if(stride===4){
    data.set(source.subarray(i),j);
  }else{
    for(;i<source.length;i+=stride,j+=4){
      data[j]=source[i];data[j+1]=source[i+1];
      if(!keepPair){data[j+2]=stride===2?0:source[i+2];data[j+3]=alpha;}
    }
  }
  data.fill(0,tail,end);
  return true;
}

export function refreshFrameAttributes(texture,attributes,secondary=false){
  const {data,width,height,depth}=texture.image;
  const count=attributes[0]?.count,layer=width*height*4;
  if(!texture.isDataArrayTexture||!texture.addLayerUpdate||texture.internalFormat!=='RGBA32F'||
      !(data instanceof Float32Array)||!count||depth!==4||attributes.length!==depth||
      width!==height||Math.ceil(Math.sqrt(count))!==width||data.length!==layer*depth||
      !attributes.every(a=>a?.isBufferAttribute&&!a.normalized&&!a.isInterleavedBufferAttribute&&
        a.array instanceof Float32Array&&a.count===count&&[2,3,4].includes(a.itemSize)&&a.array.length===count*a.itemSize))
    return false;
  const target=words(data);
  let changed=false;
  for(let i=0;i<depth;i++){
    // The secondary UV writer compares zw separately after the refit.
    const keepPair=secondary&&i===2&&attributes[i].itemSize===2;
    if(updateLayer(target,i*layer,(i+1)*layer,attributes[i],keepPair)){
      texture.addLayerUpdate(i);
      changed=true;
    }
  }
  if(changed)texture.needsUpdate=true;
  return true;
}

// Upstream rebuilds both integer textures on every BVH refit, even for
// simple translations. Compare against their resident CPU arrays without
// allocating a second copy or relying on an attribute version.
function sameIndices(texture,attribute){
  if(!attribute?.isBufferAttribute||attribute.normalized||attribute.isInterleavedBufferAttribute)return false;
  const source=attribute.array,{data,width,height}=texture.image;
  const size=texture.overrideItemSize||attribute.itemSize;
  if((size!==1&&size!==3)||attribute.count*attribute.itemSize!==source.length||
      !(source instanceof Uint32Array||source instanceof Uint16Array||source instanceof Uint8Array)||
      source.constructor!==data?.constructor||!source.length||source.length%size||
      width!==height||width!==Math.ceil(Math.sqrt(source.length/size)))return false;
  const stride=size===3?4:1;
  if(data.length!==width*height*stride)return false;
  let j=0;
  if(size===1){
    for(;j<source.length;j++)if(source[j]!==data[j])return false;
  }else{
    for(let i=0;i<source.length;i+=3,j+=4){
      if(source[i]!==data[j]||source[i+1]!==data[j+1]||source[i+2]!==data[j+2]||data[j+3]!==1)return false;
    }
  }
  for(;j<data.length;j++)if(data[j]!==0)return false;
  return true;
}

export function useFrameAttributes(engine,renderer){
  const {materialIndexAttribute,bvh}=engine._pathTracer.material;
  for(const texture of [materialIndexAttribute,bvh?.index]){
    if(!texture)continue;
    const update=texture.updateFrom;
    texture.updateFrom=function(attribute){
      if(engine.frameReuse&&renderer.properties.get(this).__version===this.version&&sameIndices(this,attribute))return;
      return update.call(this,attribute);
    };
  }
  const table=engine._pathTracer.material.attributesArray,upload=table.updateFrom;
  table.updateFrom=function(...attributes){
    // A new texture, a pending upload, or a lost context needs all layers.
    if(engine.frameReuse&&renderer.properties.get(this).__version===this.version&&
        refreshFrameAttributes(this,attributes,engine._pathTracer.material.defines?.ARACHNE_SECONDARY_UV))return;
    this.clearLayerUpdates?.();
    return upload.apply(this,attributes);
  };
}
