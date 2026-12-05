import {polygonNormal,triangles} from './mesh-glb.mjs';

export function previewGeometry(mesh,indexed){
  const positions=[],normals=[],uvs=[],indices=[],affected=[];
  for(const face of mesh.faces.values()){
    const base=positions.length/3,normal=polygonNormal(face);
    const append=c=>{
      positions.push(c.p.x,c.p.y,c.p.z);
      normals.push(...(c.n??normal).toArray());
      uvs.push(c.uv.x,c.uv.y);
    };
    if(indexed)face.forEach(append);
    for(const tri of triangles(face)){
      if(mesh.affected?.has(face))affected.push(indexed?indices.length/3:positions.length/9);
      for(const i of tri){
        if(indexed)indices.push(base+i);
        else append(face[i]);
      }
    }
  }
  if(!indexed)return {positions,normals,uvs,affected};
  const pack=(values,Type)=>Buffer.from(Type.from(values).buffer).toString('base64');
  return {encoding:'indexed32',positions:pack(positions,Float32Array),normals:pack(normals,Float32Array),
    uvs:pack(uvs,Float32Array),indices:pack(indices,Uint32Array),affected:pack(affected,Uint32Array)};
}
