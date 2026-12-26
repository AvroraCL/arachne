import {renderPickLimit} from './render-drawing-targets.mjs';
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
    <button type="button" class="render-id-add" disabled>加入批量</button>
    <div class="render-id-list" role="list" aria-label="待着色目标" hidden></div>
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
  form.querySelector('footer button').onclick=close;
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
    const add=form.querySelector('.render-id-add'),list=form.querySelector('.render-id-list');
    const pending=new Map(),tip=form.querySelector('p');
    const singleTip=tip.textContent;
    const current=()=>({kind:kind.value,id:Number(target.value)});
    function sync(){
      const key=kind.value+':'+target.value;
      const duplicate=pending.get(key);
      if(duplicate)color.value=duplicate.swatch.value;
      add.disabled=!target.value||!!duplicate||pending.size>=renderPickLimit;
      add.textContent=duplicate?'已加入批量':'加入批量';
      list.hidden=!pending.size;
      tip.textContent=pending.size?'仅列表中的目标会独立成层，可一次撤销整批。':singleTip;
      ok.disabled=!pending.size&&!target.value;
      ok.textContent=pending.size?'创建 '+pending.size+' 个着色层':'创建着色层';
      status.textContent=pending.size>=renderPickLimit?'每批最多 '+renderPickLimit+' 个目标':ok.disabled?'当前通道没有可选目标':'';
    }
    color.oninput=()=>{
      const selected=pending.get(kind.value+':'+target.value);
      if(selected)selected.swatch.value=color.value;
    };
    add.onclick=()=>{
      if(add.disabled)return;
      const key=kind.value+':'+target.value;
      const row=document.createElement('div'),swatch=document.createElement('input');
      const title=document.createElement('span'),remove=document.createElement('button');
      title.textContent=kind.selectedOptions[0].text+' '+target.selectedOptions[0].text;
      title.title=title.textContent;
      swatch.type='color';swatch.value=color.value;swatch.setAttribute('aria-label',title.textContent+' 颜色');
      swatch.oninput=()=>{if(key===kind.value+':'+target.value)color.value=swatch.value;};
      remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','移除 '+title.textContent);
      remove.onclick=()=>{pending.delete(key);row.remove();sync();};
      row.setAttribute('role','listitem');
      row.append(swatch,title,remove);list.append(row);
      pending.set(key,{pick:current(),swatch});
      sync();list.scrollTop=list.scrollHeight;
    };
    function updateList(){
      const options=Object.entries(labels[kind.value+'s']);
      target.replaceChildren(...options.map(([id,name])=>new Option('#'+id+'　'+name,id)));
      syncSelectMenu(target);
      sync();
    }
    kind.onchange=updateList;
    target.onchange=sync;
    updateList();
    form.onsubmit=e=>{
      e.preventDefault();
      if(ok.disabled)return;
      const staged=[...pending.values()];
      const selection={documentId:board.value||undefined,link:link.checked,...(staged.length
        ?{picks:staged.map(item=>item.pick),colors:staged.map(item=>item.swatch.value)}
        :{pick:current(),color:color.value})};
      // A modal blocks workspace navigation. Close it before issuing the edit.
      close();
      submit(selection);
    };
  }catch(error){if(dialog.open)status.textContent=error.message;}
}
