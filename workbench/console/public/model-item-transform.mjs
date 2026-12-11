import {Box3,Euler,MathUtils,Matrix4,Quaternion,Vector3} from 'three';
import {worldAxes} from './paint-model-transform.mjs';

const basis=new Matrix4().makeRotationFromQuaternion(worldAxes),inverse=basis.clone().invert();

// Constrain the proposed parent-local matrix in the same Z-up channels the inspector displays.
export function protectItemTransform(start,next,mask,order){
  const local=inverse.clone().multiply(next).multiply(basis);
  const initial=inverse.clone().multiply(start).multiply(basis);
  if(mask&0x1f8){
    const beforeQ=new Quaternion(),afterQ=new Quaternion(),beforeS=new Vector3(),afterS=new Vector3();
    initial.decompose(new Vector3(),beforeQ,beforeS);
    local.decompose(new Vector3(),afterQ,afterS);
    if(mask&56 && beforeQ.angleTo(afterQ)>1e-7){
      const intrinsic=order.split('').reverse().join('');
      const before=new Euler().setFromQuaternion(beforeQ,intrinsic),after=new Euler().setFromQuaternion(afterQ,intrinsic);
      for(const [i,axis] of ['x','y','z'].entries())if(mask&(8<<i))after[axis]=before[axis];
      const correction=new Quaternion().setFromEuler(after).multiply(afterQ.invert());
      const position=new Vector3().setFromMatrixPosition(local);
      local.premultiply(new Matrix4().makeRotationFromQuaternion(correction)).setPosition(position);
    }
    for(let i=0;i<3;i++)if(mask&(64<<i)){
      const factor=beforeS.getComponent(i)/afterS.getComponent(i);
      if(Number.isFinite(factor))for(let r=0;r<3;r++)local.elements[4*i+r]*=factor;
    }
  }
  for(let i=0;i<3;i++)if(mask&(1<<i))local.elements[12+i]=initial.elements[12+i];
  return next.copy(basis).multiply(local).multiply(inverse);
}

// The inspector uses Blender's Z-up axes; glTF stores Y-up parent-local matrices.
export function itemTransform(node,order='XYZ'){
  node.updateWorldMatrix(true,false);
  const local=inverse.clone().multiply(node.matrix).multiply(basis);
  const pos=new Vector3(),rot=new Quaternion(),scale=new Vector3();
  local.decompose(pos,rot,scale);
  // Blender names extrinsic orders; Three names the equivalent intrinsic order in reverse.
  const intrinsic=order.split('').reverse().join('');
  const euler=new Euler().setFromQuaternion(rot,intrinsic);
  const bounds=new Box3();
  function collect(part,matrix){
    if(part.isMesh){
      if(!part.geometry.boundingBox)part.geometry.computeBoundingBox();
      bounds.union(part.geometry.boundingBox.clone().applyMatrix4(matrix));
    }
    for(const child of part.children)if(child.userData.modelingId===undefined)collect(child,matrix.clone().multiply(child.matrix));
  }
  collect(node,inverse);
  const world=node.matrixWorld.clone().multiply(basis);
  const dimensions=bounds.getSize(new Vector3()).multiply(new Vector3().setFromMatrixScale(world));
  return {local,intrinsic,position:pos.toArray(),rotation:[euler.x,euler.y,euler.z].map(MathUtils.radToDeg),scale:scale.toArray(),dimensions:dimensions.toArray()};
}

export function itemTransformDelta(start,parent,kind,index,value){
  if(!Number.isFinite(value))throw Error('请输入有效数值');
  const previous=start[kind][index],next=start.local.clone();
  if(kind==='position')next.elements[12+index]=value;
  else if(kind==='rotation'){
    const angles=start.rotation.map(MathUtils.degToRad);
    const before=new Matrix4().makeRotationFromEuler(new Euler(...angles,start.intrinsic));
    angles[index]=MathUtils.degToRad(value);
    const rotation=new Matrix4().makeRotationFromEuler(new Euler(...angles,start.intrinsic)).multiply(before.invert());
    next.premultiply(rotation).copyPosition(start.local);
  }else{
    if(!previous||Math.abs(value)<1e-6||kind==='dimensions'&&value<0)throw Error('尺寸与缩放须保持非零，尺寸须为正数');
    for(let row=0;row<3;row++)next.elements[4*index+row]*=value/previous;
  }
  const frame=parent.clone().multiply(basis),world=frame.clone().multiply(start.local);
  if(Math.abs(world.determinant())<1e-12)throw Error('物体变换矩阵不可逆');
  return frame.multiply(next).multiply(world.invert());
}
