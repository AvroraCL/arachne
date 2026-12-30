import {bandRows,validMaterialStride} from './material-frame.mjs';
import * as THREE from 'three';
import {liveStride} from './paint-channels.mjs';
import {renderChannel} from './paint-live-raster.mjs';
import {packLiveTextures,packProxyBand,reduceMaterial} from './uv-selection-geometry.mjs';

// Match the GLB channels extracted by glb_texture_maps::convert_maps on the
// first texture-set write. Read only metadata here, never decode images on pick.
export function importedMaterialInputs({meshes=[],materials=[]}){
  const slots=new Map();
  const editable=map=>map&&(map.extensions?.KHR_texture_transform?.texCoord??map.texCoord??0)===0;
  for(const mesh of meshes)for(const primitive of mesh.primitives){
    if(primitive.attributes?.TEXCOORD_0==null)continue;
    const m=materials[primitive.material];
    if(!m?.name||slots.has(m.name))continue;
    const channels=[],pbr=m.pbrMetallicRoughness;
    if(editable(pbr?.baseColorTexture)){
      channels.push('color');
      if(m.alphaMode&&m.alphaMode!=='OPAQUE')channels.push('alpha');
    }
    if(editable(pbr?.metallicRoughnessTexture))channels.push('metallic','roughness');
    if(editable(m.normalTexture))channels.push('normal');
    if(editable(m.occlusionTexture))channels.push('ao');
    const strength=m.extensions?.KHR_materials_emissive_strength?.emissiveStrength??1;
    if(editable(m.emissiveTexture)&&Math.max(...(m.emissiveFactor??[0,0,0]))*strength<=1)channels.push('emission');
    slots.set(m.name,channels);
  }
  return slots;
}

// Linear filtering of the two bytes also interpolates the encoded logarithm.
export function glassIndexTexture(bytes){
  const side=Math.sqrt(bytes.byteLength/2);
  if(!Number.isInteger(side)||!side)throw Error('折射率贴图尺寸无效');
  const map=new THREE.DataTexture(new Uint8Array(bytes),side,side,THREE.RGFormat);
  map.magFilter=THREE.LinearFilter;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.generateMipmaps=true;map.needsUpdate=true;
  return map;
}

function glassShader(shader){
  // Glass is dielectric. Its otherwise unused metalness sampler carries the
  // optical pass, so both renderers use the same UV and texture lifecycle.
  const physical=THREE.ShaderChunk.lights_physical_fragment.replace('material.ior = ior;',`
    #ifdef USE_METALNESSMAP
      vec2 code = texture2D(metalnessMap, vMetalnessMapUv).rg;
      material.ior = max(0.0001, exp2(dot(code, vec2(256., 1.)) * (log2(1001.) / 257.)) - 1.);
    #else
      material.ior = ior;
    #endif
  `);
  shader.fragmentShader=shader.fragmentShader
    .replace('#include <lights_physical_fragment>',physical+`
      float cosI = clamp(dot(normal, normalize(vViewPosition)), 0., 1.);
      bool totalReflection = 1. - cosI*cosI > material.ior*material.ior;
      if(totalReflection) material.specularColor = vec3(1.);
    `)
    .replace('#include <transmission_pars_fragment>',THREE.ShaderChunk.transmission_pars_fragment
      .replace('normalize( refractionVector )','(length(refractionVector)>0. ? normalize(refractionVector) : vec3(0.))'))
    .replace('#include <transmission_fragment>',THREE.ShaderChunk.transmission_fragment
      .replace('material.transmission = transmission;', 'material.transmission = totalReflection ? 0. : transmission;'));
}

// A separate physical variant keeps the imported material intact on undo.
// Copy only standard PBR fields, never the original transmission/alpha masks.
export function glassMaterial(source,surface,material=new THREE.MeshPhysicalMaterial(),indexMap=null){
  const {ior,anisotropy=0,anisotropyRotation=0,filmThickness=0,filmIor=1.33}=surface;
  if(source.isMeshStandardMaterial)THREE.MeshStandardMaterial.prototype.copy.call(material,source);
  else{
    material.name=source.name;material.map=source.map;material.color.copy(source.color);
    material.side=source.side;material.userData={...source.userData};
  }
  material.defines={STANDARD:'',PHYSICAL:''};
  material.clearcoat=surface.coat??0;material.clearcoatRoughness=surface.coatRoughness??0;
  material.sheen=surface.sheen??0;material.sheenColor.setRGB(1,1,1);material.sheenRoughness=surface.sheenRoughness??1;
  if(surface.principled){
    material.transmission=surface.transmission;
    material.ior=ior;
    material.thickness=surface.transmission>0?source.thickness||.01:0;
    material.anisotropy=material.iridescence=0;
    material.onBeforeCompile=THREE.Material.prototype.onBeforeCompile;
    delete material.userData.arachneGlass;
    material.needsUpdate=true;
    return material;
  }
  material.metalness=0;material.metalnessMap=indexMap;
  material.emissive.set(0);material.emissiveMap=null;
  material.alphaTest=0;material.alphaHash=false;material.alphaMap=null;
  material.transparent=false;material.opacity=1;material.depthWrite=true;
  material.transmission=1;material.ior=Math.max(.0001,ior);
  material.anisotropy=Math.abs(anisotropy);
  material.anisotropyRotation=(anisotropyRotation+(anisotropy<0?.25:0))*2*Math.PI;
  material.iridescence=filmThickness>0?1:0;
  material.iridescenceIOR=filmIor;
  material.iridescenceThicknessRange=[filmThickness,filmThickness];
  material.userData.arachneGlass=true;
  material.onBeforeCompile=glassShader;
  // Screen-space refraction needs a finite distance. The path tracer uses
  // geometry for the exit interface when the surface has nonzero thickness.
  material.thickness=source.thickness||.01;
  material.needsUpdate=true;
  return material;
}

// Display-only alternate. The imported PBR material remains available unchanged.
export function createUnlitMaterial(source) {
  const material = new THREE.MeshBasicMaterial({
    color: source.color.clone(),
    map: source.map,
    alphaMap: source.alphaMap,
    side: source.side,
    transparent: source.transparent,
    opacity: source.opacity,
    alphaTest: source.alphaTest,
    alphaHash: source.alphaHash,
    depthWrite: source.depthWrite,
    vertexColors: source.vertexColors,
    toneMapped: false
  });
  material.name = source.name;
  material.userData = {...source.userData};
  return material;
}

// Match the painted channel readout: scalar and tangent-space values are display
// bytes; emissive textures and factors already multiply in linear light.
const sourceSamples = {
  color:'diffuse * texel.rgb',
  roughness:'vec3(diffuse.r * texel.g)',
  metallic:'vec3(diffuse.r * texel.b)',
  ao:'vec3(mix(1.0, texel.r, diffuse.r))',
  alpha:'vec3(diffuse.r * texel.a)',
  height:'vec3(diffuse.r * texel.r)',
  normal:'normalSample',
  emission:'diffuse * texel.rgb'
};

function compileSourceChannel(shader) {
  const channel=this.defines?.ARACHNE_SOURCE_CHANNEL;
  if (!channel) return;
  const painted=this.defines.ARACHNE_PAINTED_CHANNEL;
  // The painted detail texture stores height in R and opacity in G.
  // Painted tangent normals are already the display samples.
  const sample=painted&&channel==='alpha'?'vec3(texel.g)':
    painted&&channel==='normal'?'texel.rgb':sourceSamples[channel];
  const readNormal=channel==='normal'&&!painted ? `
    vec3 normalSample = vec3(0.5, 0.5, 1.0);
    #ifdef USE_MAP
      vec3 tangentNormal = (texel.rgb * 2.0 - 1.0) * vec3(diffuse.rr, 1.0);
      if (dot(tangentNormal, tangentNormal) > 0.0)
        normalSample = normalize(tangentNormal) * 0.5 + 0.5;
    #endif` : '';
  const vertexFactor=channel==='color' ? `
    #if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
      value *= vColor.rgb;
    #endif` : channel==='alpha' ? `
    #ifdef USE_COLOR_ALPHA
      value *= vColor.a;
    #endif` : '';
  shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
    vec4 texel = vec4(1.0);
    #ifdef USE_MAP
      texel = texture2D(map, vMapUv);
    #endif
    ${readNormal}
    vec3 value = ${sample};
    ${vertexFactor}
    diffuseColor.rgb = ${channel==='emission'||channel==='color'?'value':'sRGBTransferEOTF(vec4(value, 1.0)).rgb'};
  `).replace('#include <color_fragment>','');
}

export function inspectSourceChannel(display,base,patch,channel,painted,expanded=false) {
  // The caller has restored the ordinary display factors, maps and alpha first.
  const inspect=Object.hasOwn(sourceSamples,channel);
  display.vertexColors=base.vertexColors && (!inspect || channel==='alpha' || channel==='color');
  if(display.defines){
    delete display.defines.ARACHNE_PAINTED_CHANNEL;
    if(expanded&&channel==='alpha'&&display.vertexColors)display.defines.PAINT_VERTEX_OPACITY=1;
    else delete display.defines.PAINT_VERTEX_OPACITY;
  }
  if (!inspect||expanded) {
    if (display.defines) delete display.defines.ARACHNE_SOURCE_CHANNEL;
    return;
  }
  display.defines??={};
  display.defines.ARACHNE_SOURCE_CHANNEL=channel;
  display.alphaMap=null;
  if(painted){
    display.defines.ARACHNE_PAINTED_CHANNEL=1;
    display.map=painted;
    display.color.setScalar(1);
    return;
  }
  switch (channel) {
    case 'roughness':
      display.map=base.roughnessMap;display.color.setScalar(patch?.roughness??base.roughness??1);break;
    case 'metallic':
      display.map=base.metalnessMap;display.color.setScalar(patch?.metallic??base.metalness??0);break;
    case 'ao':
      display.map=base.aoMap;display.color.setScalar(base.aoMapIntensity??1);break;
    case 'alpha': {
      const usesAlpha=base.transparent||display.alphaTest>0||display.alphaHash;
      display.map=usesAlpha?base.map:null;display.color.setScalar(usesAlpha?base.opacity:1);
      display.vertexColors&&=usesAlpha;break;
    }
    case 'height':
      display.map=base.bumpMap;display.color.setScalar(base.bumpMap?1:.5);break;
    case 'normal':
      display.map=base.normalMap;display.color.setScalar(base.normalScale?.x??1);break;
    case 'emission':
      display.map=base.emissiveMap;
      if(base.emissive)display.color.copy(base.emissive).multiplyScalar(base.emissiveIntensity);
      else display.color.setScalar(0);
  }
}

// Only pigment coverage and the color underneath it are baked into a mark's map.
export function sameSurfaceMarkPixels(a,b) {
  return a?.mark?.coverage === b?.mark?.coverage && (!a?.mark || a.color === b.color);
}

export function applySourceFactors(material,factors,marked=material.userData.markApplied){
  if(!factors)return;
  if(marked)material.color.set(0xffffff);
  else if(factors.color!==undefined)material.color.set(factors.color);
  if('metalness' in material){
    if(factors.metallic!==undefined)material.metalness=factors.metallic;
    if(factors.roughness!==undefined)material.roughness=factors.roughness;
  }
  if(material.isMeshPhysicalMaterial&&factors.transmission!==undefined)material.transmission=factors.transmission;
}

// The inspection texture uses the same sRGB decoding and linear filtering as
// the expanded grayscale display. Select the component before vertex colors.
export const scalarInspectionComponent={metallic:'bbb',roughness:'ggg',ao:'rrr'};
export function installScalarInspection(material){
  const compile=material.onBeforeCompile;
  material.onBeforeCompile=function(shader,renderer){
    compile.call(this,shader,renderer);
    compileSourceChannel.call(this,shader);
    // The expanded opacity view is grayscale in an sRGB display texture.
    // Apply vertex coverage to the scalar, never tint it with vertex RGB.
    if(this.defines?.PAINT_VERTEX_OPACITY)shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`
      #ifdef USE_COLOR_ALPHA
        diffuseColor.rgb = sRGBTransferEOTF(sRGBTransferOETF(diffuseColor) * vColor.a).rgb;
      #endif
    `);
    const component=this.defines?.PAINT_INSPECT_COMPONENT;
    if(component)shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',
      'diffuseColor.rgb = diffuseColor.'+component+';\n#include <color_fragment>');
  };
}

export function livePaintTextureSpaces(channels) {
  const spaces = {color: THREE.SRGBColorSpace, scalar: THREE.NoColorSpace};
  if (channels.includes('normal')) spaces.normal = THREE.NoColorSpace;
  if (channels.includes('height') || channels.includes('alpha')) spaces.detail = THREE.NoColorSpace;
  if (channels.includes('emission')) spaces.emission = THREE.SRGBColorSpace;
  return spaces;
}

export function updateLivePaintTextures(current, size, channels, create) {
  const maps = {};
  let changed = !current;
  for (const [key,space] of Object.entries(livePaintTextureSpaces(channels))) {
    const previous = current?.[key];
    if (previous?.image.width === size) maps[key] = previous;
    else {
      maps[key] = create(space);
      changed = true;
    }
  }
  for (const [key,map] of Object.entries(current || {})) {
    if (maps[key] === map) continue;
    map.dispose();
    changed = true;
  }
  return {maps,changed};
}

// Roughness/metalness/AO share one linear map. Height and opacity share another.
export function fillLivePaintTextures(pixels, size, maps, solo = null, reuseColor = false) {
  const color = maps.color.image.data, scalar = maps.scalar.image.data;
  const detail = maps.detail?.image.data, normal = maps.normal?.image.data, emission = maps.emission?.image.data;
  const stride = liveStride(pixels,size);
  if(!validMaterialStride(stride))throw Error('实时贴图尺寸无效');
  packLiveTextures(pixels,stride,color,scalar,detail,normal,emission,solo,reuseColor);
}

// Chaining high-priority continuations can still starve animation frames.
const yieldToInput=()=>globalThis.scheduler?.postTask?.(()=>{},{priority:'background'})??new Promise(resolve=>setTimeout(resolve,0));

// Extract just the sRGB map with the Rust rasterizer, without expanding all
// the other channels at native resolution. Never expose a partial texture.
export async function prepareLiveColor(pixels,side,create,current,pause=yieldToInput){
  await pause();
  if(!current())return null;
  const map=create(THREE.SRGBColorSpace),data=map.image.data;
  let ready=false;
  try{
    let start=performance.now();
    for(let first=0;first<side*side;first+=side*bandRows){
      if(performance.now()-start>=4){
        await pause();
        if(!current())return null;
        start=performance.now();
      }
      renderChannel(pixels,side,'color',data.subarray(first*4,(first+side*bandRows)*4),first);
    }
    ready=true;
    return map;
  }finally{
    if(!ready)map.dispose();
  }
}

// Only the last reversible change on this GPU texture set is retained.
// Store packed rows rather than retaining a full second mipmapped texture.
const proxyUndo=new WeakMap();
function exchangeRows(maps,spans,buffer,swap){
  let offset=0;
  for(const [key,start,count] of spans){
    const data=maps[key].image.data;
    if(swap){
      for(let i=0;i<count;i++){
        const a=data[start+i];data[start+i]=buffer[offset+i];buffer[offset+i]=a;
      }
    }else buffer.set(data.subarray(start,start+count),offset);
    offset+=count;
  }
}

// Match the full Rust packer's reduction grid. Repack intersecting bands and
// tell Three.js about only the affected rows/columns, including partial cells.
export function patchLivePaintProxy(pixels,side,maps,window){
  const scale=side/maps.scalar.image.width;
  if(maps.color.image.width!==side||![2,4,8].includes(scale)||liveStride(pixels,side)!==15)return false;
  if(window.rows){
    const {rows,bands,channels}=window,spans=[];
    let length=0;
    for(const [key,map] of Object.entries(maps)){
      if(channels&&!channels[key])continue;
      const size=map.image.width,step=side/size;
      for(const band of bands)for(let row=band*bandRows;row<(band+1)*bandRows;row+=step){
        let left=side,right=0;
        for(let i=row;i<row+step;i++){
          if(!rows[2*i+1])continue;
          left=Math.min(left,rows[2*i]);right=Math.max(right,rows[2*i+1]);
        }
        if(!right)continue;
        left=Math.floor(left/step);right=Math.ceil(right/step);
        spans.push([key,(row/step*size+left)*4,(right-left)*4]);
        length+=(right-left)*4;
      }
    }
    const cached=proxyUndo.get(maps);
    if(channels&&cached?.window===window){
      if(cached.current.deref()===pixels)return true;
      exchangeRows(maps,spans,cached.buffer,true);
      cached.current=new WeakRef(pixels);
    }else{
      proxyUndo.delete(maps);
      if(channels&&length<=12*1024*1024&&typeof WeakRef==='function'){
        const buffer=new Uint8Array(length);
        exchangeRows(maps,spans,buffer,false);
        proxyUndo.set(maps,{window,buffer,current:new WeakRef(pixels)});
      }
      // Scalar is the required reduction target of the shared Rust packer.
      const targets=channels?Object.fromEntries(Object.entries(maps)
        .filter(([key])=>channels[key]||key==='scalar')):maps;
      if(length)for(const band of bands)packProxyBand(pixels,side,15,scale,targets,band,rows);
    }
    for(const [key,start,count] of spans)maps[key].addUpdateRange(start,count);
    return true;
  }
  proxyUndo.delete(maps);
  const [x,y,w,h,stride]=window;
  const changed=stride===3?{scalar:maps.scalar}:maps;
  const bytes=bandRows*side*15;
  for(let band=Math.floor(y/bandRows);band*bandRows<y+h;band++)
    packProxyBand(pixels.subarray(band*bytes,(band+1)*bytes),side,15,scale,changed,band,null,null,false,[x,x+w]);
  for(const map of Object.values(changed)){
    const size=map.image.width,step=side/size,left=Math.floor(x/step),right=Math.ceil((x+w)/step);
    for(let row=Math.floor(y/step);row<Math.ceil((y+h)/step);row++)
      map.addUpdateRange((row*size+left)*4,(right-left)*4);
  }
  return true;
}

// Stage only the destination maps, leaving the currently displayed maps intact.
// Native color and reuse both bypass sRGB reduction. In reuse mode the result
// deliberately omits color, so cancelling never disposes the displayed map.
export async function prepareLivePaintProxy(pixels,side,size,channels,create,current,{pause=yieldToInput,colorMode='proxy'}={}){
  const stride=liveStride(pixels,side);
  const inputBytes=bandRows*side*stride,outputBytes=bandRows*size*(size/side)*4;
  if(!validMaterialStride(stride)||!['native','reuse','proxy'].includes(colorMode))throw Error('实时贴图尺寸无效');
  const maps={};
  let ready=false;
  try{
    for(const [key,space] of Object.entries(livePaintTextureSpaces(channels))){
      if(key==='color'&&colorMode==='reuse')continue;
      maps[key]=create(space,key==='color'&&colorMode==='native'?side:size);
    }
    let start=performance.now();
    for(let i=0,offset=0;i<pixels.length;i+=inputBytes,offset+=outputBytes){
      if(i&&(i===inputBytes||performance.now()-start>=4)){
        await pause();
        if(!current())return null;
        start=performance.now();
      }
      const source=colorMode!=='proxy'&&pixels.copyTo?pixels:pixels.subarray(i,i+inputBytes);
      if(colorMode!=='proxy'){
        packProxyBand(source,side,stride,side/size,maps,i/inputBytes);
        continue;
      }
      const band=reduceMaterial(source,side,size,bandRows);
      const out=map=>map?.image.data.subarray(offset,offset+outputBytes);
      packLiveTextures(band,stride,out(maps.color),out(maps.scalar),out(maps.detail),out(maps.normal),out(maps.emission));
    }
    ready=true;
    return maps;
  }finally{
    if(!ready)for(const map of Object.values(maps))map.dispose();
  }
}

// A source-material mark uses a transparent, original-UV pigment map. Preserve
// the source roughness, metalness and optical settings on the same material.
export function compositeSurfaceMark(image,color,existing){
  const canvas=existing?.image||document.createElement('canvas');
  if(!existing){canvas.width=image.width;canvas.height=image.height;}
  const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0);
  if(existing){existing.needsUpdate=true;return existing;}
  const map=new THREE.CanvasTexture(canvas);map.flipY=false;map.colorSpace=THREE.SRGBColorSpace;
  return map;
}

export async function applySurfaceMarks(root,records,urlFor){
  const byName=new Map();
  root.traverse(node=>{if(node.isMesh)for(const material of [node.material].flat()){
    if(records?.[material.name]?.mark){if(!byName.has(material.name))byName.set(material.name,new Set());byName.get(material.name).add(material);}
  }});
  await Promise.all([...byName].map(async([name,materials])=>{
    const factors=records[name],image=await new THREE.ImageLoader().loadAsync(urlFor(factors.mark.coverage));
    for(const material of materials){
      if(material.map)throw Error('附属材质标记当前支持纯色底材：'+name);
      material.map=compositeSurfaceMark(image,factors.color||'#'+material.color.getHexString());
      material.color.set(0xffffff);material.userData.markApplied=true;
    }
  }));
}
