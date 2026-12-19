import {BufferGeometry,InterleavedBuffer,InterleavedBufferAttribute} from 'three';
import {capacity,subdivideCage} from './uv-selection-geometry.mjs';

// Drop internal diagonals only for an authored, single closed boundary.
function boundary(tris){
  if(tris.length===1)return tris;
  const edges=new Map();
  for(const t of tris)for(let j=0;j<3;j++){
    const a=t[j],b=t[(j+1)%3];
    if(!edges.delete(b+','+a))edges.set(a+','+b,[a,b]);
  }
  const ring=new Map(edges.values()),face=[];
  if(ring.size!==edges.size||ring.size<3)return tris;
  let a=ring.keys().next().value;
  while(ring.has(a)){face.push(a);const b=ring.get(a);ring.delete(a);a=b;}
  return !ring.size&&a===face[0]?[face]:tris;
}
export function subdividedGeometry(source,level,shading){
  const {attributes,index,userData}=source,groups=userData.arachneFaceGroups;
  const names=['position',...Object.keys(attributes).filter(n=>/^uv\d*$|^color$/.test(n))];
  const stride=names.reduce((k,n)=>k+attributes[n].itemSize,0);
  const n=index?.count??attributes.position.count;
  // Bound peak allocation even on imported scans.
  if(n*4**(level-1)>capacity.faces*2)return null;
  const previous=shading?.previous;
  const data=new Float64Array(n*(stride+1));
  let k=0;
  function append(i,length){
    data[k++]=length;
    for(const name of names){
      const a=attributes[name];
      for(let j=0;j<a.itemSize;j++)data[k++]=a.getComponent(i,j);
    }
  }
  // Imported triangle soups have no authored diagonals to dissolve.
  if(!groups||groups.length===0){
    const p=attributes.position,uv=attributes.uv;
    if(names.length===2&&p.itemSize===3&&uv?.itemSize===2&&
        [p,uv].every(a=>!a.normalized&&!a.isInterleavedBufferAttribute&&a.array instanceof Float32Array)){
      for(let j=0;j<n;j++){
        const i=index?index.getX(j):j;
        data[k++]=3;
        data[k++]=p.array[3*i];data[k++]=p.array[3*i+1];data[k++]=p.array[3*i+2];
        data[k++]=uv.array[2*i];data[k++]=uv.array[2*i+1];
      }
    }else for(let i=0;i<n;i++)append(index?index.getX(i):i,3);
  }else{
    const faces=new Map();
    for(let i=0;i<n;i+=3){
      const key=groups?.[i/3]??i/3;
      if(!faces.has(key))faces.set(key,[]);
      faces.get(key).push([i,i+1,i+2].map(j=>index?index.getX(j):j));
    }
    for(const tris of faces.values())for(const f of boundary(tris))for(const i of f)append(i,f.length);
  }
  const corners=k/(stride+1),count=corners*6*4**(level-1);
  if(count>capacity.faces*6||count*stride>Math.min(48000000,capacity.faces*64))return null;
  if(previous?.attributes.position.count===count&&previous.attributes.position.data.stride===stride){
    shading.values=previous.attributes.position.array;
    shading.normals=previous.attributes.normal.array;
  }
  const values=subdivideCage(data.subarray(0,k),corners,stride,level,shading);
  if(previous&&values===previous.attributes.position.array){
    previous.attributes.position.data.needsUpdate=true;
    previous.boundingBox=previous.boundingSphere=null;
    return previous;
  }
  const g=new BufferGeometry(),buf=new InterleavedBuffer(values,stride);
  let offset=0;
  for(const name of names){
    g.setAttribute(name,new InterleavedBufferAttribute(buf,attributes[name].itemSize,offset));
    offset+=attributes[name].itemSize;
  }
  return g;
}
