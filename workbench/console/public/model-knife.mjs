import {Matrix4,Vector4} from 'three';
import {knifeThrough,knifeScreen} from './uv-selection-geometry.mjs';

function svg(tag,attributes){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attributes))node.setAttribute(key,value);
  return node;
}
const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
const invalid='切线离开了可见表面，请分段切割或用 Z 开启穿透';

// Each ray query resolves the next *visible* polygon. Hidden triangles never
// enter the operation. Store only edge fractions and triangle rows in history.
export function traceKnife(a,b,query,group=false){
  const [x,y]=a,dx=b[0]-x,dy=b[1]-y,length=Math.hypot(dx,dy);
  if(length<.25)throw Error('请选择另一个落刀点');
  const segments=[],epsilon=Math.min(.0001,.04/length);
  for(let at=0;at<1-1e-6;){
    const next=query([x+dx*(at+epsilon),y+dy*(at+epsilon)]);
    if(!next||segments.length>=1024)throw Error(invalid);
    const crossings=knifeScreen({edges:next.edges,cursor:b,start:a});
    const left=crossings.find(p=>Math.abs(p.at-at)<1e-5);
    const right=crossings.find(p=>p.at>at+1e-6);
    if(!left||!right)throw Error('请从一条边切到另一条边，避免重叠或越过遮挡');
    const cut=[next.row,left.anchor,right.anchor];
    segments.push(group?{mesh:next.mesh,cut}:cut);at=right.at;
  }
  return segments;
}

export function constrainKnife(a,b){
  const dx=b[0]-a[0],dy=b[1]-a[1],step=Math.PI/4;
  const angle=Math.round(Math.atan2(dy,dx)/step)*step;
  const x=Math.cos(angle),y=Math.sin(angle),r=dx*x+dy*y;
  return [a[0]+r*x,a[1]+r*y];
}

export function projectKnife(mesh,data,camera,width,height,start,cursor){
  const {index,attributes:{position}}=mesh.geometry;
  const matrix=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(mesh.matrixWorld);
  const v=new Vector4(),points=[];
  for(let i=0;i<position.count;i++){
    v.set(position.getX(i),position.getY(i),position.getZ(i),1).applyMatrix4(matrix);
    points.push(v.w>0?[(v.x/v.w+1)*width/2,(1-v.y/v.w)*height/2,v.w]:[0,0,0]);
  }
  const faces=[],seen=new Set();
  for(let row=0;row<(index?.count??position.count)/3;row++){
    const id=data?.polygonIds?.[row],face=data?.faces?.get(id);
    if(face&&seen.has(id))continue;
    if(face)seen.add(id);
    const at=i=>index?index.getX(i):i;
    const a=at(row*3),b=at(row*3+1),c=at(row*3+2);
    faces.push([row,face?.edges?.length?Array.from(face.edges):[a,b,b,c,c,a]]);
  }
  return knifeThrough({start,cursor,points,faces});
}

export function createKnife({canvas,hitAt,topology,available,meshes,getCamera,pointer,finish,notify,consumeFollowup}){
  const events=new AbortController(),{signal}=events;
  const overlay=svg('svg',{class:'model-cut-overlay','aria-hidden':'true'});
  const rect=canvas.getBoundingClientRect(),oldCursor=canvas.style.cursor;
  canvas.parentElement.append(overlay);canvas.style.cursor='crosshair';
  let through=false,constrain=false,hover=null,last=pointer,warning='',frame=0;
  const marks=[],legs=[];
  function polygon(event,near=false){
    const {hit,camera,width,height}=hitAt(event,near),object=hit?.object;
    if(!object||!available(object))return null;
    const data=topology(object);
    const face=data?.faces?.get(data.polygonIds[hit.faceIndex]);
    const {a,b,c}=hit.face,indices=face?.edges?.length?face.edges:[a,b,b,c,c,a];
    const view=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(object.matrixWorld);
    const position=object.geometry.attributes.position,points=new Map(),edges=[];
    function point(i){
      if(!points.has(i)){
        const p=new Vector4(position.getX(i),position.getY(i),position.getZ(i),1).applyMatrix4(view);
        points.set(i,[(p.x/p.w+1)*width/2,(1-p.y/p.w)*height/2,p.w]);
      }
      return points.get(i);
    }
    for(let i=0;i<indices.length;i+=2){
      const j=indices[i],k=indices[i+1];
      edges.push([j,k,point(j),point(k)]);
    }
    return {mesh:object,row:hit.faceIndex,edges};
  }
  function redraw(){
    const nodes=[];
    function line(points,color,opacity){
      nodes.push(svg('polyline',{points:points.map(p=>p.join(',')).join(' '),stroke:color,
        'stroke-width':2,'stroke-linejoin':'round',fill:'none',opacity}));
    }
    if(marks.length>1)line(marks,'#ffac55',1);
    if(marks.length&&hover)line([marks.at(-1),hover.point],'#baff83',.92);
    const dot=([cx,cy],fill,r=3.5)=>nodes.push(svg('circle',{cx,cy,r,fill,stroke:'#171717','stroke-width':1}));
    for(const p of marks)dot(p,'#ffb65a');
    if(hover)dot(hover.point,'#aefe81',5);
    overlay.replaceChildren(...nodes);
  }
  function move(event){
    last=event;hover=null;
    if(event){
      const start=marks.at(-1),raw=[event.clientX-rect.left,event.clientY-rect.top];
      const cursor=constrain&&start?constrainKnife(start,raw):raw;
      if(through)hover={point:cursor};
      else{
        const poly=polygon({clientX:cursor[0]+rect.left,clientY:cursor[1]+rect.top},true);
        if(poly){
          if(constrain&&start){
            const end=cursor.map((v,i)=>v+2*(v-start[i]));
            const hits=knifeScreen({edges:poly.edges,start,cursor:end}).filter(h=>h.at>1e-5);
            hover=hits.sort((a,b)=>Math.abs(a.at-1/3)-Math.abs(b.at-1/3))[0];
          }else [hover]=knifeScreen({edges:poly.edges,midpoint:event.shiftKey===true,cursor});
        }
      }
    }
    redraw();
  }
  function place(event){
    move(event);
    if(!hover){warning=invalid;notify();return;}
    if(marks.length){
      try{
        const segments=through?meshes.filter(available).flatMap(mesh=>
          projectKnife(mesh,topology(mesh),getCamera(),rect.width,rect.height,marks.at(-1),hover.point).map(cut=>({mesh,cut}))):
          traceKnife(marks.at(-1),hover.point,([x,y])=>polygon({clientX:x+rect.left,clientY:y+rect.top}),true);
        if(!segments.length)throw Error('请让切线完整穿过要切割的面');
        if(legs.flat().length+segments.length>4096)throw Error('切线过长，请先确认已有切线');
        legs.push(segments);
      }catch(e){warning=e.message;notify();return;}
    }
    marks.push(hover.point);warning='';redraw();notify();
  }
  function confirm(){
    if(!legs.length){warning='请在两条不同的边上各单击一次';notify();return;}
    const parts=[];
    for(const [mesh,items] of Map.groupBy(legs.flat(),segment=>segment.mesh)){
      const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
      if(!Number.isInteger(primitive)){warning=invalid;notify();return;}
      parts.push({primitive,cuts:items.map(s=>s.cut)});
    }
    finish(parts);
  }
  const capture={capture:true,signal};
  window.addEventListener('pointermove',e=>{
    stop(e);last=e;
    if(!frame)frame=requestAnimationFrame(()=>{frame=0;move(last);});
  },capture);
  window.addEventListener('pointerdown',e=>{
    stop(e);consumeFollowup('pointerup');
    if(e.button===2){consumeFollowup('contextmenu');finish();}
    else if(e.button===0){if(e.detail===2&&legs.length)confirm();else place(e);}
  },capture);
  window.addEventListener('wheel',stop,{capture:true,passive:false,signal});
  window.addEventListener('keydown',e=>{
    stop(e);
    if(e.key==='Escape')finish();
    else if(!e.repeat&&!e.ctrlKey&&!e.metaKey&&['KeyZ','KeyC'].includes(e.code)){
      if(e.code==='KeyZ')through=!through;else constrain=!constrain;
      warning='';move(last);notify();
    }
    else if(e.key==='Enter'&&!e.repeat)confirm();
    else if(e.key==='Backspace'||(e.ctrlKey||e.metaKey)&&e.code==='KeyZ'){
      marks.pop();legs.pop();
      warning='';move(last);notify();
    }else if(e.key==='Shift'&&last)move({clientX:last.clientX,clientY:last.clientY,shiftKey:true});
  },capture);
  window.addEventListener('keyup',e=>{
    if(e.key==='Shift'&&last)move({clientX:last.clientX,clientY:last.clientY});
  },capture);
  for(const name of ['blur','resize'])window.addEventListener(name,()=>finish(),{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)finish();},{signal});
  move(pointer);
  return {
    describe:()=>({tool:'knife',label:'切刀 · '+(marks.length?legs.length+' 段 · 继续落刀':(through?'单击开始':'单击边开始'))+
      '　Z 穿透'+(through?'开':'关')+'　C 45° 约束'+(constrain?'开':'关')+
      ' · Shift 取中点 · 退格回退 · Enter 确认 · Esc 取消',error:warning}),
    dispose(){events.abort();cancelAnimationFrame(frame);overlay.remove();canvas.style.cursor=oldCursor;}
  };
}
