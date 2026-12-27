import {udimAt,tileSize} from './texture-layout.mjs';
import {chartTile} from './uv-stitch.mjs';
import {uvBounds} from './uv-topology.mjs';

// Compute only when a menu opens or Home is pressed. Cache per chart,
// not per vertex, and never hold onto an old mesh on project switches.
const pagesByMesh=new WeakMap();
function chartPages(mesh){
  const cached=pagesByMesh.get(mesh);
  if(cached&&cached.version===mesh.positionVersion)return cached;
  const ids=[],occupied=new Set();
  for(const group of mesh.groups[3]){
    const page=chartTile(mesh,group);
    ids.push(page);
    if(page)occupied.add(page);
    else{
      // A chart straddling a page border must be framed but not partially
      // selected by the single-page command.
      const {center:[x,y]}=uvBounds(mesh.points,group);
      const interior=(n,c)=>Number.isInteger(n)?n+Math.sign(c-n)*1e-8:n;
      for(const id of group){
        const [u,v]=mesh.points[id];
        const vertex=udimAt(interior(u,x),interior(v,y));
        if(vertex)occupied.add(vertex.number);
      }
    }
  }
  const result={version:mesh.positionVersion,ids,occupied};
  pagesByMesh.set(mesh,result);
  return result;
}

export function navigationPages(mesh,layout){
  const pages=new Set([1001,...layout.tiles.map(t=>t.number)]);
  if(mesh)for(const page of chartPages(mesh).occupied)pages.add(page);
  return [...pages].sort((a,b)=>a-b);
}
export function pageIslands(mesh,page){
  const result=[];
  chartPages(mesh).ids.forEach((number,i)=>{if(number===page)result.push(i);});
  return result;
}

export function centeredPage({pan:[x,y],size,sizeY=size}){
  if(size<=0||sizeY<=0)return;
  return udimAt(.5-x/size,.5-y/sizeY)?.number;
}

export function pagePosition(pages,{extent,width,height},aspect,side=0){
  let left=10,right=0,top=100,bottom=0;
  for(const n of pages){
    const x=(n-1001)%10,y=Math.floor((n-1001)/10);
    left=Math.min(left,x);right=Math.max(right,x+1);
    top=Math.min(top,y);bottom=Math.max(bottom,y+1);
  }
  const scale=side||(pages.length===1?extent:Math.min(
    Math.max(width-108,width*.68)/(right-left),Math.max(height-40,height*.68)/(bottom-top)/aspect));
  return [scale/extent,[(1-left-right)*scale/2,(top+bottom-1)*scale*aspect/2]];
}

export function pageDimensions(layout,page,base){
  if(page===1001||!layout.tiles.some(t=>t.number===page))return base;
  const side=tileSize(layout,page);
  return [side,side];
}
