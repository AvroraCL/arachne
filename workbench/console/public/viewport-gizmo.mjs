import {axisColors} from './viewport-colors.mjs';
import {viewportAxisProjection} from './uv-selection-geometry.mjs';

const svgNode=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
const axisNames='XYZ';
const viewNames={'X+':'右视','X-':'左视','Z+':'顶视','Z-':'底视'};

export function createAxisGizmo({root,getCamera,frameAxis,beginOrbit,orbit,endOrbit,isMoving=()=>false}){
  const blenderAxes=root.dataset.axisSpace==='blender';
  // Blender world (X, Y, Z) maps to viewport (X, Z-up, -Y).
  const axes=blenderAxes?[[0,1],[2,-1],[1,1]]:[[0,1],[1,1],[2,1]];
  const svg=svgNode('svg'),items=[];
  svg.setAttribute('viewBox','0 0 72 72');
  root.replaceChildren(svg);
  root.removeAttribute('aria-hidden');
  root.setAttribute('role','group');
  root.setAttribute('aria-label','视角方向导航');

  root.setAttribute('aria-description','拖动环绕，点击轴端对齐，再点一次查看反面');
  root.title='拖动环绕视图';
  let gesture=null;
  const axisAt=target=>target?.closest('g[data-axis]');

  root.addEventListener('pointerdown',event=>{
    if(gesture||event.button!==0||!event.isPrimary)return;
    gesture={id:event.pointerId,x:event.clientX,y:event.clientY,axis:axisAt(event.target),dragging:false};
    // Axis groups are reordered as the view turns. Capture on the stationary widget.
    root.setPointerCapture(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  });
  function move(event){
    if(gesture?.id!==event.pointerId)return;
    const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
    if(!gesture.dragging){
      if(Math.hypot(dx,dy)<4)return;
      gesture.dragging=true;
      beginOrbit();
      root.dataset.dragging='';
    }
    if(dx||dy)orbit(dx,dy);
    gesture.x=event.clientX;gesture.y=event.clientY;
  }
  root.addEventListener('pointermove',move);
  function finish(event){
    if(gesture?.id!==event.pointerId)return;
    const released=event.type==='pointerup';
    if(released)move(event);
    const {axis,dragging}=gesture;
    gesture=null;
    delete root.dataset.dragging;
    if(dragging)endOrbit();
    else if(released&&axis&&axis===axisAt(document.elementFromPoint(event.clientX,event.clientY))){
      align(items.find(item=>item.group===axis),event.shiftKey);
    }
    if(root.hasPointerCapture(event.pointerId))root.releasePointerCapture(event.pointerId);
  }
  for(const type of ['pointerup','pointercancel','lostpointercapture'])root.addEventListener(type,finish);

  function align(item,shiftKey){
    const reverse=shiftKey||(blenderAxes&&!isMoving()&&item.depth>.9999);
    frameAxis(item.component,item.direction*(reverse?-1:1));
  }
  for(const [axis,[component,orientation]] of axes.entries()){
    for(const sign of [-1,1]){
      const name=axisNames[axis],group=svgNode('g'),title=svgNode('title');
      const line=svgNode('line'),circle=svgNode('circle'),text=svgNode('text');
      const item={name,component,sign,direction:sign*orientation,group,title,line,circle,text,depth:0};
      group.setAttribute('role','button');
      group.tabIndex=0;
      group.dataset.axis=name+(sign>0?'+':'-');
      group.style.setProperty('--axis-color',axisColors[name]);
      line.setAttribute('x1','36');
      line.setAttribute('y1','36');
      text.setAttribute('text-anchor','middle');
      text.setAttribute('dominant-baseline','central');
      group.append(title,line,circle,text);
      svg.append(group);
      items.push(item);

      function activate(event){
        event.preventDefault();
        event.stopPropagation();
        align(item,event.shiftKey);
      }
      group.addEventListener('click',event=>{if(event.detail===0)activate(event);});
      group.addEventListener('keydown',event=>{
        if(event.key==='Enter'||event.key===' ')activate(event);
      });
    }
  }

  let lastMoving,lastRotation;
  function draw(){
    const camera=getCamera();
    if(!camera)return;
    const matrix=camera.matrixWorldInverse.elements,moving=isMoving();
    // Projection only depends on camera orientation, never its translation.
    if(lastRotation&&moving===lastMoving&&lastRotation.every((v,i)=>i%4===3||v===matrix[i]))return;
    lastRotation=matrix.slice(0,11);lastMoving=moving;
    const projected=viewportAxisProjection(matrix,items);
    for(const [i,item] of items.entries()){
      const {name,sign,group,title,line,circle,text}=item,at=i*4;
      const x=projected[at],y=projected[at+1];
      item.depth=projected[at+2];
      const aligned=blenderAxes&&!moving&&item.depth>.9999;
      const labelSign=aligned?-sign:sign;
      const label='沿 '+(labelSign>0?'+':'−')+name+' 轴观察';
      const viewName=blenderAxes&&viewNames[name+(labelSign>0?'+':'-')];
      const description=viewName?viewName+' · '+label:label;
      if(group.getAttribute('aria-label')!==description){
        group.setAttribute('aria-label',description);
        title.textContent=description+(blenderAxes?'':' · Shift 点击反向');
      }
      const front=String(item.depth>=0),radius=sign>0||aligned?'7':'5';
      if(group.dataset.front!==front)group.dataset.front=front;
      if(circle.getAttribute('r')!==radius)circle.setAttribute('r',radius);
      circle.setAttribute('cx',x);circle.setAttribute('cy',y);
      line.setAttribute('x2',x);line.setAttribute('y2',y);
      text.setAttribute('x',x);text.setAttribute('y',y);
      const marker=sign>0?name:aligned?'−'+name:'';
      if(text.textContent!==marker)text.textContent=marker;
    }
    const ordered=items.map((_,i)=>items[projected[i*4+3]]);
    if(ordered.some((item,index)=>svg.children[index]!==item.group)){
      const focused=document.activeElement;
      for(const item of ordered)svg.append(item.group);
      if(svg.contains(focused))focused.focus({preventScroll:true});
    }
  }
  return {draw};
}
