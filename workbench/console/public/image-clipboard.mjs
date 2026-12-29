import {documentClip,editingSide} from './image-document-size.mjs';
import {clipboardPngGeometry,planClipboardEdit} from './uv-selection-geometry.mjs';

export const clipboardImageLimit=24*1024*1024;
const listeners=new Set();
let clipboard=null,request=null;
const notify=()=>{for(const listener of listeners)listener();};

const nativeGrid=doc=>!!doc&&Math.max(doc.width,doc.height)>editingSide;
function boardCenter(doc){
  if(!doc)return;
  const [x,y,x1,y1]=documentClip(doc);
  return [(x+x1)/2,(y+y1)/2];
}

export function imageClipboardPlacement(width,height,center,fit=false,doc){
  return planClipboardEdit({action:'placement',width,height,center:center??boardCenter(doc),fit,native:nativeGrid(doc)});
}

export function imageClipboardPaste({width,height,center,projectId,documentId},destinationProject,destinationDocument,inPlace,doc){
  return planClipboardEdit({action:'paste',image:{width,height,center,projectId,documentId},
    projectId:destinationProject,documentId:destinationDocument,inPlace,center:boardCenter(doc),native:nativeGrid(doc)});
}

export async function clipboardPngSize(file){
  return clipboardPngGeometry(new Uint8Array(await file.slice(0,24).arrayBuffer()));
}

function writeDesktopImage(png,signal){
  const write=window.arachneDesktop?.writeImageClipboard;
  const handlers=window.webkit?.messageHandlers,mac=handlers?.arachneImageClipboard;
  if(!write&&!mac&&!handlers?.arachne)return null;
  return png.then(async file=>{
    if(!write&&!mac)throw Error('请更新阿拉克涅桌面版以使用系统剪贴板');
    if(file.size>clipboardImageLimit)throw Error('内容超过 24 MiB，无法写入系统剪贴板，可在阿拉克涅内粘贴');
    const bytes=write?await file.arrayBuffer():await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onerror=()=>reject(reader.error);
      reader.onload=()=>resolve(String(reader.result).split(',',2)[1]);
      reader.readAsDataURL(file);
    });
    signal.throwIfAborted();
    const written=await (write?write(bytes):mac.postMessage(bytes));
    signal.throwIfAborted();
    return written;
  });
}

export function copyImagePixels(origin,region,{merged=false,cut=false,doc}={}){
  request?.abort();
  const controller=request=new AbortController();
  notify();
  const copied=(async()=>{
    const {body,center}=planClipboardEdit({action:'copy',origin,region,merged,cut,native:nativeGrid(doc)});
    const response=await fetch('/api/projects/'+origin.id+'/paint/image-clipboard',{
      method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
      body:JSON.stringify(body)
    });
    if(response.status===204)throw Error('图像已变化，请重新复制');
    if(!response.ok)throw Error((await response.json()).error||'复制图像失败');
    const blob=await response.blob();
    if(cut&&blob.size>clipboardImageLimit)throw Error('剪切内容超过 24 MiB，请缩小选区后重试');
    if(controller.signal.aborted)throw new DOMException('复制已取消','AbortError');
    const file=new File([blob],'粘贴图像.png',{type:'image/png'});
    const [width,height]=await clipboardPngSize(file);
    if(request!==controller)throw new DOMException('复制已取消','AbortError');
    clipboard={file,projectId:origin.id,documentId:origin.documentId,width,height,center};
    return clipboard;
  })();
  const png=copied.then(value=>value.file);
  const desktop=writeDesktopImage(png,controller.signal);
  const delivered=desktop?Promise.all([copied,desktop]).then(([value,written])=>{
    if(written!==true)throw Error('系统剪贴板写入失败，可在阿拉克涅内粘贴');
    return value;
  }):copied;
  if(!desktop&&navigator.clipboard?.write&&typeof ClipboardItem==='function'){
    void png.catch(()=>{});
    try{void navigator.clipboard.write([new ClipboardItem({'image/png':png})]).catch(()=>{});}catch{}
  }else if(!desktop)void png.catch(()=>{});
  return delivered.finally(()=>{
    if(request===controller){request=null;notify();}
  });
}

export const imageCopyPending=()=>request!==null;
export const copiedImage=()=>imageCopyPending()?null:clipboard;
export function onImageClipboardChange(listener){
  listeners.add(listener);
  return ()=>listeners.delete(listener);
}
