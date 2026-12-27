import {drawingLinks} from './drawing-links.mjs';
import {projectDocument} from './material-focus.mjs';

// Views swap the active stack into paint.layers. Resolve nested smart-image
// references against the whole project before selecting a registered atlas.
export function guideTarget(view,documentId){
  const root=projectDocument(view),primary=root.source.material;
  const names=new Set(drawingLinks(root,documentId).map(b=>b.slot));
  const active=view.source.material;
  const name=names.has(active)?active:names.has(primary)?primary:
    names.values().next().value??(view.pendingTextureSet?primary:active);
  return {primary,name};
}

export function createImageUVGuide({image,toggle,notice,read,onChange,enabled=false}){
  let key=null,request=null,objectUrl=null,error=null,source=null;
  function clear(){
    request?.abort();request=null;
    if(objectUrl)URL.revokeObjectURL(objectUrl);
    objectUrl=null;error=null;
    image.removeAttribute('src');
  }
  function render(){
    toggle.setAttribute('aria-pressed',String(enabled&&!toggle.disabled));
    toggle.title=toggle.disabled?'打开图像文档后可查看原 UV 参考':error?'UV 参考加载失败 · 单击重试':'显示原 UV 参考';
    image.hidden=!enabled||toggle.disabled||!objectUrl;
    notice.hidden=!enabled||toggle.disabled||(!request&&!objectUrl&&!error);
    notice.dataset.error=String(!!error);
    notice.textContent=notice.hidden?'':error?'UV 参考加载失败 · 点击 UV 重试':request?'正在读取原 UV…':source.name+'  原 UV  橙色保护区  红色共享 UV';
    notice.title=error||notice.textContent;
  }
  function sync(){
    const {doc,documentId,visible}=read();
    toggle.disabled=!visible;
    if(!visible||!enabled){
      if(request){request.abort();request=null;}
      if(source&&source.doc!==doc){clear();source=null;key=null;}
      render();return;
    }
    if(doc!==source?.doc||documentId!==source?.documentId||doc.revision!==source?.revision){
      const target=guideTarget(doc,documentId);
      source={doc,documentId,id:doc.id,revision:doc.revision,...target};
      const next=JSON.stringify([doc.id,target.name,doc.source.reviewSource,
        doc.source.files?.[doc.source.reviewSource],doc.source.uvSha256,doc.modeling?.steps]);
      if(next!==key){clear();key=next;}
    }
    if(request||objectUrl||error){render();return;}
    const controller=request=new AbortController();
    render();
    const query=source.name===source.primary?'':'?textureSet='+encodeURIComponent(source.name);
    void fetch('/api/projects/'+doc.id+'/paint/uv-layout'+query,{signal:controller.signal})
      .then(async response=>{
        if(!response.ok)throw Error((await response.json()).error||'无法读取原 UV');
        return response.blob();
      }).then(blob=>{
        if(request!==controller)return;
        objectUrl=URL.createObjectURL(blob);
        image.src=objectUrl;
      }).catch(failure=>{
        if(request===controller)error=failure.message;
      }).finally(()=>{
        if(request===controller){request=null;render();}
      });
  }
  toggle.onclick=()=>{
    if(error){error=null;sync();return;}
    enabled=!enabled;
    if(!enabled&&request){request.abort();request=null;}
    sync();onChange();
  };
  return {sync,get enabled(){return enabled;},dispose:clear};
}
