import {Vector3} from 'three';

// Freeze the geometric reference, not the camera. Orbit/zoom only rebuilds
// the projection. Use the same local metres as the mesh operator.
export function gestureFrame(mesh,op,center){
  const pos=mesh.geometry.attributes.position;
  const point=i=>new Vector3().fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
  const [a,b]=op.type==='loop'?op.edge.map(point):[];
  if(a)center=a.clone().lerp(b,.5);
  const scale=mesh.matrixWorld.getMaxScaleOnAxis()||1;
  let tip;
  if(op.type==='extrude'){
    const normal=new Vector3(),index=mesh.geometry.index;
    const vertex=i=>point(index?index.getX(i):i);
    for(const i of op.triangles){
      const p=vertex(i*3);
      normal.add(vertex(i*3+1).sub(p).cross(vertex(i*3+2).sub(p)));
    }
    if(op.axis)normal.set(...{X:[1,0,0],Y:[0,0,-1],Z:[0,1,0]}[op.axis]);
    tip=center.clone().addScaledVector(normal.normalize(),scale);
  }
  return (camera,bounds)=>{
    camera.updateMatrixWorld();
    const project=p=>{
      const v=p.clone().project(camera);
      return [bounds.left+(1+v.x)*bounds.width/2,bounds.top+(1-v.y)*bounds.height/2];
    };
    const [cx,cy]=project(center);
    const [x,y]=a?project(a):[cx,cy],[u,v]=project(b??tip??center);
    const depth=camera.isPerspectiveCamera?Math.abs(center.clone().applyMatrix4(camera.matrixWorldInverse).z):1;
    const mm=2000*depth/(bounds.height*camera.projectionMatrix.elements[5]*scale);
    return {cx,cy,ax:u-x,ay:v-y,mm};
  };
}
