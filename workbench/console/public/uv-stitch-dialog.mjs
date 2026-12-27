import {uvSeamPartners} from './uv-topology.mjs';
import {stitchUVIsland} from './uv-stitch.mjs';

// Draw a tightly framed, independent preview. The live selection, image,
// vertex cache and project stay untouched until the user confirms.
function draw(canvas,mesh,size,target,source,next){
  const [width,height]=size;
  const pixel=([u,v])=>[u*width,v*height];
  const point=(id,moving)=>pixel(moving&&next?next.get(id):mesh.points[id]);
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for(const edge of [target,source]){
    for(const id of mesh.groups[3][edge.island]){
      const [u,v]=point(id,edge===source);
      left=Math.min(left,u);right=Math.max(right,u);top=Math.min(top,v);bottom=Math.max(bottom,v);
    }
  }
  const g=canvas.getContext('2d'),scale=Math.min((canvas.width-60)/(right-left),(canvas.height-60)/(bottom-top));
  g.resetTransform();g.clearRect(0,0,canvas.width,canvas.height);
  if(!Number.isFinite(scale))return;
  g.translate(canvas.width/2,canvas.height/2);g.scale(scale,scale);
  g.translate(-(left+right)/2,-(top+bottom)/2);
  const paths=[new Path2D(),new Path2D()];
  for(const edge of mesh.edges){
    const moving=edge.island===source.island;
    if(!moving&&edge.island!==target.island)continue;
    const path=paths[+moving];
    path.moveTo(...point(edge.ids[0],moving));path.lineTo(...point(edge.ids[1],moving));
  }
  g.lineWidth=2/scale;
  for(const [i,path] of paths.entries()){
    g.strokeStyle=i?'#ffa558':'#b9cde5';g.stroke(path);
  }
  g.lineWidth=6/scale;g.lineCap='round';g.strokeStyle='#79d8b5';
  for(const edge of [target,source]){
    g.beginPath();g.moveTo(...point(edge.ids[0],edge===source));g.lineTo(...point(edge.ids[1],edge===source));g.stroke();
  }
}

export function showUVStitch({mesh,ids,set,material,size,signal,focus,keepPaint,tile,commit}){
  const [edge,second]=ids,peer=uvSeamPartners(mesh).get(edge);
  if(peer==null||ids.length>2||second!=null&&second!==peer)throw Error('请选择一条接缝或同一条接缝的两侧');
  if(mesh.edges[edge].island===mesh.edges[peer].island)throw Error('同一座岛的开口无法通过整岛变换缝合');
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog uv-atlas-dialog uv-relax-dialog';
  dialog.setAttribute('aria-label','缝合 UV 岛');
  dialog.innerHTML=`<form>
    <header><h2>缝合 UV 岛</h2><span></span></header>
    <div class="uv-atlas-body">
      <canvas width="768" height="768" aria-label="接缝局部预览"></canvas>
      <section>
        <strong></strong>
        <p>蓝色岛保持原位，橙色岛整体旋转和等比缩放。绿色为接缝。</p>
        <fieldset>
          <label>交换固定侧<input type="checkbox" name="swap"></label>
          <label>查看原布局<input type="checkbox" name="original"></label>
        </fieldset>
        <output aria-live="polite"></output>
        <p class="uv-atlas-warning"></p>
      </section>
    </div>
    <footer class="paint-form-footer"><span role="alert"></span><button type="button">取消</button><button type="submit" disabled>应用</button></footer>
  </form>`;
  const el=q=>dialog.querySelector(q),form=el('form'),{swap,original}=form.elements;
  const cancel=el('[type=button]'),apply=el('[type=submit]'),error=el('[role=alert]');
  el('header span').textContent='UV '+(set+1)+'　'+size.join(' × ');
  el('strong').textContent=material;
  const warning=tile?'仅转移瓦片 '+tile+' 的独立贴图和蒙版，共享涂装不会随动。':keepPaint?'移动时保持涂装。':set?'不影响主 UV 的涂装。':'未开启保持涂装，原贴图不会随岛移动。';
  let plan,writing=false;
  function display(){
    const target=mesh.edges[swap.checked?peer:edge],source=mesh.edges[swap.checked?edge:peer];
    draw(el('canvas'),mesh,size,target,source,!original.checked&&plan?.next);
  }
  function preview(){
    error.textContent='';plan=null;
    try{
      plan=stitchUVIsland(mesh,swap.checked?peer:edge,size,{keepPaint,tile});
      el('output').textContent='旋转 '+plan.angle.toFixed(1)+'°　像素密度 '+(plan.scale*100).toFixed(1)+'%';
    }catch(e){
      el('output').textContent='仅显示原布局';error.textContent=e.message;
    }
    el('.uv-atlas-warning').textContent=(plan?.tiled&&!tile?'结果含 0–1 之外的 UV，请核对瓦片。':'')+warning;
    original.disabled=apply.disabled=!plan;
    original.checked=false;
    display();
  }
  swap.onchange=preview;original.onchange=display;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(writing||!plan)return;
    writing=apply.disabled=cancel.disabled=swap.disabled=true;
    try{await commit(plan.changes);dialog.close();}
    catch(e){writing=apply.disabled=cancel.disabled=swap.disabled=false;error.textContent=e.message;}
  };
  const close=()=>dialog.close();
  cancel.onclick=close;
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{
    signal.removeEventListener('abort',close);dialog.remove();if(!signal.aborted)focus();
  };
  preview();document.body.append(dialog);dialog.showModal();
}
