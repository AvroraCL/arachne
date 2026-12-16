import fs from 'node:fs/promises';
import path from 'node:path';
import {scratchRoot} from './workbench-scratch.mjs';
import {writeModelGlb} from './paint.mjs';
import {unpack,rows,worldMatrix} from './mesh-glb.mjs';

export async function readPluginMesh(doc,{node,primitive},signal){
  if(![node,primitive].every(n=>Number.isSafeInteger(n)&&n>=0)||doc.source.format!=='glb'||doc.source.preservedSurface)
    throw Error('请选择原生 GLB 物体和网格编号');
  const dir=await fs.mkdtemp(path.join(scratchRoot(),'arachne-mesh-'));
  try{
    const file=await writeModelGlb(doc,{revision:doc.revision},dir,signal);
    const glb=unpack(await fs.readFile(file,{signal})),g=glb.doc;
    const object=g.nodes[node],part=g.meshes[object?.mesh]?.primitives[primitive];
    if(!part||object.skin!=null||part.targets||part.extensions||(part.mode??4)!==4)
      throw Error('请选择静态三角网格');
    const a=part.attributes;
    if(g.accessors[a.POSITION].count>32768||g.accessors[part.indices]?.count>3*65536)
      throw Error('单个网格超过 32768 个顶点或 65536 个三角面');
    const positions=rows(glb,a.POSITION,'VEC3'),uv=rows(glb,a.TEXCOORD_0,'VEC2');
    const normals=a.NORMAL==null?null:rows(glb,a.NORMAL,'VEC3');
    const indices=part.indices==null?positions.map((_,i)=>i):rows(glb,part.indices,'SCALAR',true);
    const triangles=[];
    for(let i=0;i<indices.length;i+=3)triangles.push(indices.slice(i,i+3));
    return {node,primitive,positions,uv,normals,triangles,world:worldMatrix(g,node).toArray(),
      groups:g.accessors[a.POSITION].extras?.arachneVertexGroups??null};
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
