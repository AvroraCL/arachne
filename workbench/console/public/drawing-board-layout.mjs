// Positions are board centres in overview units. Never map them to the artwork's
// editing grid or write them into the project. Pan is relative to the view centre.
import {canvasDragPan,fitCanvasScale,zoomCanvasPose} from './uv-selection-geometry.mjs';

const gap=44,maxWidth=304,maxHeight=228,caption=30;
const point=value=>Array.isArray(value)&&value.length===2&&value.every(n=>Number.isFinite(n)&&Math.abs(n)<=Number.MAX_SAFE_INTEGER);

function boardSize({width,height}){
  const scale=fitCanvasScale(width,height,maxWidth,maxHeight);
  const w=Math.max(1,width*scale),h=Math.max(1,height*scale);
  return {w,h,width:Math.max(160,w),height:h+caption};
}

function bounds(boards){
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for(const {position:[x,y],width,height} of boards){
    left=Math.min(left,x-width/2);right=Math.max(right,x+width/2);
    top=Math.min(top,y-height/2);bottom=Math.max(bottom,y+height/2);
  }
  return {x:(left+right)/2,y:(top+bottom)/2,width:right-left,height:bottom-top};
}

// New documents use the first vacant slot. Other boards can be anywhere,
// including negative coordinates and positions between the automatic slots.
function arrange(boards,viewport){
  const dx=maxWidth+gap,dy=maxHeight+caption+gap;
  let columns=1,best=0;
  for(let count=1;count<=boards.size;count++){
    const rows=Math.ceil(boards.size/count);
    const fit=fitCanvasScale(count*dx-gap,rows*dy-gap,...viewport,60);
    if(fit>best){columns=count;best=fit;}
  }
  const placed=[...boards.values()].filter(b=>b.position);
  let slot=0;
  for(const board of boards.values()){
    if(board.position)continue;
    let x,y;
    do{
      x=slot%columns*dx;y=Math.floor(slot/columns)*dy;slot++;
    }while(placed.some(b=>Math.abs(x-b.position[0])<(board.width+b.width)/2+gap&&
      Math.abs(y-b.position[1])<(board.height+b.height)/2+gap));
    board.position=[x,y];
    placed.push(board);
  }
}

export function createBoardLayout(entries,saved,viewport){
  const boards=new Map(entries.map(([id,image])=>[id,{...boardSize(image)}]));
  let restored=false;
  for(const [id,board] of boards){
    const pos=saved?.positions?.[id];
    if(point(pos)){board.position=[...pos];restored=true;}
  }
  const view={scale:1,pan:[0,0]};
  function fit(viewport,id){
    if(!boards.size)return;
    const box=bounds(id&&boards.has(id)?[boards.get(id)]:boards.values());
    view.scale=fitCanvasScale(box.width,box.height,...viewport,60,id?2.5:1.25);
    view.pan=[-box.x*view.scale,-box.y*view.scale];
  }
  function zoom(target,x=0,y=0){
    [view.scale,view.pan]=zoomCanvasPose(view.scale,view.pan,target,Math.min(.025,view.scale),6,x,y);
  }
  function move(origin,event){
    if(!origin.id)view.pan=canvasDragPan(origin,event);
    else boards.get(origin.id).position=canvasDragPan(origin,event,view.scale,view.scale);
  }
  function reset(viewport){
    for(const board of boards.values())delete board.position;
    arrange(boards,viewport);
    fit(viewport);
  }
  function snapshot(){
    return {scale:view.scale,pan:[...view.pan],positions:Object.fromEntries(
      [...boards].map(([id,board])=>[id,[...board.position]])
    )};
  }
  arrange(boards,viewport);
  if(restored&&point(saved.pan)&&Number.isFinite(saved.scale)&&saved.scale>0&&saved.scale<=6)
    Object.assign(view,{scale:saved.scale,pan:[...saved.pan]});
  else fit(viewport);
  return {boards,view,fit,zoom,move,reset,snapshot};
}
