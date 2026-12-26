// Leave room for a collision suffix and extension on byte-limited file systems.
function safeStem(value){
  const normalized=value.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g,'_');
  const base=Array.from(normalized).slice(0,58).join('').trim().replace(/[. ]+$/,'')||'画板';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base)?'_'+base:base;
}
export function boardExportPlan(items){
  const used=new Set();
  return items.map(({name,documentId,comp})=>{
    const stem=safeStem(name+(comp?' - '+comp:''));
    let value=stem,i=1;
    while(used.has(value.toUpperCase()))value=stem+' ('+ ++i+')';
    used.add(value.toUpperCase());
    return {documentId,comp,filename:value+'.png'};
  });
}

export const boardArchiveName=name=>safeStem(name||'画板')+'.zip';

// Only progress and a one-time capability travel through the studio's JS
// heap. The browser download manager streams the ZIP from the local service.
export async function requestBoardArchive({id,revision},items,pngDepth,signal,progress){
  if(!items.length)throw Error('请选择要导出的画板或复合');
  signal.throwIfAborted();
  const plan=boardExportPlan(items),endpoint='/api/projects/'+id+'/paint/board-archive';
  const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},signal,
    body:JSON.stringify({revision,pngDepth,items:plan.map(({documentId,comp})=>({documentId,comp}))})});
  if(!response.ok)throw Error((await response.json()).error||'批量导出失败');
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let text='',download;
  for(;;){
    const {value,done}=await reader.read();
    if(done)break;
    text+=decoder.decode(value,{stream:true});
    const lines=text.split('\n');text=lines.pop();
    for(const line of lines){
      const event=JSON.parse(line);
      if(event.error)throw Error(event.error);
      if(event.download)download=event.download;
      else progress(event.index,plan[event.index].filename);
    }
  }
  signal.throwIfAborted();
  if(!download)throw Error('画板打包未完成');
  return endpoint+'/'+encodeURIComponent(download);
}

export function showBoardExport(project,signal){
  const {id,revision,name,paint}=project.document;
  const modal=document.createElement('dialog');
  modal.setAttribute('aria-label','批量导出画板');
  modal.className='image-size-dialog board-export';
  modal.innerHTML=`<div class="board-content"><h3>批量导出画板</h3>
    <section>
      <div class="board-batch-options"><button>选全部画板</button><button>选全部复合</button><button>清空选择</button>
      <select aria-label="PNG 位深"><option value="">原稿位深</option><option value="8">8 位 PNG</option><option value="16">16 位 PNG</option></select></div>
      <div class="board-batch-list"></div>
    </section>
    <footer><output></output><button>取消</button><button class="primary">导出 ZIP</button></footer></div>`;
  const section=modal.querySelector('section'),list=modal.querySelector('.board-batch-list');
  const [canvases,comps,clear,cancel,save]=modal.querySelectorAll('button');
  const depth=modal.querySelector('select'),status=modal.querySelector('output');
  const items=[];
  let controller;
  for(const [documentId,board] of Object.entries(paint.imageDocuments??{})){
    for(const comp of [undefined,...(board.layerComps??[]).map(view=>view.name)]){
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.checked=!comp;
      const title=document.createElement('span'),size=document.createElement('small');
      title.textContent=comp||board.name;title.title=title.textContent;
      input.setAttribute('aria-label',comp?board.name+' / '+comp:board.name);
      if(comp)label.className='board-variant';
      else size.textContent=board.width+' × '+board.height;
      label.append(input,title,size);list.append(label);
      items.push({name:board.name,documentId,comp,input});
    }
  }
  const selected=()=>items.filter(item=>item.input.checked);
  function update(){
    const count=selected().length;
    save.disabled=!count;status.textContent='已选 '+count+' 张 PNG';
  }
  function choose(kind,value){
    for(const item of items)if(!kind||!!item.comp===(kind==='comp'))item.input.checked=value;
    update();
  }
  canvases.onclick=()=>choose('board',true);
  comps.onclick=()=>choose('comp',true);
  comps.disabled=!items.some(item=>item.comp);
  clear.onclick=()=>choose(null,false);
  list.onchange=update;update();
  function close(){controller?.abort();modal.close();}
  cancel.onclick=close;
  modal.oncancel=event=>{event.preventDefault();close();};
  modal.onclose=()=>{controller?.abort();signal.removeEventListener('abort',close);modal.remove();};
  signal.addEventListener('abort',close,{once:true});
  save.onclick=async()=>{
    const jobs=selected(),pngDepth=Number(depth.value)||undefined;
    controller=new AbortController();
    save.disabled=true;section.inert=true;
    try{
      const url=await requestBoardArchive({id,revision},jobs,pngDepth,controller.signal,
        (i,filename)=>{status.textContent=(i+1)+' / '+jobs.length+'  '+filename;});
      if(!modal.open||controller.signal.aborted)return;
      const link=document.createElement('a');
      link.href=url;link.download=boardArchiveName(name);link.referrerPolicy='no-referrer';
      modal.append(link);link.click();link.remove();
      close();
    }catch(error){
      if(!controller.signal.aborted){status.textContent=error.message;status.title=error.message;}
    }finally{save.disabled=false;section.inert=false;}
  };
  document.body.append(modal);modal.showModal();
}
