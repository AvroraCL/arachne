import {Matrix4,Matrix3,Vector3,Box3} from 'three';
import {markerCopies} from './mesh-operators.mjs';
import {worldMatrix,triangles} from './mesh-glb.mjs';
import {capacity,geometryNodes} from './public/uv-selection-geometry.mjs';

export function generateInstances(inputs,op,{doc,part,primitiveCount,hidden}){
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
      for(const face of part(op.cutter,i).faces.values()){
        const points=face.map(c=>c.p.clone().applyMatrix4(target).sub(pivot).toArray());
        for(const tri of triangles(face))surface.push(tri.map(k=>points[k]));
      }
    }
  }
  const rows=geometryNodes({nodes:op.graph,triangles:surface,budget:Math.floor(capacity.faces/Math.max(1,faces))});
  const local=new Matrix4().makeTranslation(-pivot.x,-pivot.y,-pivot.z).multiply(world);
  const transforms=rows.map(([x,y,z,angle,s])=>{
    const m=new Matrix4().makeRotationY(angle).scale(new Vector3(s,s,s))
      .setPosition(pivot.x+x,pivot.y+y,pivot.z+z).premultiply(inverse).multiply(local);
    return [m,new Matrix3().getNormalMatrix(m)];
  });
  for(const mesh of inputs){
    const original=[...mesh.faces],marks=markerCopies(mesh);
    for(const [i,[m,normal]] of transforms.entries()){
      const ids=new Map();
      for(const [faceId,face] of original){
        const next=face.map(c=>{
          if(!ids.has(c.id))ids.set(c.id,i?mesh.nextVertex++:c.id);
          return {...c,id:ids.get(c.id),p:c.p.clone().applyMatrix4(m),n:c.n?.clone().applyNormalMatrix(normal)};
        });
        if(face.sourceTriangles)next.sourceTriangles=face.sourceTriangles;
        mesh.faces.set(i?mesh.nextFace++:faceId,next);
      }
      if(i)marks(ids);
    }
  }
}
