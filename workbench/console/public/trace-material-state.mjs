import {traceMapChannels} from './trace-map-usage.mjs';

// Material.version tracks shader recompilation, not uniform edits. Keep values
// in their original precision and compare in place, without stringifying
// vectors, serializing userData, or ever reading pixels in a scene scan.
const maps=[...traceMapChannels,'bumpMap','aoMap','anisotropyMap','thicknessMap','lightMap','displacementMap','envMap'];

// Each table belongs to one consumer. A new instance always gets a fresh
// revision, even when its properties equal a previously released material.
export function traceMaterialRevisions(){
  const cache=new WeakMap();
  let serial=0;
  return material=>{
    let entry=cache.get(material);
    if(!entry){entry={values:[],revision:0};cache.set(material,entry);}
    const {values}=entry;
    let i=0,changed=false;
    function add(value){
      if(!Object.is(values[i],value)){changed=true;values[i]=value;}
      i++;
    }
    add(material.version);add(material.roughness);add(material.metalness);
    add(material.aoMapIntensity);add(material.emissiveIntensity);add(material.ior);add(material.transmission);
    add(material.opacity);add(material.alphaTest);add(material.transparent);
    add(material.side);add(material.flatShading);add(material.vertexColors);
    add(material.clearcoat);add(material.clearcoatRoughness);add(material.sheen);
    add(material.sheenRoughness);add(material.iridescence);add(material.iridescenceIOR);
    add(material.specularIntensity);add(material.attenuationDistance);add(material.thickness);
    add(material.anisotropy);add(material.anisotropyRotation);add(material.matte);
    add(material.castShadow);add(material.density);
    add(!!material.userData?.arachneGlass);
    function color(value){add(value?.r);add(value?.g);add(value?.b);}
    color(material.color);color(material.emissive);color(material.attenuationColor);
    color(material.specularColor);color(material.sheenColor);
    add(material.normalScale?.x);add(material.normalScale?.y);
    add(material.clearcoatNormalScale?.x);add(material.clearcoatNormalScale?.y);
    add(material.iridescenceThicknessRange?.[0]);add(material.iridescenceThicknessRange?.[1]);
    for(const key of maps){
      const texture=material[key];
      if(!texture)continue;
      add(key);add(texture.id);
      add(texture.version);add(texture.source?.version);add(texture.channel);
      add(texture.colorSpace);add(texture.wrapS);add(texture.wrapT);add(texture.flipY);
      add(texture.matrixAutoUpdate);
      if(texture.matrixAutoUpdate){
        add(texture.rotation);add(texture.center.x);add(texture.center.y);
        add(texture.offset.x);add(texture.offset.y);add(texture.repeat.x);add(texture.repeat.y);
      }else if(texture.matrix){
        const e=texture.matrix.elements;
        for(let j=0;j<9;j++)add(e[j]);
      }
    }
    if(changed||!entry.revision||values.length!==i){
      entry.revision=++serial;
      values.length=i;
    }
    return entry.revision;
  };
}
