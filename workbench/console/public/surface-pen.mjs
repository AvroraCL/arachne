// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
import {seamOps,seamId,assertSeamSource} from './chromove-seam-ops.mjs';
import {layerLockOwner,layerIsVisible} from './paint-layer-tree.mjs';

function cubic(a,b,t){
  const u=1-t;
  return a.point.map((v,i)=>u*u*(1+2*t)*v+t*t*(3-2*t)*b.point[i]+
    3*t*u*(u*(a.outgoing?.[i]||0)+t*(b.incoming?.[i]||0)));
}
// Only reopen untransformed, single-path colour maps with a unique owner.
// Multi-layer artwork and non-UV projections stay in the full drawing editor.
export function pathSource(doc,materialId){
  const paint=doc?.paint,layers=paint?.layers;
  const m=layers?.find(l=>l.id===materialId),id=m?.documentMaps?.color;
  const image=id&&paint.imageDocuments?.[id];
  if(!image||m.kind!=='fill'||!m.channels.color||m.scale!==1||m.x!==.5||m.y!==.5||m.rotation||
    m.projector||m.projection||m.materialId||layerLockOwner(layers,m)||!layerIsVisible(layers,m)||
    image.width!==4096||image.height!==4096||image.frame||!image.layers.length)return;
  if(layers.flatMap(l=>Object.values(l.documentMaps||{})).filter(v=>v===id).length!==1)return;
  const path=image.paths?.find(p=>p.id===seamId)?.geometry;
  if(!path||image.layers.some(l=>l.shape?.kind!=='path'||l.locked||l.warp||l.visible===false||l.maskEnabled||
    l.rotation||l.stretch?.some(v=>v!==1)||l.opacity!==1||l.blend!=='normal'))return;
  const layer=image.layers.find(l=>l.shape.stroke);
  if(layer)return {id,layer,materialId,path,layers:image.layers,fill:image.layers.find(l=>l.shape.fill)?.shape.fill};
}

export function surfacePen({doc,ids,panes,model,uv,hint,input,button,render,getLookup,hit,toUV,svg}){
  const color=input('颜色','color','#ff702e'),width=input('线宽','number',4);
  width.min=1;width.max=512;
  let path={closed:false,anchors:[]},source=null,selected=-1,result,warning='';
  const loop=button('闭合',()=>{if(path.anchors.length>=3){path.closed=!path.closed;refresh();}});
  const fill=input('填色','checkbox','');
  const route=(p,w,f)=>getLookup().routePath(p,w,f);
  const ink=()=>({stroke:color.value,strokeWidth:Math.max(1,Math.min(512,Math.round(+width.value||1))),
    fill:fill.checked&&path.closed?color.value:null});
  function refresh(){
    result=null;warning='';
    loop.setAttribute('aria-pressed',String(path.closed));fill.disabled=!path.closed;
    const style=ink();
    if(path.anchors.length>1){
      try{result=route(path,style.strokeWidth,!!style.fill);}
      catch(error){warning=error.message;}
    }
    render();
  }
  for(const field of [width,color,fill])field.onchange=refresh;
  function remove(){
    if(selected<0)return;
    path.anchors.splice(selected,1);selected=path.anchors.length-1;
    if(path.anchors.length<3)path.closed=false;
    refresh();
  }
  button('删点',remove);
  const previous=ids.length===1&&pathSource(doc,ids[0]);
  if(previous?.path)button('编辑原路径',()=>{
    try{
      assertSeamSource(previous,route);
      path=structuredClone(previous.path);source=previous;selected=-1;
      color.value=source.layer.shape.stroke;width.value=source.layer.shape.strokeWidth;
      fill.checked=!!source.fill;refresh();
    }catch(error){hint.textContent=error.message;}
  });
  function draw(){
    hint.textContent=warning||'单击加点，拖动拉出方向柄，拖动节点改位置　'+path.anchors.length+' 个节点　'+(result?.paths.length||0)+' 段';
    for(const pane of panes){
      const root=pane.overlay;root.replaceChildren();
      const map=pane===uv?uv.point:p=>{
        const list=hit(p);
        return list.length===1?model.point(list[0].point):null;
      };
      function outline(curve,filled){
        const nodes=curve.anchors,n=nodes.length;
        let d='',pen=false;
        for(let i=0;i<n-1+Number(curve.closed);i++){
          for(let j=0;j<=16;j++){
            const p=map(cubic(nodes[i],nodes[(i+1)%n],j/16));
            if(!p){pen=false;continue;}
            d+=(pen?'L':'M')+p.join(',');pen=true;
          }
        }
        if(d)svg(root,'path',{d,stroke:color.value,'stroke-width':2,fill:filled?color.value:'none','fill-opacity':.38});
      }
      for(const piece of result?.paths||[])outline(piece,false);
      for(const piece of result?.regions||[])outline(piece,true);
      path.anchors.forEach((node,i)=>{
        const p=map(node.point);if(!p)return;
        if(i===selected)for(const key of ['incoming','outgoing']){
          const v=node[key];if(!v)continue;
          const q=map(node.point.map((x,j)=>x+v[j]));
          if(q)svg(root,'line',{x1:p[0],y1:p[1],x2:q[0],y2:q[1]});
        }
        svg(root,'circle',{cx:p[0],cy:p[1],r:5,'data-index':i,class:i===selected?'selected':''});
      });
    }
  }
  function begin(pane,e){
    const p=toUV(pane,e);if(!p)return;
    const existing=e.target.dataset.index!==undefined,old=structuredClone(path);
    if(!existing&&path.anchors.length>=256){hint.textContent='请分为两条路径绘制';return;}
    if(!existing&&hit(p).length!==1){hint.textContent='请在有唯一 UV 映射的表面加点';return;}
    selected=existing?Number(e.target.dataset.index):path.anchors.push({point:p})-1;
    const node=path.anchors[selected];
    refresh();
    return {
      move(event){
        const q=toUV(pane,event);if(!q)return;
        if(existing&&!event.shiftKey)node.point=q;
        else{
          node.outgoing=q.map((v,i)=>v-node.point[i]);
          node.incoming=node.outgoing.map(v=>-v);
        }
        refresh();
      },
      cancel(){path=old;selected=-1;refresh();}
    };
  }
  function operations(){
    refresh();
    if(!result)throw Error(warning||'请至少添加两个节点');
    return seamOps(path,result.paths,ink(),source?'跨缝路径':'跨缝路径 '+(Object.keys(doc.paint.imageDocuments||{}).length+1),source,result.regions);
  }
  fill.disabled=true;
  return {draw,begin,operations,key(e){
    if(e.key==='Backspace'||e.key==='Delete'){remove();return true;}
    return false;
  }};
}
