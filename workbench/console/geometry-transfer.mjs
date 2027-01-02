import {Matrix3,Vector3} from 'three';
import {projector} from './public/surface-sampler.mjs';
import {polygonNormal,triangles} from './mesh-glb.mjs';
import {attributeKey} from './geometry-attributes.mjs';

// Pick a triangle in world space (including nonuniform object scales), then
// interpolate its actual corners so a UV seam never averages unrelated sides.
export function transferSurface(parts,src,world,{channel,name,mix}){
  if(!mix)return;
  const key=channel==='named'?attributeKey(name):channel==='color'?'COLOR_0':null;
  const xyz=[],rows=[],p=new Vector3(),source=world.clone().multiply(src.matrix);
  const normal=new Matrix3().getNormalMatrix(src.matrix);
  for(const mesh of src.parts)for(const face of mesh.faces.values()){
    const flat=channel==='normal'?polygonNormal(face):null;
    for(const tri of triangles(face))for(const i of tri){
      const c=face[i],v=key?c.extra?.[key]:channel==='normal'?(c.n??flat).clone().applyNormalMatrix(normal).toArray():c.uv.toArray();
      if(!v||rows.length&&rows[0].length!==v.length)throw Error('源网格缺少一致的属性 '+key);
      rows.push(v);p.copy(c.p).applyMatrix4(source).toArray(xyz,xyz.length);
    }
  }
  if(!rows.length)throw Error('来源没有可用面');
  const sample=projector(xyz);
  for(const mesh of parts){
    for(const face of mesh.faces.values()){
      const flat=channel==='normal'?polygonNormal(face):null;
      for(const c of face){
        const {ids,weights}=sample(p.copy(c.p).applyMatrix4(world));
        const old=key?c.extra?.[key]:channel==='normal'?(c.n??flat).toArray():c.uv.toArray();
        if(old&&old.length!==rows[0].length)throw Error('源和目标属性分量不一致');
        const values=rows[ids[0]].map((_,j)=>(1-mix)*(old?.[j]??(key==='COLOR_0'?1:0))+
          mix*ids.reduce((s,id,k)=>s+weights[k]*rows[id][j],0));
        if(key)c.extra={...c.extra,[key]:values};
        else{
          if(channel==='uv')c.uv=c.uv.clone().fromArray(values);
          else{
            const n=new Vector3().fromArray(values);
            c.n=n.lengthSq()>1e-14?n.normalize():(c.n??flat).clone();
          }
          if(c.extra?.TANGENT){c.extra={...c.extra};delete c.extra.TANGENT;}
        }
      }
    }
    if(key)mesh.channelNames=[...new Set([...(mesh.channelNames??[]),key])];
    else if(mesh.channelNames?.includes('TANGENT')){
      mesh.channelNames=mesh.channelNames.filter(k=>k!=='TANGENT');mesh.staleTangent=true;
    }
  }
}
