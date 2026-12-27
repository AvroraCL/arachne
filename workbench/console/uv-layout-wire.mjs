import {createHash} from 'node:crypto';
import {accessorRange} from './mesh-glb.mjs';
import {uvMeshColumns} from './public/uv-selection-geometry.mjs';

const validIds=(ids,length)=>ids===undefined||Array.isArray(ids)&&ids.length===length&&
  ids.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=0xffffffff);

// Check the entire material before decoding any rows. Normalized GLB
// attributes and non-standard groups keep the exact JSON route.
export function packedUVLayout(file,slots,attribute,encoding){
  const guide=encoding==='uvGuide32';
  if(!guide&&encoding!=='uvLayout32')return;
  const {doc,bin}=file;
  for(const {part} of slots){
    const pos=doc.accessors[part.attributes.POSITION],uv=doc.accessors[part.attributes[attribute]];
    const ids=part.indices==null?null:doc.accessors[part.indices];
    if(pos?.componentType!==5126||uv?.componentType!==5126||pos.normalized||uv.normalized||
        pos.count!==uv.count||ids&&(ids.normalized||![5121,5123,5125].includes(ids.componentType))||
        !validIds(pos.extras?.arachneVertexGroups,pos.count)||
        !validIds(part.extras?.arachneFaceGroups,(ids??pos).count/3))return;
  }
  const flat=(id,type)=>accessorRange(doc,id,type,bin.length).flatValues(bin);
  const key=createHash('sha256'),parts=[];
  for(const {node,primitive,name,part} of slots){
    const {POSITION,[attribute]:tex}=part.attributes;
    const positions=flat(POSITION,'VEC3'),uv=flat(tex,'VEC2');
    const groups=doc.accessors[POSITION].extras?.arachneVertexGroups;
    const faces=part.extras?.arachneFaceGroups;
    const ids=part.indices==null?Uint32Array.from({length:positions.length/3},(_,i)=>i):
      new Uint32Array(flat(part.indices,'SCALAR'));
    const columns=uvMeshColumns(positions,uv,ids,groups,guide);
    if(!columns)return;
    const {uvs,corners,islands,aliases,pinTopology}=columns;
    key.update(JSON.stringify([node,primitive,pinTopology,faces]));
    const entry={encoding,node,primitive,uvs};
    if(!guide)entry.name=name;
    entry.corners=corners;entry.islands=islands;
    if(!guide){entry.indices=ids;entry.aliases=aliases;}
    if(faces)entry.faces=new Uint32Array(faces);
    parts.push(entry);
  }
  return {pinTopology:key.digest('hex'),parts};
}
