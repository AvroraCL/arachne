// Adapter for three-gpu-pathtracer 0.0.24. ATTR_UV is already RGBA32F.
// Put a second coordinate pair in zw, and a per-map selector in the unused
// fourth component of its first affine row. No new sampler or geometry copy.
import {ClampToEdgeWrapping,MirroredRepeatWrapping} from 'three';
import {writeTraceOcclusion} from './trace-occlusion.mjs';
import {traceMapChannels} from './trace-map-usage.mjs';

// The tracer deduplicates sources by UUID + color space. Two glTF
// samplers of the same image still need independent edge addressing.
const axis=mode=>mode===ClampToEdgeWrapping?1:mode===MirroredRepeatWrapping?2:0;
export const traceWrapCode=t=>axis(t.wrapS)+3*axis(t.wrapT);
const sourceKey=t=>t.source.uuid+':'+t.colorSpace;

const uvChannels=[...traceMapChannels,'aoMap'];
const incompatible='路径追踪的 UV 属性或材质布局已变化，请检查渲染器版本';
const requireLayout=value=>{if(!value)throw Error(incompatible);};

export function installSecondaryUv(shader){
  const {MATERIAL_PIXELS:pixels,ATTR_UV:layer}=shader.defines;
  const shaderText=shader.fragmentShader;
  const affine='textureTransform[0] = vec3(row1.r, row2.r, 0.0);';
  const axisY='textureTransform[1] = vec3(row1.g, row2.g, 0.0);';
  const pair='textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz )';
  const read='vec2 uv = '+pair+'.xy;';
  requireLayout(pixels===47&&layer===2&&shaderText.includes(affine)&&shaderText.includes(axisY)&&shaderText.split(read).length===3&&
    shaderText.includes('uint firstTextureTransformIdx = i + 15u;'));
  const offsets=new Map();
  for(const [,name,n] of shaderText.matchAll(/m\.(\w+)Transform = m\.\1 == - 1 .*readTextureTransform\( tex, firstTextureTransformIdx(?: \+ (\d+)u)? \);/g))
    offsets.set(name,(15+Number(n??0))*4+3);
  requireLayout(offsets.size===16&&traceMapChannels.every(name=>offsets.has(name))&&
    [...offsets.values()].every(offset=>offset<pixels*4)&&new Set(offsets.values()).size===16);
  const flags=traceMapChannels.map(key=>offsets.get(key));
  let samples=0;
  const source=shaderText.replace(affine,'textureTransform[0] = vec3(row1.r, row2.r, mod(row1.a,2.));')
    .replace(axisY,'textureTransform[1] = vec3(row1.g, row2.g, floor(0.5 * row1.a));')
    .replaceAll(read,'vec4 arachneUv = '+pair+'; vec2 uv = arachneUv.xy;')
    .replace(/material\.(\w+)Transform \* vec3\( uv, 1 \)/g,(_,name)=>{
      requireLayout(offsets.has(name));samples++;
      const matrix='material.'+name+'Transform';
      const coords=matrix+' * vec3((ARACHNE_SECONDARY_UV != 0 && '+matrix+'[0].z > 0.5) ? arachneUv.zw : uv, 1)';
      return 'vec3(('+coords+').xy, '+matrix+'[1].z)';
    });
  requireLayout(samples===20); // sixteen surface and four shadow lookups
  shader.fragmentShader=source;
  shader.defines.ARACHNE_SECONDARY_UV=0;
  shader.defines.ARACHNE_ALIAS_WRAP=0;
  const table=shader.materials,update=table.updateFrom;
  table.updateFrom=function(materials,textures){
    const changed=update.call(this,materials,textures);
    const indices=new Map();
    textures.forEach((texture,i)=>indices.set(sourceKey(texture),i));
    let active=false,dirty=false,aliases=false,ao=false;
    const supportsAo='ARACHNE_AO' in shader.defines;
    for(let i=0;i<materials.length;i++){
      const material=materials[i];
      for(let j=0;j<(supportsAo?uvChannels:traceMapChannels).length;j++){
        const key=uvChannels[j],map=material[key];
        if(key==='aoMap'&&(!map?.isTexture||material.isMeshBasicMaterial||material.aoMapIntensity===0)){
          if(writeTraceOcclusion(this.image.data,i*pixels*4,null))dirty=true;
          continue;
        }
        if(!map?.isTexture)continue;
        let value=Number(map.channel>0);
        if(value)active=true;
        const mode=traceWrapCode(map),index=indices.get(sourceKey(map));
        if(index!==undefined&&mode!==traceWrapCode(textures[index])){
          value+=2*(1+mode);
          aliases=true;
        }
        if(key==='aoMap'){
          ao=true;
          if(writeTraceOcclusion(this.image.data,i*pixels*4,map,index,material.aoMapIntensity??1,value))dirty=true;
          continue;
        }
        const k=i*pixels*4+flags[j];
        if(this.image.data[k]!==value){this.image.data[k]=value;dirty=true;}
      }
    }
    if(dirty&&!changed)this.needsUpdate=true;
    if(supportsAo)shader.setDefine('ARACHNE_AO',Number(ao));
    shader.setDefine('ARACHNE_SECONDARY_UV',Number(active));
    shader.setDefine('ARACHNE_ALIAS_WRAP',Number(aliases));
    return changed||dirty;
  };
}

// The generator merges visible meshes in UUID order. Use the generator's
// own ordering, including repeated geometry. The BVH changes face indices,
// never vertex order. Read normalized/interleaved inputs via BufferAttribute.
export function updateSecondaryUv(engine){
  const shader=engine._pathTracer.material;
  if(!shader.defines.ARACHNE_SECONDARY_UV)return;
  const table=shader.attributesArray,{data,width,height,depth}=table.image;
  const generator=engine._generator,merger=generator.staticGeometryGenerator;
  requireLayout(typeof merger?._getMeshes==='function'&&table.internalFormat==='RGBA32F'&&depth===4&&
    data instanceof Float32Array&&table.isDataArrayTexture);
  const count=generator.geometry.attributes.position.count;
  let vertex=0,dirty=false;
  for(const mesh of merger._getMeshes()){
    const attrs=mesh.geometry.attributes;
    let channel=0;
    for(const material of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
      for(const name of shader.defines.ARACHNE_AO?uvChannels:traceMapChannels){
        if(name==='aoMap'&&(material.isMeshBasicMaterial||material.aoMapIntensity===0))continue;
        const map=material[name];
        if(!map?.isTexture||!map.channel)continue;
        if(channel&&channel!==map.channel)throw Error('同一网格使用了多套附加 UV。路径追踪支持 UV0 与一套附加 UV，请先合并其余通道');
        channel=map.channel;
      }
    }
    const end=vertex+attrs.position.count;
    requireLayout(end<=count);
    if(channel){
      const attr=attrs['uv'+channel];
      if(!attr||attr.count!==attrs.position.count||attr.itemSize!==2)
        throw Error('路径追踪缺少贴图使用的 TEXCOORD_'+channel+'，请核对材质和网格 UV');
      let j=width*height*8+vertex*4+2;
      for(let i=0;i<attr.count;i++,j+=4){
        const u=Math.fround(attr.getX(i)),v=Math.fround(attr.getY(i));
        if(data[j]===u&&data[j+1]===v)continue;
        data[j]=u;data[j+1]=v;dirty=true;
      }
    }
    vertex=end;
  }
  requireLayout(vertex===count&&vertex<=width*height);
  if(dirty){
    // Preserve a pending full update. Restrict a resident partial upload to
    // the existing dirty layers and the UV layer.
    if(table.layerUpdates?.size||engine._renderer.properties.get(table).__version===table.version)
      table.addLayerUpdate?.(2);
    table.needsUpdate=true;
  }
}
