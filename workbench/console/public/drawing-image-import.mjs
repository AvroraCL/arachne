import {pngFileLimit,pngFileError} from './drawing-png.mjs';
import {outputProfileMode} from './image-output-profile.mjs';
import {fillWorkingSpaces,fillProjectImageSpaces} from './image-color-spaces.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {clipboardImageLimit} from './image-clipboard.mjs';
import {inspectDrawingImage,supportsDrawingImageSize} from './uv-selection-geometry.mjs';

export const brushImageTypes='image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
export const drawingImageTypes=brushImageTypes+',image/tiff,.tif,.tiff,image/svg+xml,.svg';
const maxBytes=clipboardImageLimit;
const supportedTypes=new Set(['image/png','image/jpeg','image/webp','image/tiff','image/x-tiff']);

export function isDrawingSVG(file){
  return file?.type==='image/svg+xml'||/\.svg$/i.test(file?.name??'');
}

export function acceptsDrawingImage(file){
  if(isDrawingSVG(file))return true;
  return !!file&&(supportedTypes.has(file.type)||
    (!file.type||file.type==='application/octet-stream')&&/\.(png|jpe?g|webp|tiff?)$/i.test(file.name));
}

async function decode(file){
  if(typeof createImageBitmap==='function'){
    try{
      const image=await createImageBitmap(file,{imageOrientation:'from-image'});
      return {image,width:image.width,height:image.height,dispose:()=>image.close()};
    }catch{}
  }
  const image=new Image(),url=URL.createObjectURL(file);
  image.src=url;
  try{
    await image.decode();
    return {image,width:image.naturalWidth,height:image.naturalHeight,dispose:()=>URL.revokeObjectURL(url)};
  }catch(error){
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function prepareDrawingImage(file,{preserveProfile=false}={}){
  if(isDrawingSVG(file)||!acceptsDrawingImage(file))throw Error('请选择 PNG、JPEG、WebP 或 TIFF 图片');
  if(file.size>pngFileLimit)throw Error(pngFileError);
  const inspect=async length=>inspectDrawingImage(new Uint8Array(await file.slice(0,length).arrayBuffer()),file.size,preserveProfile);
  let header=await inspect(32);
  if(header.format==='png'&&(preserveProfile||file.size<=maxBytes))return {file,size:header.size};
  if(file.size>maxBytes)throw Error('此格式或用途的图片不能超过 24 MiB');
  // The importer places the oriented image using the same decode that reads its ICC.
  if(preserveProfile)return {file,format:header.format};
  // JPEG metadata can span several segments before the frame header.
  for(let length=65536;!header.size;length*=2)header=await inspect(length);
  let decoded;
  try{decoded=await decode(file);}
  catch{throw Error('浏览器无法解码这张图片');}
  try{
    const {image,width,height}=decoded;
    if(!supportsDrawingImageSize(width,height))throw Error('图片宽高不能超过 8192 像素');
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d',{alpha:true,colorSpace:'srgb'});
    if(!context)throw Error('浏览器无法创建图片画布');
    context.drawImage(image,0,0);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    canvas.width=canvas.height=1;
    if(!blob)throw Error('浏览器无法转换图片');
    if(blob.size>maxBytes)throw Error('转换后的 PNG 超过 24 MiB，请缩小图片后导入');
    const name=(file.name.replace(/\.[^.]*$/,'')||'导入图片')+'.png';
    return {file:new File([blob],name,{type:'image/png'}),size:[width,height]};
  }finally{decoded.dispose();}
}

export function chooseOpenImageSpace(file,signal,workingSpace){
  const dialog=document.createElement('dialog');
  dialog.className='image-size-dialog image-profile-dialog';dialog.setAttribute('aria-label','打开图像');
  dialog.innerHTML=`<form><h3>打开图像</h3><p class="profile-source"></p>
    <label>源配置<select aria-label="打开图像的源配置"></select></label>
    <div class="profile-file" hidden><label>自定 ICC</label><button type="button" class="profile-choose-file">选择配置文件…</button><input type="file" accept=".icc,.icm" hidden></div>
    <label>${workingSpace?'导入用途':'文档空间'}<select aria-label="打开图像的颜色空间"></select></label>
    <p class="profile-source profile-open-note"></p>
    <footer><button type="button">取消</button><button class="primary" type="submit">打开</button></footer></form>`;
  dialog.querySelector('.profile-source').textContent=file.name;
  const select=dialog.querySelector('[aria-label=打开图像的颜色空间]'),note=dialog.querySelector('.profile-open-note');
  if(workingSpace)fillProjectImageSpaces(select,workingSpace);
  else{fillWorkingSpaces(select);select.prepend(new Option('自动 · 读取源图像配置','auto'));select.value='auto';}
  const source=dialog.querySelector('[aria-label=打开图像的源配置]'),fileRow=dialog.querySelector('.profile-file');
  const fileInput=fileRow.querySelector('input'),choose=fileRow.querySelector('button'),submit=dialog.querySelector('[type=submit]');
  fillWorkingSpaces(source,'auto',id=>id!=='linear');
  source.prepend(new Option('读取文件配置','auto'),new Option('指定 ICC 文件…','file'));source.value='auto';
  let profile;
  function update(){
    const raw=select.value==='linear',custom=!raw&&source.value==='file';
    source.disabled=raw;syncSelectMenu(source);
    fileRow.hidden=!custom;submit.disabled=custom&&!profile;
    if(raw){note.textContent='按通道数值打开，适用于粗糙度、法线和蒙版。';return;}
    if(source.value!=='auto'){
      note.textContent='按指定源配置解释原图数值，然后转入文档空间。16 位 PNG 保留源位深。';return;
    }
    note.textContent=select.value==='auto'?'识别到的配置会作为文档空间。其他彩色 ICC 转入 ProPhoto RGB，未标记的彩色图按 sRGB 打开。16 位 PNG 保留源位深。':
      (workingSpace?'按源图像配置转换到工程工作色彩空间，16 位 PNG 保留源位深。':'按源图像配置转换到所选空间，16 位 PNG 保留源位深。');
  }
  select.onchange=source.onchange=update;
  choose.onclick=()=>fileInput.click();
  fileInput.onchange=async()=>{
    const picked=fileInput.files[0];
    profile=null;choose.textContent=picked?.name||'选择配置文件…';update();
    if(!picked)return;
    try{
      outputProfileMode(new Uint8Array(await picked.slice(0,128).arrayBuffer()),picked.size);
      if(fileInput.files[0]===picked){profile=picked;update();}
    }catch(error){if(fileInput.files[0]===picked)note.textContent=error.message;}
  };
  return new Promise(resolve=>{
    let result;
    const close=()=>dialog.close();
    dialog.querySelector('footer button[type=button]').onclick=close;
    dialog.querySelector('form').onsubmit=event=>{event.preventDefault();
      result={openWorkingSpace:select.value};
      if(!source.disabled&&source.value!=='auto'){
        if(source.value==='file'){if(!profile)return;result.profile=profile;}
        else result.sourceSpace=source.value;
      }
      close();};
    dialog.onclose=()=>{signal.removeEventListener('abort',close);dialog.remove();resolve(result);};
    document.body.append(dialog);
    for(const picker of [source,select])enhanceSelectMenu(picker,{menuClass:'image-profile-menu'});
    update();dialog.showModal();
    signal.addEventListener('abort',close,{once:true});dialog.querySelector('[type=submit]').focus();
  });
}
