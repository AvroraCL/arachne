import {Matrix4,Vector3} from 'three';

// Same Z-up FK channel axes as animation_motion::solve, before the parent pose.
export function boneBasis(bone){
  const basis=new Matrix4();
  if(!bone.local)return basis;
  const y=new Vector3(...bone.tail).sub(new Vector3(...bone.head)).normalize();
  const x=y.clone().cross(Math.abs(y.z)>.999?new Vector3(0,1,0):new Vector3(0,0,1)).normalize();
  x.applyAxisAngle(y,(bone.roll||0)*Math.PI/180);
  return basis.makeBasis(x,y,x.clone().cross(y));
}
