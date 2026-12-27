// One clipboard per workbench, shared by drawing areas. It holds a lossless
// snapshot of the source plane, never a link to a mutable layer or preview.
let clipboard=null;
const names={color:'合成',r:'红色',g:'绿色',b:'蓝色',a:'透明度'};
export function createChannelPanel({el,button,stage,toolbar,signal,context,change,paint,read,replace,report}){
  let key='color',busy=false,documentKey='',gray=255;
  const opener=button('通道',()=>toggle(panel.hidden),'RGBA 通道');
  opener.className='document-channels-toggle';toolbar.prepend(opener);
  const panel=el('aside','document-channels'),title=el('div','channel-title');
  panel.setAttribute('aria-label','RGBA 通道面板');
  panel.hidden=true;
  title.append(el('strong','','通道'),button('×',()=>toggle(false),'收起通道面板'));
  const list=el('div','channel-list'),actions=el('div','channel-actions');
  const choices=Object.entries(names).map(([id,name])=>{
    const token=id==='color'?'RGBA':id.toUpperCase();
    const row=button('',()=>choose(id),token+' · '+name);
    row.dataset.plane=id;
    row.append(el('b','',token),el('span','',name),el('span','channel-check','✓'));
    list.append(row);
    return row;
  });
  const settings=el('div','channel-ink'),input=el('input');
  input.type='range';input.min='0';input.max='255';input.step='1';input.value=String(gray);
  input.setAttribute('aria-label','通道灰度');
  input.oninput=()=>{gray=input.valueAsNumber;};
  settings.append(el('span','','灰度'),input);
  const start=button('绘制通道',()=>void execute(()=>paint(key)),'在当前通道绘制');
  const copy=button('复制',()=>void execute(async()=>{
    const source=key,blob=await read(source);
    if(signal.aborted)return;
    clipboard={blob,source};
    message.textContent='已复制 '+source.toUpperCase()+'，选择通道后粘贴';
  }),'复制通道到工作台剪贴板');
  const paste=button('粘贴替换',()=>void execute(()=>insert(clipboard.blob,clipboard.source.toUpperCase())),'粘贴并替换当前通道');
  const file=el('input');file.type='file';file.accept='image/png,.png';file.hidden=true;
  const load=button('从 PNG 替换',()=>{file.value='';file.click();},'以 PNG 灰度替换当前通道，透明区域保留原值');
  file.onchange=()=>{const src=file.files[0];if(src)void execute(()=>insert(src,src.name.replace(/\.png$/i,'')));};
  const save=button('导出 PNG',()=>void execute(async()=>{
    const label=context().image.name,channel=key;
    const blob=await read(channel);
    if(signal.aborted)return;
    const link=el('a');link.href=URL.createObjectURL(blob);link.download=label+'-'+channel.toUpperCase()+'.png';
    link.click();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }),'导出当前通道为灰度 PNG');
  const message=el('output','channel-notice');message.setAttribute('aria-live','polite');
  actions.append(settings,start,copy,paste,load,save);
  panel.append(title,list,actions,message,file);stage.append(panel);
  for(const type of ['pointerdown','mousedown','dblclick','click','wheel','contextmenu'])
    panel.addEventListener(type,e=>{if(!e.target.closest('.workspace-range-field'))e.stopPropagation();});
  panel.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();toggle(false);stage.focus({preventScroll:true});}
    if(e.target===input||e.key==='Escape')e.stopPropagation();
  });
  function toggle(open){
    panel.hidden=!open;
    opener.setAttribute('aria-expanded',String(open));
    sync();
  }
  function choose(id){
    if(id===key||context().busy||busy)return;
    key=id;message.textContent='';
    change(id);sync();
  }
  async function insert(blob,name){
    const label=key.toUpperCase()+' · 替换 · '+name.slice(0,48);
    await replace(key,new File([blob],label+'.png',{type:'image/png'}));
    message.textContent='已替换 '+key.toUpperCase()+' 通道，可隐藏图层还原';
  }
  async function execute(fn){
    if(busy||context().busy||key==='color')return;
    busy=true;message.textContent='';sync();
    try{await fn();}
    catch(error){if(!signal.aborted){message.textContent=error.message;report(error);}}
    finally{busy=false;if(!signal.aborted)sync();}
  }
  function sync(){
    const {id,image,mask,busy:blocked,layer,graySpace}=context();
    if(documentKey!==id||!image||mask||graySpace&&key!=='a'&&key!=='color'){
      key='color';message.textContent='';documentKey=id;
    }
    if(!image||mask)panel.hidden=true;
    opener.disabled=!image||mask;
    opener.setAttribute('aria-expanded',String(!panel.hidden));
    opener.setAttribute('aria-pressed',String(!panel.hidden||key!=='color'));
    opener.textContent=key==='color'?'通道':'通道 · '+key.toUpperCase();
    for(const row of choices){
      row.hidden=graySpace&&['r','g','b'].includes(row.dataset.plane);
      row.setAttribute('aria-pressed',String(row.dataset.plane===key));
      row.disabled=busy||blocked;
    }
    actions.hidden=key==='color';
    start.textContent=layer?.kind==='pixel'&&layer.writeChannel===key?'继续绘制 '+key.toUpperCase():'绘制 '+key.toUpperCase()+' 通道';
    for(const item of [start,copy,paste,load,save,input])item.disabled=busy||blocked||item===paste&&!clipboard;
    paste.title=clipboard?'用 '+clipboard.source.toUpperCase()+' 替换 '+key.toUpperCase():'请先复制一个通道';
    message.hidden=!message.textContent;
  }
  return {sync,get channel(){return key;},get ink(){return '#'+gray.toString(16).padStart(2,'0').repeat(3);},
    get pending(){return busy;},start:()=>execute(()=>paint(key))};
}
