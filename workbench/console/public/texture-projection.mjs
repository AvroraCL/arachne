import {Box3,Frustum,Matrix4,Mesh,Vector3,Vector4,DoubleSide,BackSide} from 'three';
import {pickingTree} from './model-picking.mjs';

// Keep clipping in each mesh's local coordinates, including near-plane
// crossings. One pixel of padding keeps the broad phase conservative when
// the exact vertex projection below rounds to f32.
function brushClip(canvas,box){
  const w=box.width+2,h=box.height+2;
  return new Matrix4().set(
    canvas.width/w,0,0,(canvas.width-2*box.x-box.width)/w,
    0,canvas.height/h,0,(2*box.y+box.height-canvas.height)/h,
    0,0,1,0,
    0,0,0,1);
}

const bounds=new WeakMap();
function rigidBounds(mesh,position){
  if(mesh.isSkinnedMesh||mesh.isInstancedMesh||mesh.userData.original?.isSkinnedMesh||
     mesh.getVertexPosition!==Mesh.prototype.getVertexPosition||
     mesh.geometry.morphAttributes.position?.length||position.isGLBufferAttribute)return null;
  const version=position.data?.version??position.version;
  let item=bounds.get(position);
  if(!item||item.version!==version){
    item={version,box:new Box3().setFromBufferAttribute(position)};
    bounds.set(position,item);
  }
  return item.box;
}

// Use the same indirect tree as modeling. For wide strokes or while the
// worker is still building, projecting the shared vertex buffer is cheaper.
function brushTriangles(mesh,frustum){
  const tree=pickingTree(mesh);
  if(!tree)return null;
  const limit=Math.min(65536,Math.ceil(mesh.geometry.attributes.position.count/8));
  const candidates=[];
  const wide=tree.shapecast({
    intersectsBounds:box=>frustum.intersectsBox(box),
    intersectsRange(offset,count){
      if(candidates.length+count>limit)return true;
      for(let i=offset;i<offset+count;i++)candidates.push(3*tree.resolveTriangleIndex(i));
      return false;
    }
  });
  // The rasterizer resolves depth ties in source order, never BVH order.
  return wide?null:candidates.sort((a,b)=>a-b);
}

// Pack only faces overlapping the stroke rectangle. Keep non-target geometry
// for occlusion and keep clip w for perspective-correct interpolation in Rust.
export function projectedFaces({root,camera,visible},slot,canvas,box){
  root.updateWorldMatrix(true,true);
  camera.updateMatrixWorld();
  const vp=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const matrix=new Matrix4(),point=new Vector3(),clip=new Vector4();
  const crop=brushClip(canvas,box),local=new Matrix4(),frustum=new Frustum();
  let buffer=new Float32Array(19*512),end=0;
  root.traverseVisible(mesh=>{
    if(!mesh.isMesh||!visible(mesh))return;
    const {index,attributes:{position,uv},groups,drawRange}=mesh.geometry;
    if(!position)return;
    matrix.multiplyMatrices(vp,mesh.matrixWorld);
    const bounds=rigidBounds(mesh,position);
    if(bounds&&!frustum.setFromProjectionMatrix(local.multiplyMatrices(crop,matrix)).intersectsBox(bounds))return;
    const triangles=bounds?brushTriangles(mesh,frustum):null;
    if(triangles?.length===0)return;
    const mirrored=mesh.matrixWorld.determinant()<0;
    const count=triangles?triangles.length*3:position.count;
    const vertices=new Float32Array(count*6);
    for(let k=0,j=0;k<count;k++){
      const i=triangles?index.getX(triangles[Math.floor(k/3)]+k%3):k;
      mesh.getVertexPosition(i,point);
      clip.set(point.x,point.y,point.z,1).applyMatrix4(matrix);
      vertices[j++]=(clip.x+clip.w)*canvas.width/2-box.x*clip.w;
      vertices[j++]=(clip.w-clip.y)*canvas.height/2-box.y*clip.w;
      vertices[j++]=clip.z;vertices[j++]=clip.w;
      vertices[j++]=uv?.getX(i)??0;vertices[j++]=uv?.getY(i)??0;
    }
    const materials=mesh.userData.viewportOriginalMaterials??[mesh.material].flat();
    const length=triangles?count:index?.count??position.count;
    const ranges=materials.length>1?groups:[{start:0,count:length,materialIndex:0}];
    for(const group of ranges){
      const mat=materials[group.materialIndex];
      if(!mat?.visible)continue;
      const target=uv&&(mat.userData.sourceMaterial||mat.name)===slot;
      const stop=Math.min(group.start+group.count,drawRange.start+drawRange.count,length);
      const offset=i=>((index&&!triangles)?index.getX(i):i)*6;
      for(let i=Math.max(group.start,drawRange.start);i+2<stop;i+=3){
        const a=offset(i),b=offset(i+1),c=offset(i+2),v=vertices;
        const aw=v[a+3],bw=v[b+3],cw=v[c+3];
        if(v[a]<0&&v[b]<0&&v[c]<0||v[a+1]<0&&v[b+1]<0&&v[c+1]<0||
           v[a]>aw*box.width&&v[b]>bw*box.width&&v[c]>cw*box.width||
           v[a+1]>aw*box.height&&v[b+1]>bw*box.height&&v[c+1]>cw*box.height)continue;
        if(mat.side!==DoubleSide){
          const winding=v[a]*(v[b+1]*cw-bw*v[c+1])-v[a+1]*(v[b]*cw-bw*v[c])+aw*(v[b]*v[c+1]-v[b+1]*v[c]);
          if((winding>0)!==(mirrored!==(mat.side===BackSide)))continue;
        }
        if(end===buffer.length){
          if(end>=19*524288)throw Error('笔触覆盖的面过多，请放大后绘制');
          const next=new Float32Array(end*2);next.set(buffer);buffer=next;
        }
        buffer[end++]=target?1:0;
        for(const k of [a,b,c])for(let n=0;n<6;n++)buffer[end++]=v[k+n];
      }
    }
  });
  return buffer.subarray(0,end);
}
