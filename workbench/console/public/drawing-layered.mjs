import {enhanceSelectMenu} from './paint-select.mjs';

// Keep layer structure by default. Reading the merged image needs consent.
export const layeredFileTypes='.psd,.ora,image/vnd.adobe.photoshop,image/openraster';
export function layeredFormat(file){
  const ext=/\.(ora|psd)$/i.exec(file?.name??'')?.[1];
  if(ext)return ext.toLowerCase();
  if(file?.type==='image/openraster')return 'ora';
  if(['image/vnd.adobe.photoshop','image/x-photoshop','application/x-photoshop'].includes(file?.type))return 'psd';
  return null;
}

const formats={psd:'PSD',ora:'OpenRaster'};
const exportNotes={
  psd:'位图蒙版可继续编辑。文字、形状和效果按层转为像素。',
  ora:'文字、形状、图层蒙版和效果按层转为像素。组蒙版和剪贴关系请改用 PSD。'
};
const outputSpace=image=>image?.bitDepth===16?'16 位 sRGB':'8 位 sRGB';
export function layeredChoices(run,image){
  return Object.entries(formats).map(([format,label])=>({
    label:'分层 '+label,icon:'layers',shortcut:outputSpace(image),run:()=>run(format),
    title:exportNotes[format]
  }));
}

function messageDialog(title,lines,actions,signal,{focusCancel=false,profile,placed=false}={}){
  if(signal.aborted)return Promise.resolve('');
  const dialog=document.createElement('dialog');
  dialog.className='image-size-dialog image-profile-dialog';dialog.setAttribute('aria-label',title);
  const form=document.createElement('form'),heading=document.createElement('h3');
  form.method='dialog';heading.textContent=title;form.append(heading);
  for(const text of lines){
    const line=document.createElement('p');line.className='profile-source';line.textContent=text;
    form.append(line);
  }
  let space;
  if(profile){
    const label=document.createElement('label');
    space=document.createElement('select');
    space.setAttribute('aria-label','分层副本颜色空间');
    space.append(new Option('sRGB（兼容）','srgb'),new Option('保留 '+profile+'（嵌入 ICC）','document'));
    label.append('颜色空间',space);form.append(label);
    enhanceSelectMenu(space);
  }
  let extent;
  if(placed){
    const label=document.createElement('label');
    extent=document.createElement('select');
    extent.setAttribute('aria-label','画板外像素');
    extent.append(new Option('裁切到画板','crop'),new Option('保留原尺寸置入图层','keep'));
    label.append('画板外像素',extent);form.append(label);
    const warning=document.createElement('p');
    warning.className='profile-source';warning.hidden=true;
    warning.textContent='将包含画板外的图像内容。仅适用于原尺寸、像素对齐的图像层。变形、特效或需应用蒙版的图层仍按画板裁切。';
    form.append(warning);
    extent.addEventListener('change',()=>{warning.hidden=extent.value!=='keep';});
    enhanceSelectMenu(extent);
  }
  const footer=document.createElement('footer');
  for(const [value,label] of actions){
    const button=document.createElement('button');
    button.type='submit';button.value=value;button.textContent=label;
    footer.append(button);
  }
  footer.lastElementChild.className='primary';
  form.append(footer);dialog.append(form);
  return new Promise(resolve=>{
    const close=()=>dialog.close('');
    dialog.onclose=()=>{
      signal.removeEventListener('abort',close);
      const action=dialog.returnValue;
      dialog.remove();
      resolve(action==='psd'||action==='ora'
        ?{layered:action,retainProfile:space?.value==='document',keepPlaced:extent?.value==='keep'}
        :action);
    };
    document.body.append(dialog);dialog.showModal();
    signal.addEventListener('abort',close,{once:true});
    (focusCancel?footer.firstElementChild:footer.lastElementChild).focus();
  });
}

export function chooseEmbeddedComposite(file,reason,signal){
  return messageDialog('打开合成副本',[
    reason,
    '可从「'+file.name+'」读取保存时的合成画面。新画板只有一层，不能单独编辑原有图层和效果。原文件保留。'
  ],[['','取消'],['composite','打开合成副本']],signal,{focusCancel:true});
}

export function chooseLayeredCopy(image,format,signal,profile){
  const label=formats[format];
  const channel=image.layers.find(layer=>layer.writeChannel);
  if(channel)return messageDialog('导出分层 '+label,[
    '「'+channel.name+'」只写入 '+channel.writeChannel.toUpperCase()+' 通道，颜色或透明度取决于下方图层。',
    '单独输出这个图层会改变画面。可将当前合成画面导出为 PNG，继续修改通道请保留原工程。'
  ],[['','取消'],['png','导出 PNG']],signal,{focusCancel:true});
  const placed=image.layers.some(layer=>layer.kind==='image'&&layer.asset&&!layer.text&&!layer.embedded&&
    !layer.rotation&&!layer.warp&&!layer.styles&&!layer.edgeDecontaminate&&!layer.writeChannel&&
    (format==='psd'||!layer.maskEnabled));
  return messageDialog('导出分层 '+label,[
    image.name+'　'+image.width+' × '+image.height+' px　'+(profile?(image.bitDepth??8)+' 位':outputSpace(image)),
    '保留图层组、可见性、不透明度和常用混合模式。'+exportNotes[format],
    profile?'转为 sRGB 可能裁切超出色域的颜色。保留原配置时，请用支持 ICC 的软件打开。':'工程原稿不变。只需当前合成画面时可导出 PNG。'
  ],[['','取消'],['png','导出 PNG'],[format,'导出 '+label]],signal,{profile,placed});
}

export function showLayeredWarnings(warnings,signal){
  if(!warnings?.length)return;
  return messageDialog('已打开分层画板',[...new Set(warnings)], [['ok','知道了']],signal);
}

export async function layeredOutput({id,revision,documentId},format,signal,originalSpace,onKept){
  const response=await fetch('/api/projects/'+id+'/paint/image-layered-export',{
    method:'POST',headers:{'Content-Type':'application/json'},signal,
    body:JSON.stringify({revision,documentId,format,...(originalSpace&&{colorSpace:'document'}),...(onKept&&{keepPlaced:true})})
  });
  if(response.status===204||response.status===409)throw Error('画板已变化，请重新导出');
  if(!response.ok){
    const reason=(await response.json().catch(()=>null))?.error||'分层导出失败';
    throw Error(reason.includes('PNG')?reason:reason+'。需要保留合成外观时请导出 PNG。');
  }
  if(originalSpace&&response.headers.get('X-Paint-Color-Space')!==originalSpace){
    await response.body?.cancel();
    throw Error('分层副本未保留画板颜色配置，请更新工作台后重试');
  }
  const count=Number(response.headers.get('X-Paint-Kept-Placed'));
  if(onKept&&(!Number.isSafeInteger(count)||count<1)){
    await response.body?.cancel();
    throw Error('未确认保留原尺寸图层，请更新工作台后重试');
  }
  const blob=await response.blob();
  if(!signal.aborted)onKept?.(count);
  return blob;
}
