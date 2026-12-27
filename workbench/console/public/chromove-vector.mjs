// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
const grid=4096;
const add=(p,q)=>p.map((x,i)=>x+q[i]);
const sub=(p,q)=>p.map((x,i)=>x-q[i]);
const times=(p,k)=>p.map(x=>x*k);
const mid=(p,q)=>times(add(p,q),.5);
const zero=[0,0];
const rotate=([x,y],a)=>[x*Math.cos(a)-y*Math.sin(a),x*Math.sin(a)+y*Math.cos(a)];
const mapPath=(path,point,vector)=>({closed:path.closed,anchors:path.anchors.map(a=>({
  point:point(a.point),...(a.incoming&&{incoming:vector(a.incoming)}),...(a.outgoing&&{outgoing:vector(a.outgoing)})
}))});

// Split a cubic without changing its outline or its neighbouring joins.
export function editAnchor(path,index,action){
  const anchors=structuredClone(path.anchors),n=anchors.length;
  if(index==null||!anchors[index]||n<2)throw Error('请先单击一个节点');
  const node=anchors[index];
  if(action==='split'){
    if(n>=256)throw Error('每条路径最多 256 个节点');
    if(!path.closed&&index===n-1)index--;
    const a=anchors[index],b=anchors[(index+1)%n];
    const p=add(a.point,a.outgoing||zero),q=add(b.point,b.incoming||zero);
    const l=mid(a.point,p),c=mid(p,q),r=mid(q,b.point);
    const u=mid(l,c),v=mid(c,r),point=mid(u,v);
    if(point.some(x=>x<0||x>1))throw Error('曲线中点位于画布之外');
    a.outgoing=sub(l,a.point);b.incoming=sub(r,b.point);
    anchors.splice(++index,0,{point,incoming:sub(u,point),outgoing:sub(v,point)});
  }else if(action==='smooth'){
    const prev=anchors[(index+n-1)%n],next=anchors[(index+1)%n];
    const delta=(!path.closed&&index===0)?sub(next.point,node.point):
      (!path.closed&&index===n-1)?sub(node.point,prev.point):sub(next.point,prev.point);
    const len=Math.hypot(...delta);
    if(len<1e-8)throw Error('相邻节点重合，请拖开后再平滑');
    if(path.closed||index)node.incoming=times(delta,-Math.hypot(...sub(prev.point,node.point))/(3*len));
    if(path.closed||index<n-1)node.outgoing=times(delta,Math.hypot(...sub(next.point,node.point))/(3*len));
  }else if(action==='corner'){
    delete node.incoming;delete node.outgoing;
  }else throw Error('未知节点操作');
  return {geometry:{...path,anchors},selected:index};
}

function axes(layer){
  const angle=(layer?.rotation||0)*Math.PI/180;
  const stretch=layer?.stretch||[1,1];
  const unit=layer?layer.scale/Math.max(layer.shape.width,layer.shape.height):1/grid;
  const world=p=>rotate(p.map((x,i)=>x*stretch[i]*unit),angle);
  const local=p=>rotate(p,-angle).map((x,i)=>x/stretch[i]/unit);
  return {world,local,unit};
}
export function readPath(layer,contour=layer.shape.geometry,{outside=false}={}){
  if(layer.warp)throw Error('请先重置网格变形，再编辑路径节点');
  const {world}=axes(layer),shape=layer.shape,size=[shape.width,shape.height];
  const vector=v=>world(v.map((x,i)=>x*size[i]));
  const geometry=mapPath(contour,p=>add([layer.x,layer.y],vector(sub(p,[.5,.5]))),vector);
  if(outside)return geometry;
  for(const a of geometry.anchors){
    if(a.point.some(x=>x< -1e-8||x>1+1e-8))throw Error('请先把路径节点移回画布范围');
    a.point=a.point.map(x=>Math.min(1,Math.max(0,x)));
  }
  return geometry;
}

// Keep local axes for transformed layers and fit a tight editable frame.
export function pathPatch(path,style,layer,canvasCenter=[.5,.5],contours=[]){
  if(path.anchors.length<2)throw Error('至少需要两个节点');
  const fill=path.closed?style.fill:null;
  if(!fill&&!style.stroke)throw Error('请启用描边或闭合填色');
  const {world,local,unit}=axes(layer);
  const mapped=mapPath(path,local,local),points=[];
  const inner=contours.map(p=>mapPath(p,local,local));
  for(const part of [mapped,...inner])for(const a of part.anchors){
    points.push(a.point);
    for(const h of ['incoming','outgoing'])if(a[h])points.push(add(a.point,a[h]));
  }
  const min=zero.map((_,i)=>Math.min(...points.map(p=>p[i])));
  const max=zero.map((_,i)=>Math.max(...points.map(p=>p[i])));
  // New axes pass through the document centre. Existing axes move with the layer.
  const mirror=style.mirror||'';
  for(const [i,axis] of ['x','y'].entries()){
    if(!mirror.includes(axis))continue;
    const pivot=layer?.shape.mirror?.includes(axis)?[layer.x,layer.y]:canvasCenter;
    const at=local(pivot)[i],radius=Math.max(Math.abs(min[i]-at),Math.abs(max[i]-at));
    min[i]=at-radius;max[i]=at+radius;
  }
  const center=mid(min,max),[x,y]=world(center);
  const padding=style.stroke?Math.max(style.strokeWidth,style.endWidth??0):0;
  const extent=sub(max,min).map(n=>n+padding+2);
  const ratio=Math.max(1,Math.max(...extent)/grid);
  const size=extent.map(n=>Math.min(grid,Math.ceil(n/ratio)));
  const scale=Math.max(...size)*unit*ratio;
  if(scale>4||scale<1/grid)throw Error('路径尺寸超出范围，请调整节点或缩放');
  const norm=p=>p.map((x,i)=>x/(size[i]*ratio));
  const normalize=part=>mapPath(part,p=>add(norm(sub(p,center)),[.5,.5]),norm);
  const geometry=normalize(mapped);
  return {x,y,scale,shape:{kind:'path',geometry,width:size[0],height:size[1],cornerRadius:0,
    ...(inner.length&&{contours:inner.map(normalize)}),
    ...(mirror&&{mirror}),
    ...(style.stroke&&style.endWidth!=null&&{endWidth:Math.round(style.endWidth/ratio)}),
    ...(style.stroke&&style.strokeEnd&&{strokeEnd:style.strokeEnd}),
    ...(fill&&style.fillEnd&&{fillEnd:style.fillEnd,fillAngle:style.fillAngle??0,
      ...(style.fillInterpolation&&{fillInterpolation:style.fillInterpolation})}),
    // Dense or oversize line art is rebased to fit the local 4K path box.
    // Compensate its scale exactly, including on a later anchor edit.
    // The surface-pen generator (no layer) reconstructs legacy paths to
    // verify the source before writing, so retain its original quantization.
    fill,stroke:style.stroke,strokeWidth:layer&&style.stroke?
      style.strokeWidth/ratio:Math.max(1,Math.round(style.strokeWidth/ratio))}};
}
