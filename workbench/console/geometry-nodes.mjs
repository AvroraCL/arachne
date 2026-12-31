import {Matrix4,Matrix3,Vector3,Box3} from 'three';
import {tangentTransform} from './mesh-corner-data.mjs';
import {markerCopies} from './mesh-operators.mjs';
import {worldMatrix,triangles,nodeParents} from './mesh-glb.mjs';
import {capacity,geometryNodes} from './public/uv-selection-geometry.mjs';

// Use the same face order for both scatter solvers. Only density fields
// need the original corners. Legacy placement consumes xyz without UVs.
export function appendScatterTriangles(result,mesh,matrix,{pivot,uv,corners}){
  const p=new Vector3();
  function point(c){
    p.copy(c.p).applyMatrix4(matrix);
    if(pivot)p.sub(pivot);
    return uv?[p.x,p.y,p.z,c.uv.x,c.uv.y]:[p.x,p.y,p.z];
  }
  for(const face of mesh.faces.values()){
    if(face.length===3&&!face.sourceTriangles){
      result.push([point(face[0]),point(face[1]),point(face[2])]);
      corners?.push(face);
      continue;
    }
    const points=face.map(point);
    for(const [a,b,c] of face.sourceTriangles??triangles(face)){
      result.push([points[a],points[b],points[c]]);
      corners?.push([face[a],face[b],face[c]]);
    }
  }
}

export function planInstances(inputs,op,{doc,part,primitiveCount,hidden}){
  const bounds=new Box3(),world=worldMatrix(doc,op.node),inverse=world.clone().invert();
  let faces=0;
  for(const mesh of inputs){
    faces+=mesh.faces.size;
    for(const face of mesh.faces.values())for(const c of face)bounds.expandByPoint(c.p);
  }
  const pivot=bounds.getCenter(new Vector3()).applyMatrix4(world);
  const surface=[];
  if(op.graph.some(n=>n.type==='scatter')){
    if(!Number.isInteger(op.cutter)||op.node===op.cutter||hidden.has(op.cutter)||!doc.nodes[op.cutter])
      throw Error('请选择另一个可见物体作为散布表面');
    const target=worldMatrix(doc,op.cutter);
    for(let i=0;i<primitiveCount(op.cutter);i++){
      appendScatterTriangles(surface,part(op.cutter,i),target,{pivot});
    }
  }
  const rows=geometryNodes({nodes:op.graph,triangles:surface,budget:op.shared?capacity.faces:Math.floor(capacity.faces/Math.max(1,faces))});
  const local=new Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z).multiply(world);
  const toLocal=new Matrix3().setFromMatrix4(inverse);
  return rows.map(([x,y,z,angle,s])=>{
    // Pure translation needs no pivot or normal transform, including on scaled parents.
    if(angle===0&&s===1)return {offset:new Vector3(x,y,z).applyMatrix3(toLocal)};
    const m=new Matrix4().makeRotationY(angle).scale(new Vector3(s,s,s))
      .setPosition(pivot.x+x,pivot.y+y,pivot.z+z).premultiply(inverse).multiply(local);
    return {m,normal:new Matrix3().getNormalMatrix(m)};
  });
}

export function matrixOf({m,offset}){
  return m??new Matrix4().makeTranslation(...offset.toArray());
}

export function shareInstances(doc,node,transforms){
  const obj=doc.nodes[node],parent=nodeParents(doc).get(node);
  if(obj.skin!=null||obj.children?.length||obj.camera!=null)throw Error('共享实例需要无子物体的静态网格');
  const siblings=parent==null?doc.scenes[doc.scene??0].nodes:doc.nodes[parent].children;
  if(!siblings.includes(node))throw Error('未找到原件所在的场景');
  const local=worldMatrix(doc,node);
  if(parent!=null)local.premultiply(worldMatrix(doc,parent).invert());
  const names=new Set(doc.nodes.map(o=>o.name)),copies=[];
  for(const [i,t] of transforms.entries()){
    const matrix=local.clone().multiply(matrixOf(t)).toArray();
    if(!i){
      delete obj.translation;delete obj.scale;delete obj.rotation;obj.matrix=matrix;
      continue;
    }
    const id=doc.nodes.length,base=(obj.name||'实例')+'_'+id;
    let name=base,j=1;while(names.has(name))name=base+'_'+j++;
    names.add(name);
    // glTF node weights override the mesh defaults shared by all instances.
    const instance={name,matrix,mesh:obj.mesh};
    if(obj.weights)instance.weights=obj.weights.slice();
    doc.nodes.push(instance);siblings.push(id);
    copies.push({from:node,node:id,name,sourceName:obj.name??''});
  }
  return copies;
}

export function generateInstances(inputs,op,context){
  // Legacy preview clients expand every copy, so enforce the expanded face budget.
  const transforms=planInstances(inputs,{...op,shared:false},context);
  realizeInstances(inputs,transforms,context);
}

export function realizeInstances(inputs,transforms,context){
  for(const mesh of inputs){
    const original=[...mesh.faces],marks=markerCopies(mesh);
    for(const [i,{m,normal,offset}] of transforms.entries()){
      if(!i&&offset?.lengthSq()===0)continue;
      const ids=new Map(),orient=m&&tangentTransform(m);
      for(const [faceId,face] of original){
        const next=face.map(c=>{
          if(!ids.has(c.id))ids.set(c.id,i?mesh.nextVertex++:c.id);
          const p=c.p.clone(),n=c.n?.clone();
          if(offset)p.add(offset);
          else{p.applyMatrix4(m);n?.applyNormalMatrix(normal);}
          const corner={...c,id:ids.get(c.id),p,n};
          if(orient&&c.extra?.TANGENT)corner.extra=orient(c.extra);
          if(context.traceStep!=null&&i)corner.lineage=(c.lineage??c.p.toArray().join(','))+'@'+context.traceStep+':'+i;
          return corner;
        });
        if(face.sourceTriangles)next.sourceTriangles=face.sourceTriangles;
        mesh.faces.set(i?mesh.nextFace++:faceId,next);
      }
      if(i)marks(ids);
    }
  }
}
