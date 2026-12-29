import {selectionPage} from './uv-edit-scope.mjs';
import {uvBounds} from './uv-topology.mjs';

export function markingLabel(selected,set){
  return (selected?'从所选 UV 创建参数化图形':'新建参数化图形')+(set?'（涂装 UV 1）':'');
}

// Parameters and measurements always address TEXCOORD_0. Both layouts come
// from the same GLB revision, so they must use exactly the same index stream.
// Read the selected corners directly, without building a second UV topology.
function paintFrames(mesh,mode,selected,vertices,paint){
  const frames=new Map();
  const mismatch=()=>{throw Error('选区与涂装 UV 1 无法一一对应，请切换到 UV 1 重新选择');};
  if(mesh.layout.length!==paint.length)mismatch();
  let triangle=0;
  for(const [i,part] of mesh.layout.entries()){
    const target=paint[i],n=part.corners.length;
    if(part.node!==target.node||part.primitive!==target.primitive||target.corners.length!==n||
      part.indices?.length!==n||target.indices?.length!==n)mismatch();
    const owners=new Map(),points=mode<2?new Map():null;
    for(let j=0;j<n;j+=3){
      const {ids,island,face}=mesh.triangles[triangle++];
      const destination=target.islands[j/3],key=mode===3?island:0;
      if(!Number.isInteger(destination)||destination<0||part.faces?.[j/3]!==target.faces?.[j/3])mismatch();
      for(let k=0;k<3;k++)if(part.indices[j+k]!==target.indices[j+k])mismatch();
      if(mode===3){
        // A merged island must not silently expand the selection or receive
        // two different graphics. A split would duplicate a single graphic.
        const owner=selected.has(island)?island:-1;
        if(owners.has(destination)&&owners.get(destination)!==owner)mismatch();
        owners.set(destination,owner);
        if(owner===-1)continue;
      }else if(mode===2&&!selected.has(face))continue;
      for(let k=0;k<3;k++){
        if(mode<2&&!vertices.has(ids[k]))continue;
        const id=target.corners[j+k];
        if(points){
          if(points.has(ids[k])&&points.get(ids[k])!==id)mismatch();
          points.set(ids[k],id);
        }
        if(!target.vertices[id])mismatch();
        const [u,v]=target.vertices[id];
        if(!Number.isFinite(u)||!Number.isFinite(v)||u<0||u>1||v<0||v>1)
          throw Error('对应的涂装区域超出 UV 1 的 1001 瓦片，请切换到 UV 1 重新选择');
        let frame=frames.get(key);
        if(!frame){frame={part:i,destination,box:[u,v,u,v]};frames.set(key,frame);}
        if(frame.part!==i||frame.destination!==destination)mismatch();
        const box=frame.box;
        box[0]=Math.min(box[0],u);box[1]=Math.min(box[1],v);
        box[2]=Math.max(box[2],u);box[3]=Math.max(box[3],v);
      }
    }
  }
  if(frames.size!==(mode===3?selected.size:1))mismatch();
  return mode===3?[...selected].map(id=>frames.get(id).box):[frames.get(0).box];
}

export function markingRegions(mesh,mode,selected,vertices,paint){
  if(!vertices.size)return [];
  // The marking tool writes one shared 0–1 mask. Never crop a mixed
  // selection to the remaining part of 1001 and offer that as the target.
  if(!paint&&selectionPage(mesh,vertices)!==1001)
    throw Error('参数化图形仅支持涂装 UV 1 的瓦片 1001，请只选择 1001 内的区域');
  const regions=paint?paintFrames(mesh,mode,selected,vertices,paint):
    (mode===3?[...selected].map(i=>mesh.groups[3][i]):[vertices]).map(ids=>{
      const {center:[x,y],width:w,height:h}=uvBounds(mesh.points,ids);
      return [x-w/2,y-h/2,x+w/2,y+h/2].map(v=>Math.max(0,Math.min(1,v)));
    });
  if(regions.some(([l,t,r,b])=>r-l<1/4096||b-t<1/4096))throw Error('请先选中有面积的 UV 区域');
  return regions;
}
