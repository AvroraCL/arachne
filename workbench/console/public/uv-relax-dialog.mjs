// Draw only triangles touched by this operation, keeping before and after
// in exactly the same frame, even on non-square textures and UDIM sets.
function comparison(canvas,layout,changes,size){
  const paths=[new Path2D(),new Path2D()];
  const lookup=new Map(layout.map(part=>[part.node+':'+part.primitive,part]));
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for(const {node,primitive,points} of changes){
    const {vertices,corners}=lookup.get(node+':'+primitive);
    const next=new Map(points.map(([id,u,v])=>[id,[u,v]]));
    for(let j=0;j<corners.length;j+=3){
      if(!next.has(corners[j])&&!next.has(corners[j+1])&&!next.has(corners[j+2]))continue;
      for(let k=0;k<2;k++){
        for(let i=0;i<3;i++){
          const id=corners[j+i],[u,v]=(k&&next.get(id))||vertices[id];
          const x=u*size[0],y=v*size[1];
          left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
          if(i)paths[k].lineTo(x,y);else paths[k].moveTo(x,y);
        }
        paths[k].closePath();
      }
    }
  }
  const g=canvas.getContext('2d');
  g.resetTransform();
  const scale=Math.min((canvas.width-56)/(right-left),(canvas.height-56)/(bottom-top));
  if(!Number.isFinite(scale))return ()=>{};
  g.translate(canvas.width/2,canvas.height/2);
  g.scale(scale,scale);g.translate(-(right+left)/2,-(bottom+top)/2);
  return original=>{
    g.save();g.resetTransform();g.clearRect(0,0,canvas.width,canvas.height);g.restore();
    g.lineWidth=2/scale;
    g.strokeStyle=original?'#dadada':'#626262';g.stroke(paths[0]);
    if(!original){g.strokeStyle='#ffa558';g.stroke(paths[1]);}
  };
}

const ratio=value=>value==null||value===0?'—':value.toFixed(3)+'×';
export function showUVRelax({material,set,tile,layout,size,selected,preview,commit,focus,signal}){
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog uv-atlas-dialog uv-relax-dialog';
  dialog.setAttribute('aria-label','松弛 UV');
  dialog.innerHTML=`<form>
    <header><h2>松弛 UV</h2><span></span></header>
    <div class="uv-atlas-body">
      <canvas width="768" height="768" aria-label="松弛前后 UV 布局"></canvas>
      <section>
        <strong></strong>
        <p></p>
        <fieldset hidden>
          <label title="先沿松弛方向尝试不同距离，必要时按局部拉伸调整方向。取消勾选使用原步长。">自适应步长<input type="checkbox" name="adaptive" checked></label>
        </fieldset>
        <output aria-live="polite">正在计算局部拉伸…</output>
        <table hidden>
          <thead><tr><th>拉伸</th><th>当前</th><th>松弛后</th></tr></thead>
          <tbody></tbody>
        </table>
        <fieldset hidden>
          <label>仅看原布局<input name="original" type="checkbox"></label>
          <p>灰色为原布局，橙色为松弛后。只统计受影响的三角面，越接近 1× 越好。</p>
        </fieldset>
        <p class="uv-atlas-warning"></p>
        <fieldset hidden><label>仍采用本次松弛<input name="override" type="checkbox"></label></fieldset>
      </section>
    </div>
    <footer class="paint-form-footer"><span role="alert"></span><button type="button">取消</button><button type="submit" disabled>应用</button></footer>
  </form>`;
  const el=q=>dialog.querySelector(q),form=el('form'),{original,override,adaptive}=form.elements;
  const output=el('output'),message=el('.uv-atlas-warning'),error=el('[role=alert]');
  const apply=el('[type=submit]'),cancel=el('[type=button]');
  el('header span').textContent='UV '+(set+1);
  el('strong').textContent=material;
  el('p').textContent=(selected?'已选 '+selected+' 个顶点':'全部内部顶点')+'，固定点和边界不动。'+
    (tile?'仅转移瓦片 '+tile+' 的独立贴图和蒙版，共享涂装不会随动。':'');
  let changes,writing=false,confirm=false;
  function display(classic){
    const result=adaptive.checked&&classic.adaptive||classic;
    const {moved,faces,before,after}=result;
    changes=null;apply.disabled=true;override.checked=original.checked=confirm=false;
    el('table').hidden=override.closest('fieldset').hidden=original.closest('fieldset').hidden=true;
    el('tbody').replaceChildren();
    message.textContent=error.textContent='';
    adaptive.closest('fieldset').hidden=!classic.adaptive||!classic.moved;
    adaptive.onchange=()=>display(classic);
    if(!moved&&classic.moved){
      output.textContent='本次未找到降低拉伸的步长';
      message.textContent='已保留原布局。可取消勾选自适应步长，检查原松弛结果。';
      comparison(el('canvas'),layout,classic.changes,size)(true);
      return;
    }
    if(!moved){
      output.textContent='没有可移动的内部顶点';
      message.textContent='检查选区和固定点。已均匀分布的顶点也可能无需调整。';
      return;
    }
    changes=result.changes;
    output.textContent='移动 '+moved+' 个顶点，影响 '+faces+' 个三角面';
    const row=(label,key,fmt=String)=>{
      const tr=el('tbody').insertRow();
      for(const text of [label,fmt(before[key]),fmt(after[key])])tr.insertCell().textContent=text;
    };
    row('平均','mean',ratio);row('最大','peak',ratio);row('≥ 1.5×','severe');
    if(before.invalid||after.invalid)row('无法测量','invalid');
    el('table').hidden=false;
    const draw=comparison(el('canvas'),layout,changes,size);
    original.closest('fieldset').hidden=false;
    original.onchange=()=>draw(original.checked);draw(false);
    if(before.invalid||after.invalid)message.textContent='部分三角面无法测量，无法完整比较。';
    else if(Math.round(after.mean*1000)>=Math.round(before.mean*1000))message.textContent='平均拉伸没有明显改善。';
    else if(after.severe>before.severe)message.textContent='平均拉伸下降，但高拉伸三角面增加。';
    confirm=!!message.textContent;
    if(!confirm&&Math.round(after.peak*1000)>Math.round(before.peak*1000))
      message.textContent='平均拉伸下降，但最大拉伸增加。';
    override.closest('fieldset').hidden=!confirm;
    override.onchange=()=>apply.disabled=!override.checked;
    apply.disabled=confirm;
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    if(!changes||writing||confirm&&!override.checked)return;
    writing=true;apply.disabled=cancel.disabled=adaptive.disabled=override.disabled=true;error.textContent='';
    try{await commit(changes);dialog.close();}
    catch(e){writing=false;apply.disabled=cancel.disabled=adaptive.disabled=override.disabled=false;error.textContent=e.message;}
  };
  const close=()=>dialog.close();
  cancel.onclick=close;
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{
    signal.removeEventListener('abort',close);dialog.remove();if(!signal.aborted)focus();
  };
  document.body.append(dialog);
  dialog.showModal();
  preview().then(result=>{if(dialog.open)display(result);}).catch(e=>{
    output.textContent='';error.textContent=e.message;
  });
}
