import {udimAt,tileSize,validUVVertex} from './texture-layout.mjs';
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
  if(ids.includes(undefined)){
    for(const edge of mesh.edges??[]){
      if(ids[edge.island])continue;
      const [a,b]=edge.ids;
      crossed(mesh.points[a],mesh.points[b],edge.tileSides,n=>occupied.add(n));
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

// Top-left origin in glTF coordinates. The editable pixel fields use
// lower-left coordinates within the same page, just like the 1001 map.
export function tileOrigin(number){
  return number>1001?[(number-1001)%10,-Math.floor((number-1001)/10)]:[0,0];
}

export function pixelReadout([u,v],layout,base){
  const cell=udimAt(u,v);
  if(cell?.number>1001&&layout.tiles.some(t=>t.number===cell.number)){
    const n=tileSize(layout,cell.number);
    return cell.number+'　'+Math.round(cell.u*n)+' × '+Math.round((1-cell.v)*n)+' px';
  }
  return Math.round(u*base[0])+' × '+Math.round((1-v)*base[1])+' px';
}

export function pageDimensions(layout,page,base){
  return tileDimensions(layout,layout.tiles.find(t=>t.number===page),base);
}
function tileDimensions(layout,tile,base){
  // A shared material may have a rectangular source. Only an explicit
  // primary tile resolution overrides that aspect and the base dimensions.
  if(!tile||tile.number===1001&&!tile.size)return base;
  const side=tile.size??layout.size;
  return [side,side];
}

// Partition only straddling edges. A line may cross a page without either
// endpoint being in it. Its midpoint between successive grid crossings
// identifies that page; exact border edges of whole charts stay with them.
function crossed(first,last,sides,emit){
  if(!validUVVertex(...first,true)||!validUVVertex(...last,true))return;
  const stops=[0,1];
  for(const axis of [0,1]){
    const a=first[axis],b=last[axis];
    for(let k=Math.floor(Math.min(a,b))+1;k<Math.max(a,b);k++)stops.push((k-a)/(b-a));
  }
  stops.sort((a,b)=>a-b);
  for(let i=1;i<stops.length;i++){
    if(stops[i]-stops[i-1]<1e-12)continue;
    const t=(stops[i]+stops[i-1])/2;
    const [x,y]=first.map((a,j)=>a+t*(last[j]-a));
    // For an edge on an integer grid line the midpoint alone is ambiguous.
    // Sample inside each owning tile, leaving the exported endpoints exact.
    if(sides){
      const vertical=first[0]===last[0];
      for(const side of [1,2])if(sides&side){
        const offset=side===1?-.5:.5;
        const tile=vertical?udimAt(x+offset,y):udimAt(x,y+offset);
        if(tile)emit(tile.number);
      }
      continue;
    }
    const tile=udimAt(x,y)??udimAt(x-1e-8,y+1e-8);
    if(tile)emit(tile.number);
  }
}

// A pixel translation has one scale per source chart. Resolve it before
// preview moves any point across a tile border. Connected charts and
// shared points cannot take two different offsets on the same axis.
export function pixelGrids(mesh,vertices,islands,layout,base){
  const sizes=new Map();
  for(const tile of layout.tiles){
    const size=tileDimensions(layout,tile,base);
    if(size.some((n,i)=>n!==base[i]))sizes.set(tile.number,size);
  }
  if(!sizes.size)return;
  const {ids}=chartPages(mesh),spanning=new Map();
  if(ids.includes(undefined))for(const edge of mesh.edges){
    if(ids[edge.island]||islands&&!islands.has(edge.island))continue;
    const [a,b]=edge.ids;
    crossed(mesh.points[a],mesh.points[b],edge.tileSides,page=>{
      const size=sizes.get(page)??base,prev=spanning.get(edge.island);
      if(!prev)spanning.set(edge.island,size.slice());
      else for(let i=0;i<2;i++)if(prev[i]!==size[i])prev[i]=0;
    });
  }
  const grids=base.map(()=>new Uint16Array(mesh.points.length));
  for(const [chart,group] of mesh.groups[3].entries()){
    if(islands&&!islands.has(chart))continue;
    const size=ids[chart]?(sizes.get(ids[chart])??base):spanning.get(chart);
    for(const id of group)if(islands||vertices.has(id)){
      for(let i=0;i<2;i++){
        const grid=grids[i];
        if(!grid)continue;
        if(!size?.[i]||grid[id]&&grid[id]!==size[i])grids[i]=null;
        else grid[id]=size[i];
      }
    }
  }
  return grids;
}

export function layoutEdges(mesh,only,edges=mesh.edges,occupied){
  const {ids}=chartPages(mesh),pages=new Map();
  const add=(n,e)=>{
    occupied?.add(n);
    if(only&&only!==n)return;
    if(!pages.has(n))pages.set(n,[]);
    pages.get(n).push(e);
  };
  for(const edge of edges){
    const page=ids[edge.island];
    if(page)add(page,edge);
    else{
      const [a,b]=edge.ids;
      crossed(mesh.points[a],mesh.points[b],edge.tileSides,n=>add(n,edge));
    }
  }
  return pages;
}
