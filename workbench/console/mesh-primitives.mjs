// Install the Rust generator's original accessor data once per shape during replay.
import {primitiveGlb} from './primitive-model.mjs';
import {unpack} from './mesh-glb.mjs';
import {modelTemplates} from './public/model-templates.mjs';

export const primitiveKey=op=>op.shape+(op.uvLayout===3?':metric':'')+':'+(op.segments??48)+':'+(op.scale??1);

export async function prepareScenePrimitives(file,steps){
  const shapes=new Map(steps.filter(step=>step.type==='addPrimitive').map(step=>[primitiveKey(step),step]));
  const templates=new Map(),chunks=[file.bin];
  let length=file.bin.length;
  for(const [key,step] of shapes){
    const template=unpack(await primitiveGlb(step.shape,step.uvLayout===3,step));
    const {doc,bin}=template,viewOffset=file.doc.bufferViews.length,accessorOffset=file.doc.accessors.length;
    const padding=(4-length%4)%4;
    length+=padding;
    for(const view of doc.bufferViews)file.doc.bufferViews.push({...view,byteOffset:length+(view.byteOffset??0)});
    for(const accessor of doc.accessors)file.doc.accessors.push({...accessor,bufferView:accessor.bufferView+viewOffset});
    chunks.push(Buffer.alloc(padding),bin);length+=bin.length;
    const primitive=doc.meshes[0].primitives[0];
    for(const key of Object.keys(primitive.attributes))primitive.attributes[key]+=accessorOffset;
    primitive.indices+=accessorOffset;
    templates.set(key,{primitive,material:doc.materials[0]});
  }
  if(shapes.size)file.bin=Buffer.concat(chunks,length);
  return templates;
}

function unusedName(items,base){
  const names=new Set(items.map(item=>item.name));
  let name=base;
  for(let n=1;names.has(name);n++)name=base+'.'+String(n).padStart(3,'0');
  return name;
}

export function appendScenePrimitive(doc,templates,op){
  if(op.node!==doc.nodes.length)throw Error('新增物体与建模记录的节点编号不一致');
  const template=templates.get(primitiveKey(op)),name=unusedName(doc.nodes,modelTemplates[op.shape]);
  const materials=doc.materials??=[];
  let material;
  if(!doc.nodes.length&&doc.asset.extras?.arachneEmptyScene&&materials.length===1){
    // The first mesh takes the new project's unused primary material.
    material=0;
    delete doc.asset.extras.arachneEmptyScene;
  }else{
    const materialName=unusedName(materials,name+'材质');
    material=materials.push({...template.material,name:materialName,extras:{sourceMaterial:materialName}})-1;
  }
  const mesh=doc.meshes.push({name,primitives:[{...structuredClone(template.primitive),material}]})-1;
  const [x,y,z]=op.position;
  doc.nodes.push({name,mesh,translation:[x,z,-y]});
  (doc.scenes[doc.scene??0].nodes??=[]).push(op.node);
  return name;
}
