import {capacity,repeatTriangleIndices} from './public/uv-selection-geometry.mjs';
import {accessorRange,worldMatrix,polygonNormal,triangles} from './mesh-glb.mjs';

// Count corners once. Keep raw float/uint buffers throughout an indexed
// preview instead of retaining boxed arrays alongside the encoded response.
function indexedPreview(mesh,binary){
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
  if(binary)return {encoding:'binary32',positions,normals,uvs,indices,affected};
  return packedAttributes(positions,normals,uvs,indices,affected);
}
function packedAttributes(positions,normals,uvs,indices,affected){
  const pack=v=>Buffer.from(v.buffer).toString('base64');
  return {encoding:'indexed32',positions:pack(positions),normals:pack(normals),uvs:pack(uvs),
    indices:pack(indices),affected:pack(affected)};
}

export function previewGeometry(mesh,indexed,binary=false){
  if(indexed)return indexedPreview(mesh,binary);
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

// Repeated triangles have invariant UVs and face order. Stream directly from
// the double precision cage so repeated offsets round only once, as on save.
export function repeatPreview(mesh,axis,mm,copies,mirror,binary=false,gpu=false){
  if(!Number.isFinite(mm)||Math.abs(mm)>1e7||Math.abs(mm)<1e-6&&!(mirror&&mm===0))return null;
  const faces=[...mesh.faces.values()];
  const count=faces.length*copies,step=mm/1000;
  if(binary&&gpu){
    const packed=indexedPreview({...mesh,affected:null},true);
    return {...packed,cornerRows:true,instances:{axis,step,copies,mirror}};
  }
  if(faces.some(f=>f.length!==3||f.sourceTriangles||f.some(c=>!c.n)))return null;
  const positions=new Float32Array(count*9),normals=new Float32Array(count*9),uvs=new Float32Array(count*6);
  const indices=new Uint32Array(count*3),affected=new Uint32Array(count-faces.length);
  const component='xyz'[axis];
  for(let i=0;i<faces.length;i++){
    const f=faces[i];
    polygonNormal(f);
    for(let k=0;k<3;k++){
      const {p,n,uv}=f[k],offset=i*3+k;
      p.toArray(positions,offset*3);n.toArray(normals,offset*3);uv.toArray(uvs,offset*2);
      indices[offset]=offset;
    }
  }
  for(let j=1;j<copies;j++){
    const base=j*faces.length;
    if(!mirror){
      positions.copyWithin(base*9,0,faces.length*9);
      normals.copyWithin(base*9,0,faces.length*9);
      uvs.copyWithin(base*6,0,faces.length*6);
    }
    for(let i=0;i<faces.length;i++){
      affected[base+i-faces.length]=base+i;
      for(let k=0;k<3;k++){
        const c=faces[i][mirror?2-k:k],offset=(base+i)*3+k;
        indices[offset]=offset;
        if(mirror){
          c.p.toArray(positions,offset*3);c.n.toArray(normals,offset*3);c.uv.toArray(uvs,offset*2);
          normals[offset*3+axis]*=-1;
          positions[offset*3+axis]=2*step-c.p[component];
        }else positions[offset*3+axis]=c.p[component]+j*step;
      }
    }
  }
  return binary?{encoding:'binary32',positions,normals,uvs,indices,affected}:packedAttributes(positions,normals,uvs,indices,affected);
}

// Untouched indexed GLBs can go straight to preview without expanding every
// triangle into editable JS corners. Unsupported layouts use the cage path.
export function previewIndexedCopies({doc,bin},op,gpu=false){
  const {node,primitive,axis,type,clip,uniqueMaterial}=op,mirror=type==='mirror';
  const owner=doc.nodes[node],parts=doc.meshes[owner?.mesh]?.primitives;
  if(!parts||parts.length!==1||primitive!==0||owner.skin!=null||clip||uniqueMaterial||op.disabled)return;
  const [part]=parts,a=part.attributes;
  if(part.targets||part.extensions||part.extras?.arachneFaceGroups||(part.mode??4)!==4||
    part.indices==null||a.NORMAL==null||a.TEXCOORD_0==null||Object.keys(a).length!==3)return;
  const dim='XYZ'.indexOf(axis),copies=mirror?2:op.count;
  if(!['X','Y','Z'].includes(axis)||!Number.isInteger(copies)||copies<2||copies>128)return;
  const m=worldMatrix(doc,node).elements,scale=Math.hypot(...m.slice(4*dim,4*dim+3));
  const step=op.mm/scale/1000;
  if(!Number.isFinite(step)||Math.abs(step)>1e4||Math.abs(step)<1e-9&&!(mirror&&step===0))return;
  const faces=doc.accessors[part.indices]?.count/3;
  if(!Number.isInteger(faces)||faces*copies>capacity.faces)return;
  const flat=(id,type)=>accessorRange(doc,id,type,bin.length).flatValues(bin);
  const p=flat(a.POSITION,'VEC3'),n=flat(a.NORMAL,'VEC3'),uv=flat(a.TEXCOORD_0,'VEC2');
  if(!(p instanceof Float32Array)||p.length!==n.length||uv.length*3!==p.length*2||p.length>faces*9)return;
  const ids=doc.accessors[part.indices];
  if(ids.normalized||![5121,5123,5125].includes(ids.componentType))return;
  // Preserve tightly packed unsigned indices through the Rust validation
  // pass. Do not widen a million triangle indices to boxed or f64 values.
  const range=accessorRange(doc,part.indices,'SCALAR',bin.length);
  const offset=bin.byteOffset+range.offset;
  const Type=ids.componentType===5125?Uint32Array:ids.componentType===5123?Uint16Array:Uint8Array;
  const width=Type.BYTES_PER_ELEMENT;
  const source=range.length===ids.count*width&&offset%width===0
    ?new Type(bin.buffer,offset,ids.count):range.flatValues(bin);
  const indices=repeatTriangleIndices(p,source,gpu?1:copies,mirror);
  if(gpu){
    const packed={encoding:'binary32',positions:p,normals:n,uvs:uv,indices,affected:new Uint32Array(),
      stepPerMm:1/(scale*1000),instances:{axis:dim,step,copies,mirror}};
    return {faceCount:faces*copies,visibleParts:[{node,primitive,replaceNode:true,materialName:doc.materials?.[part.material]?.name,packed}]};
  }
  const positions=new Float32Array(p.length*copies),normals=new Float32Array(n.length*copies);
  const uvs=new Float32Array(uv.length*copies),affected=new Uint32Array(faces*(copies-1));
  for(let i=0;i<affected.length;i++)affected[i]=faces+i;
  for(let j=0;j<copies;j++){
    const offset=j*p.length;
    positions.set(p,offset);normals.set(n,offset);uvs.set(uv,j*uv.length);
    if(j)for(let i=dim;i<p.length;i+=3){
      positions[offset+i]=mirror?2*step-p[i]:p[i]+step*j;
      if(mirror)normals[offset+i]=-n[i];
    }
  }
  const packed={encoding:'binary32',positions,normals,uvs,indices,affected};
  return {faceCount:faces*copies,visibleParts:[{node,primitive,replaceNode:true,materialName:doc.materials?.[part.material]?.name,packed}]};
}
