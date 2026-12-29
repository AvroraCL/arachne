import {quadPatch} from './mesh-quad-patch.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';
import {combinePrimitives} from './mesh-boolean.mjs';
import {worldMatrix} from './mesh-glb.mjs';
import {editMesh,edgeRows,bevelSelection} from './mesh-operators.mjs';

// A reflected object reverses the winding-derived normal, but never width.
export function metricEdit(op,metric){
  if(metric.determinant()<0){
    if(op.type==='extrude'&&!op.axis)return {...op,mm:-op.mm};
    if(op.type==='inset'&&op.depth)return {...op,depth:-op.depth};
  }
  return op;
}

export function joinMarkedParts(inputs){
  const mesh=combinePrimitives(inputs);
  // Remap both marker sets before cutting. A cut crossing a material
  // border must split the markers on both sides in merged vertex space.
  for(const field of ['seams','sharpEdges']){
    const marks=inputs.flatMap((input,i)=>(input[field]??[]).map(edge=>edge.map(id=>mesh.bindings[i].local.get(id))));
    if(marks.length)mesh[field]=marks;
  }
  return mesh;
}

export function splitMaterialSlots(mesh,inputs,slot,before){
  for(const input of inputs){
    input.faces=new Map();input.affected=before?new Set():undefined;
    if(mesh.temporaryUV)input.temporaryUV=true;
    input.nextFace=mesh.nextFace;input.nextVertex=mesh.nextVertex;
    for(const field of ['seams','sharpEdges'])if(mesh[field])input[field]=mesh[field];
  }
  for(const [id,face] of mesh.faces){
    const input=inputs[mesh.slots.get(id)??slot];
    if(!input)throw Error('重划后的材质映射无效');
    input.faces.set(id,face);
    if(before&&!before.has(face))input.affected.add(face);
  }
  if(inputs.some(p=>!p.faces.size))throw Error('此操作将移除整个材质槽');
}

// Evaluate each owner in its own metric frame. Join coincident material borders
// only for the operation, then put surviving polygons back into their slots.
export function editAcrossMeshes(op,{doc,primitiveCount,part,transform,reserveAtlas,finishAtlas,indexSelection,onWidth}){
  const output=[];
  for(const [node,targets] of Map.groupBy(op.targets,t=>t.node)){
    if(doc.nodes[node]?.mesh==null)throw Error('选中的物体没有网格');
    const inputs=Array.from({length:primitiveCount(node)},(_,i)=>part(node,i));
    if(op.type==='gridFill'){
      const layouts=inputs.map(m=>JSON.stringify(Object.entries(m.faces.values().next().value[0].extra??{}).map(([k,v])=>[k,v.length]).sort()));
      if(new Set(layouts).size>1)throw Error('材质分区的 UV 或颜色通道不同');
    }
    const mesh=joinMarkedParts(inputs),selected=new Set(),slot=targets[0].primitive;
    if(!inputs[slot])throw Error('材质槽已变化');
    mesh.material=inputs[slot].material;
    mesh.triFaces=[];mesh.renderIds=[];
    for(const t of targets){
      const input=inputs[t.primitive],binding=mesh.bindings[t.primitive];
      if(!input)throw Error('材质槽已变化');
      for(const row of t.triangles??[]){
        const id=binding.ids.get(input.triFaces[row]);
        if(id==null)throw Error('面选区已变化');
        mesh.triFaces.push(id);selected.add(id);
      }
      for(const row of t.edge??[]){
        const id=binding.local.get(input.renderIds[row]);
        if(id==null)throw Error('边选区已变化');
        mesh.renderIds.push(id);
      }
    }
    const first=mesh.nextFace,before=new Set(mesh.faces.values()),metric=worldMatrix(doc,node).setPosition(0,0,0);
    let width;
    if(op.type==='quadPatch')quadPatch(mesh,selected);
    else{
      if(op.type!=='loop')reserveAtlas(node,slot,mesh,op.uvLayout);
      transform(mesh,metric);
      width=editMesh(mesh,{...metricEdit(op,metric),
        triangles:mesh.triFaces.map((_,i)=>i),edge:mesh.renderIds.map((_,i)=>i)});
      if(op.type==='bevel')onWidth?.(width);
      transform(mesh,metric.invert());
    }
    if(mesh.faces.size>capacity.faces)throw Error('结果超过 本机 '+capacity.faces+' 面预算');
    splitMaterialSlots(mesh,inputs,op.type==='quadPatch'?undefined:slot,before);
    if(mesh.atlasPlan)for(const input of inputs)finishAtlas(node,input,mesh.atlasPlan);
    for(const [primitive,input] of inputs.entries()){
      indexSelection(input);
      if(op.type==='bevel'||op.type==='gridFill'){
        const pick=bevelSelection(input,first);
        if(pick.edges.length)output.push({node,primitive,...pick});
        continue;
      }
      const triangles=[];
      input.triFaces.forEach((id,i)=>{if(selected.delete(id))triangles.push(i);});
      if(op.type==='loop'){
        if(width.has(primitive))output.push({node,primitive,edges:edgeRows(input,width.get(primitive))});
      }else if(triangles.length||primitive===slot)output.push({node,primitive,triangles});
    }
  }
  return output;
}
