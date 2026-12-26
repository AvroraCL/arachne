import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

// Resolve labels against the selected result, never the current scene's tree.
export async function openRenderIdDialog(doc,frame,signal,submit){
  if(signal.aborted)return;
  const dialog=document.createElement('dialog');
  dialog.className='image-size-dialog render-id-dialog';
  dialog.setAttribute('aria-label','按渲染 ID 着色');
  dialog.innerHTML=`<form>
    <h3>按渲染 ID 着色</h3>
    <label>通道<select name="kind"><option value="object">物体</option><option value="material">材质</option></select></label>
    <label>名称或 ID<select name="target" data-searchable="true"></select></label>
    <label>叠加颜色<input name="color" type="color" value="#ff7a26"></label>
    <label>目标画板<select name="board"><option value="">新建画板并保留成图</option></select></label>
    <label>跟随重新渲染<input name="link" type="checkbox"></label>
    <p>只选取当前镜头可见的部分。可在图层样式中继续调整颜色。</p>
    <output role="alert">正在读取通道</output>
    <footer><button type="button">取消</button><button type="submit" class="primary" disabled>创建着色层</button></footer>
  </form>`;
  const form=dialog.firstElementChild,{kind,target,color,board,link}=form.elements;
  const ok=form.querySelector('.primary'),status=form.querySelector('output');
  for(const [id,image] of Object.entries(doc.paint.imageDocuments??{})){
    if(image.colorSpace!=='linear')board.add(new Option(image.name+'　'+image.width+' × '+image.height,id));
  }
  const abort=new AbortController(),close=()=>dialog.close();
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{signal.removeEventListener('abort',close);abort.abort();dialog.remove();};
  form.querySelector('button').onclick=close;
  document.body.append(dialog);
  for(const select of [kind,target,board])enhanceSelectMenu(select);
  dialog.showModal();
  form.onsubmit=e=>e.preventDefault();
  try{
    const res=await fetch('/api/projects/'+doc.id+'/paint/render-compose',{
      method:'POST',headers:{'Content-Type':'application/json'},signal:abort.signal,
      body:JSON.stringify({jobId:frame.id,action:'labels'})
    });
    const labels=await res.json();
    if(!dialog.open)return;
    if(!res.ok)throw Error(labels.error||'无法读取 EXR 名称');
    function updateList(){
      const options=Object.entries(labels[kind.value+'s']);
      target.replaceChildren(...options.map(([id,name])=>new Option('#'+id+'　'+name,id)));
      syncSelectMenu(target);
      ok.disabled=!options.length;
      status.textContent=ok.disabled?'当前通道没有可选目标':'';
    }
    kind.onchange=updateList;
    updateList();
    form.onsubmit=e=>{
      e.preventDefault();
      if(ok.disabled)return;
      const selection={pick:{kind:kind.value,id:Number(target.value)},color:color.value,
        documentId:board.value||undefined,link:link.checked};
      // A modal blocks workspace navigation. Close it before issuing the edit.
      close();
      submit(selection);
    };
  }catch(error){if(dialog.open)status.textContent=error.message;}
}
