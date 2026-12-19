import {polygonNormal,triangles} from './mesh-glb.mjs';

// Count corners once. Keep raw float/uint buffers throughout an indexed
// preview instead of retaining boxed arrays alongside the encoded response.
function indexedPreview(mesh){
  let size=0,count=0,marked=0;
  for(const face of mesh.faces.values()){
    size+=face.length;
    const n=face.sourceTriangles?.length??face.length-2;
    count+=n;
    if(mesh.affected?.has(face))marked+=n;
  }
  const positions=new Float32Array(size*3),normals=new Float32Array(size*3),uvs=new Float32Array(size*2);
  const indices=new Uint32Array(count*3),affected=new Uint32Array(marked);
  let row=0,j=0,k=0;
  for(const face of mesh.faces.values()){
    const base=row,normal=polygonNormal(face),highlight=mesh.affected?.has(face);
    for(const c of face){
      const {p,uv}=c,n=c.n??normal;
      positions[row*3]=p.x;positions[row*3+1]=p.y;positions[row*3+2]=p.z;
      normals[row*3]=n.x;normals[row*3+1]=n.y;normals[row*3+2]=n.z;
      uvs[row*2]=uv.x;uvs[row*2+1]=uv.y;row++;
    }
    if(face.length===3&&!face.sourceTriangles){
      if(highlight)affected[k++]=j/3;
      indices[j++]=base;indices[j++]=base+1;indices[j++]=base+2;
    }else for(const [a,b,c] of triangles(face)){
      if(highlight)affected[k++]=j/3;
      indices[j++]=base+a;indices[j++]=base+b;indices[j++]=base+c;
    }
  }
  const pack=v=>Buffer.from(v.buffer).toString('base64');
  return {encoding:'indexed32',positions:pack(positions),normals:pack(normals),uvs:pack(uvs),
    indices:pack(indices),affected:pack(affected)};
}

export function previewGeometry(mesh,indexed){
  if(indexed)return indexedPreview(mesh);
  const positions=[],normals=[],uvs=[],affected=[];
  for(const face of mesh.faces.values()){
    const normal=polygonNormal(face);
    for(const tri of triangles(face)){
      if(mesh.affected?.has(face))affected.push(positions.length/9);
      for(const i of tri){
        const c=face[i];
        positions.push(c.p.x,c.p.y,c.p.z);
        normals.push(...(c.n??normal).toArray());
        uvs.push(c.uv.x,c.uv.y);
      }
    }
  }
  return {positions,normals,uvs,affected};
}
