// Linked handles operate in the projector plane. UV chart distortion never
// becomes a scale factor in the saved placement.
import {Vector3} from 'three';
import {alignMove} from './chromove-align-move.mjs';
import {basis,decalFrame,groupUpdates,imageAspect} from './chromove-decal-group.mjs';

const vector=p=>new Vector3(...p);
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
export function transformDecals({doc,members,model,uv,viewport,render,update,input,button,svg,hint,hit}){
  const group=members.length>1?decalFrame(members,doc.paint.assets):null;
  const first=members[0],original=group?.projector??first.projector;
  const aspect=group?.aspect??imageAspect(doc.paint.assets[first.image]);
  const scale=input('比例 %','number',100),angle=input('旋转 °','number',0);
  const ids=new Set(members.map(l=>l.id));
  const targets=doc.paint.layers.filter(l=>l.visible&&l.projector&&!ids.has(l.id)).map(l=>l.projector.center);
  let value=original,copy=false,guides=[],chart,cached;
  function operations(){
    if(value===original)return [];
    if(group)return groupUpdates(group,value);
    return [copy?{op:'duplicate',id:first.id,copyProjector:value}:{op:'update',id:first.id,patch:{projector:value}}];
  }
  function preview(p){
    value=p;
    const ops=operations();
    update(ops.length===1?ops[0]:ops.length?ops:null);
    render();
  }
  function resize(p,size){
    const next=clamp(size,group?original.size*group.low:.02,group?original.size*group.high:40);
    const scaled=depth=>clamp(depth*next/original.size,.005,15);
    return {...p,size:next,depth:scaled(original.depth),
      ...(original.frontDepth!=null?{frontDepth:scaled(original.frontDepth)}:{})};
  }
  scale.onchange=()=>{if(scale.valueAsNumber>0)preview(resize(value,original.size*scale.valueAsNumber/100));else render();};
  angle.onchange=()=>{if(Number.isFinite(angle.valueAsNumber))preview({...value,rotation:original.rotation+angle.valueAsNumber%360});else render();};
  button('重置',()=>{copy=false;preview(original);});
  function draw(){
    if(value!==cached){
      chart=viewport.projectorUV(value);
      if(!chart&&group)chart=viewport.projectorUV(groupUpdates(group,value)[0].patch.projector);
      cached=value;
    }
    if(document.activeElement!==scale)scale.value=+(value.size*100/original.size).toFixed(2);
    if(document.activeElement!==angle)angle.value=+(value.rotation-original.rotation).toFixed(2);
    hint.textContent=(copy?'复制贴花':group?members.length+' 层联合变换':'拖动移动，Alt 拖动复制')+
      '　四角缩放　圆点旋转　Ctrl 暂停吸附'+(!chart?'　当前中心未命中 UV':'');
    const {right,up}=basis(value);
    const vertices=[[-1,1],[1,1],[1,-1],[-1,-1]].map(([i,j])=>vector(value.center)
      .addScaledVector(right,i*aspect[0]*value.size/2).addScaledVector(up,j*aspect[1]*value.size/2).toArray());
    for(const f of [model,uv]){
      const root=f.overlay;root.replaceChildren();
      if(f===uv&&!chart)continue;
      const map=f===model?f.point:p=>uv.point(chart.uv(p));
      const corners=vertices.map(map),center=map(value.center);
      if(!center||corners.some(p=>!p))continue;
      const top=corners[0].map((v,i)=>(v+corners[1][i])/2);
      const len=Math.max(1,Math.hypot(top[0]-center[0],top[1]-center[1]));
      const [x,y]=top.map((v,i)=>v+22*(v-center[i])/len);
      svg(root,'polygon',{points:corners.join(' '),'data-drag':'move'});
      svg(root,'line',{x1:top[0],y1:top[1],x2:x,y2:y});
      svg(root,'circle',{cx:x,cy:y,r:5,'data-drag':'rotate'});
      for(const [a,b] of corners)svg(root,'rect',{x:a-4,y:b-4,width:8,height:8,'data-drag':'scale'});
      for(const [frame,i,v] of guides)if(frame===f&&v!==null)
        svg(root,'line',{x1:i?0:v,y1:i?v:0,x2:i?'100%':v,y2:i?v:'100%',class:'snap'});
    }
  }
  function begin(f,e){
    const mode=e.target.dataset.drag;
    if(!mode)return;
    const start=value,before=copy,plane=chart,center=vector(start.center),axes=basis(start);
    const rect=uv.canvas.getBoundingClientRect();
    const project=(x,y)=>f===model?viewport.projectorPoint(x,y,start):plane.point((x-rect.left)/rect.width,(y-rect.top)/rect.height);
    const point=project(e.clientX,e.clientY);
    if(!point)return;
    const offset=vector(point).sub(center);
    const map=f===model?model.point:p=>uv.point(plane.uv(p));
    const screen=map(start.center);
    if(!screen)return;
    const snap=targets.map(map).filter(Boolean);
    if(mode==='move'&&!group&&e.altKey)copy=true;
    return {
      move(event){
        let x=event.clientX,y=event.clientY;
        if(mode==='move'){
          const aligned=alignMove(screen,[x-e.clientX,y-e.clientY],snap,event.ctrlKey||event.metaKey);
          guides=aligned.guides.map((v,i)=>[f,i,v]);
          x=e.clientX+aligned.offset[0];y=e.clientY+aligned.offset[1];
          if(x===e.clientX&&y===e.clientY)return preview(start);
        }
        const p=project(x,y);if(!p)return;
        const delta=vector(p).sub(center);
        if(mode==='scale')preview(resize(start,start.size*delta.length()/Math.max(1e-8,offset.length())));
        else if(mode==='rotate'){
          const turn=Math.atan2(offset.clone().cross(delta).dot(axes.normal),offset.dot(delta))*180/Math.PI;
          preview({...start,rotation:start.rotation+turn});
        }else{
          const next=center.clone().add(delta).sub(offset);
          if(f===uv&&!group){
            const target=plane.uv(next.toArray()),hits=hit(target);
            if(hits.length!==1){hint.textContent='此处没有唯一的 UV 映射，请移回模型表面';return;}
            next.copy(vector(hits[0].point));
          }
          preview({...start,center:next.toArray()});
        }
      },
      cancel(){copy=before;preview(start);},
      end(){if(start===value)copy=before;guides=[];}
    };
  }
  return {draw,begin,operations};
}
