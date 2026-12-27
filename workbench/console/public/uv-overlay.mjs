import {appendUVTriangle} from './uv-fill-path.mjs';
import {uvBounds} from './uv-topology.mjs';
import {createUVRenderer} from './uv-wire-renderer.mjs';

const overlays=new WeakMap();
export function disposeUVOverlay(canvas){
  overlays.get(canvas)?.renderer?.dispose();
  overlays.delete(canvas);
}

// Selections are replaced by setSelection. Positions can change in place
// during transform previews, including cancellation and arrangement.
function geometry(canvas,mesh,mode,selected,vertices){
  const prev=overlays.get(canvas),version=mesh.positionVersion;
  if(prev?.mesh===mesh&&prev.mode===mode&&prev.selected===selected&&prev.vertices===vertices&&prev.version===version)return prev;
  let renderer=prev?prev.renderer:createUVRenderer();
  if(renderer&&!renderer.upload(mesh,mode,selected,vertices)){
    renderer.dispose();renderer=null;
  }
  const state={mesh,mode,selected,vertices,version,renderer};
  overlays.set(canvas,state);
  return state;
}

function selectionPath({points,triangles},mode,selected){
  const path=new Path2D();
  for(const {ids,face,island} of triangles)if(selected.has(mode===2?face:island)){
    appendUVTriangle(path,points[ids[0]],points[ids[1]],points[ids[2]]);
  }
  return path;
}

function drawWires(g,size,sizeY,mesh,mode,selected,vertices,options){
  const {points,edges}=mesh;
  const paths=[new Path2D(),new Path2D(),new Path2D()];
  edges.forEach(({ids:[a,b],boundary},i)=>{
    const active=mode===1?selected.has(i):vertices.has(a)&&vertices.has(b);
    const path=paths[active?2:boundary?1:0];
    path.moveTo(points[a][0]*size,points[a][1]*sizeY);path.lineTo(points[b][0]*size,points[b][1]*sizeY);
  });
  function lines(path,color,w){g.lineWidth=w;g.strokeStyle=color;g.stroke(path);}
  if(options.wire){
    g.globalAlpha=options.wireOpacity/100;
    lines(paths[0],'#141519da',1.3);lines(paths[0],'#e0e0e0b0',.65);
    g.globalAlpha=1;
  }
  lines(paths[1],'#141416c9',2);lines(paths[1],'#e4e4e4',.9);
  lines(paths[2],'#452818c9',2.4);lines(paths[2],'#ff972f',1.6);
  if(mode===0||mode===2){
    const dots=[new Path2D(),new Path2D()];
    mesh.groups[mode].forEach((ids,i)=>{
      let x=0,y=0;
      for(const id of ids){x+=points[id][0];y+=points[id][1];}
      x/=ids.length;y/=ids.length;
      const r=selected.has(i)?2.4:mode===0?1.65:1.15;
      dots[+selected.has(i)].rect(x*size-r,y*sizeY-r,2*r,2*r);
    });
    g.fillStyle='#191919';g.fill(dots[0]);g.fillStyle='#ffb24e';g.fill(dots[1]);
  }
}

// Draw the UVs at screen resolution, independent of material preview quality.
export function drawUVOverlay(canvas,{width,height,size,sizeY=size,left,top},mesh,mode,selected,vertices,options,box,cursor,tool,drawInspection,resolution=4096,drawTiles){
  const ratio=Math.min(devicePixelRatio||1,2),g=canvas.getContext('2d');
  const previous=overlays.get(canvas);
  if(previous&&previous.mesh!==mesh)disposeUVOverlay(canvas);
  if(canvas.width!==Math.round(width*ratio))canvas.width=Math.round(width*ratio);
  if(canvas.height!==Math.round(height*ratio))canvas.height=Math.round(height*ratio);
  g.setTransform(ratio,0,0,ratio,0,0);g.clearRect(0,0,width,height);
  if(!width||!height)return;
  const pages=drawTiles?.(g);
  const X=u=>left+u*size,Y=v=>top+v*sizeY;
  const line=(x,y,x1,y1)=>{g.moveTo(x,y);g.lineTo(x1,y1);};
  const stroke=(color,weight=1)=>{g.strokeStyle=color;g.lineWidth=weight;g.stroke();};
  const crisp=x=>Math.round(x)+.5;
  if(options.grid){
    const step=options.fixedGrid?1/options.divisions:2**Math.ceil(Math.log2(20/size));
    const stepY=options.fixedGrid?step:2**Math.ceil(Math.log2(20/sizeY));
    for(const major of [false,true]){
      g.beginPath();
      for(let i=options.fixedGrid?0:Math.ceil(-left/(step*size));i<=(options.fixedGrid?options.divisions:(width-left)/(step*size));i++)
        if((i%4===0)===major)line(crisp(X(i*step)),0,crisp(X(i*step)),height);
      for(let i=options.fixedGrid?0:Math.ceil(-top/(stepY*sizeY));i<=(options.fixedGrid?options.divisions:(height-top)/(stepY*sizeY));i++)
        if((i%4===0)===major)line(0,crisp(Y(i*stepY)),width,crisp(Y(i*stepY)));
      if(options.fixedGrid&&pages?.length){
        const n=options.divisions;
        for(const {number,x,y} of pages){
          // The primary grid already spans its entire row and column.
          // Skip subpixel divisions rather than tinting zoomed-out pages.
          const vertical=(number-1001)%10!==0&&size>=n;
          const horizontal=number>=1011&&sizeY>=n;
          if(!vertical&&!horizontal)continue;
          for(let i=1;i<n;i++)if((i%4===0)===major){
            if(vertical)line(crisp(x+i*size/n),y,crisp(x+i*size/n),y+sizeY);
            if(horizontal)line(x,crisp(y+i*sizeY/n),x+size,crisp(y+i*sizeY/n));
          }
        }
      }
      stroke(major?'#98989834':'#9898981a');
    }
    g.beginPath();line(0,crisp(Y(1)),width,crisp(Y(1)));stroke('#ae5256');
    g.beginPath();line(crisp(left),0,crisp(left),height);stroke('#58894f');
    g.font='11px system-ui';g.fillStyle='#bbb';
    for(let i=0;i<=1;i++){
      const label=String(options.pixelUnits?i*resolution:i);
      if(Y(1)+16<height)g.fillText(label,crisp(X(i))+4,Y(1)+14);
      const labelY=String(options.pixelUnits?Math.round(i*resolution*sizeY/size):i);
      if(left>16)g.fillText(labelY,left-g.measureText(labelY).width-6,Y(1-i)-4);
    }
  }
  g.strokeStyle='#9999';g.strokeRect(crisp(left),crisp(top),Math.round(size),Math.round(sizeY));
  if(pages?.length&&(options.grid||options.image&&options.opacity>0)){
    g.save();g.font='12px system-ui';
    for(const {number,x,y} of pages){
      if(number!==1001)g.strokeRect(crisp(x),crisp(y),Math.round(size),Math.round(sizeY));
      if(size>64&&sizeY>24){
        g.fillStyle='#161719ce';g.fillRect(x+4,y+4,44,19);
        g.fillStyle='#fff';g.fillText(number,x+10,y+18);
      }
    }
    g.restore();
  }
  if(mesh&&options.overlay){
    const cached=mesh.edges.length>=20000?geometry(canvas,mesh,mode,selected,vertices):null;
    g.save();g.translate(left,top);g.scale(size,sizeY);g.lineJoin='round';
    drawInspection?.(g);
    if(!cached?.renderer?.draw(g,ratio,left,top,size,sizeY,mode,options)){
      if(selected.size&&mode>=2){
        g.fillStyle='#ff922d58';g.fill(selectionPath(mesh,mode,selected));
      }
      g.scale(1/size,1/sizeY);
      drawWires(g,size,sizeY,mesh,mode,selected,vertices,options);
    }
    g.restore();
    if(mesh.pins?.size){
      g.fillStyle='#ff5273';
      for(const id of mesh.pins){const [u,v]=mesh.points[id];g.fillRect(X(u)-3,Y(v)-3,6,6);}
    }
    if(vertices.size&&['move','scale','rotate'].includes(tool)){
      const [u,v]=options.cursorPivot?cursor:uvBounds(mesh.points,vertices).center;
      g.save();g.translate(X(u),Y(v));g.lineWidth=2;
      if(tool==='rotate'){
        g.beginPath();g.arc(0,0,52,0,Math.PI*2);stroke('#12121299',4);stroke('#8eaefa',2);
      }else for(const color of ['#f66377','#8bd765']){
        g.beginPath();line(9,0,52,0);stroke('#12121280',4);stroke(color,2);
        g.fillStyle=color;g.beginPath();
        if(tool==='scale')g.rect(49,-5,10,10);
        else{g.moveTo(50,-6);g.lineTo(64,0);g.lineTo(50,6);g.closePath();}
        g.fill();g.rotate(-Math.PI/2);
      }
      g.beginPath();g.arc(0,0,8,0,Math.PI*2);stroke('#1119',4);stroke('#fff',1.5);g.restore();
    }
  }
  if(options.overlay){
    const [x,y]=[crisp(X(cursor[0])),crisp(Y(cursor[1]))];
    g.beginPath();line(x-12,y,x+12,y);line(x,y-12,x,y+12);stroke('#101010');
    g.beginPath();g.arc(x,y,7,0,2*Math.PI);stroke('#fff',1.6);
    g.setLineDash([5.5,5.5]);stroke('#e7524c',1.6);g.setLineDash([]);
  }
  if(box){
    const [x,y,w,h]=box;g.fillStyle='#70adf532';g.fillRect(x,y,w,h);
    g.setLineDash([5,4]);g.strokeStyle='white';g.strokeRect(...box);g.setLineDash([]);
  }
}
