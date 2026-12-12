// Preview a complete texture set. A settings change invalidates Apply until
// that exact preview has returned from the mesh worker.
export function showUVAtlas({method,material,request,signal,focus,settings,applied}){
  const unwrap=method==='unwrap',title=unwrap?'自动展开':'自动打包';
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog uv-atlas-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML=`<form>
    <header><h2>${title}</h2><span>4096 × 4096</span></header>
    <div class="uv-atlas-body">
      <canvas width="768" height="768" aria-label="UV 布局预览"></canvas>
      <section>
        <strong></strong>
        <p>${unwrap?'按转角切分网格，展开后自动排列 UV 岛。':'保留各岛形状和相对大小，统一缩放后重新排列。'}</p>
        <fieldset>
          ${unwrap?'<label>切分角度 (°)<input name="angle" type="number" min="1" max="85" required></label>':''}
          <label>岛间距 (px)<input name="margin" type="number" min="1" max="128" required></label>
          <label>允许旋转<input type="checkbox" name="rotate"></label>
        </fieldset>
        <output aria-live="polite"></output>
        <p class="uv-atlas-warning">作用于当前纹理集的全部 UV。已有图层贴图、蒙版和笔触会随模型表面重新定位。</p>
      </section>
    </div>
    <footer class="paint-form-footer"><span role="alert"></span><button type="button">取消</button><button type="submit">应用</button></footer>
  </form>`;
  document.body.append(dialog);
  dialog.querySelector('strong').textContent=material;
  const form=dialog.querySelector('form'),fields=form.elements,canvas=form.querySelector('canvas');
  const output=form.querySelector('output'),error=form.querySelector('[role=alert]');
  const cancel=form.querySelector('[type=button]'),apply=form.querySelector('[type=submit]');
  fields.margin.value=settings.margin;fields.rotate.checked=settings.rotate;
  if(unwrap)fields.angle.value=settings.angle;
  let ticket=0,timer,writing=false,ready=null;
  function update(){
    clearTimeout(timer);
    const id=++ticket;
    ready=null;apply.disabled=true;error.textContent='';
    canvas.style.opacity='.4';
    if(!form.checkValidity()){output.textContent='请检查输入范围';return;}
    output.textContent='正在计算布局…';
    const op={type:'uvAtlas',method,material,margin:fields.margin.valueAsNumber,rotate:fields.rotate.checked};
    if(unwrap)op.angle=fields.angle.valueAsNumber;
    timer=setTimeout(async()=>{
      try{
        const result=await request(op,true);
        if(id!==ticket)return;
        drawAtlas(canvas,result.coords);
        output.textContent=result.count+' 个 UV 岛';
        canvas.style.opacity='1';ready=op;apply.disabled=false;
      }catch(e){if(id===ticket){output.textContent='';error.textContent=e.message;}}
    },120);
  }
  form.oninput=update;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(writing||!ready)return;
    writing=true;apply.disabled=cancel.disabled=form.querySelector('fieldset').disabled=true;
    output.textContent='正在写入 UV…';error.textContent='';
    try{
      await request(ready,false);
      if(signal.aborted)return;
      settings.margin=ready.margin;settings.rotate=ready.rotate;
      if(unwrap)settings.angle=ready.angle;
      dialog.close();applied();
    }catch(e){
      writing=false;apply.disabled=cancel.disabled=form.querySelector('fieldset').disabled=false;
      output.textContent='';error.textContent=e.message;
    }
  };
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  const close=()=>dialog.close();
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{
    ticket++;clearTimeout(timer);signal.removeEventListener('abort',close);
    dialog.remove();if(!signal.aborted)focus();
  };
  dialog.showModal();update();
}

function drawAtlas(canvas,parts){
  const g=canvas.getContext('2d'),s=canvas.width;
  g.clearRect(0,0,s,s);
  g.strokeStyle='#363636';g.lineWidth=1;g.beginPath();
  for(let i=1;i<16;i++){
    const t=i*s/16;
    g.moveTo(0,t);g.lineTo(s,t);g.moveTo(t,0);g.lineTo(t,s);
  }
  g.stroke();
  for(const coords of parts){
    g.beginPath();
    for(let i=0;i<coords.length;i+=3){
      const [u,v]=coords[i];g.moveTo(u*s,v*s);
      for(let j=1;j<3;j++){const [x,y]=coords[i+j];g.lineTo(x*s,y*s);}
      g.closePath();
    }
    g.fillStyle='#61472f';g.fill();
    g.strokeStyle='#ffb66fab';g.lineWidth=1.3;g.stroke();
  }
}
