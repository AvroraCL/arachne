// A failed press may offer a change of target, but must never replay the press.
export function paintObstruction(stage,signal,{project,viewport,addLayer,switchSlot,error}){
  const notice=document.createElement('div');
  notice.className='paint-obstruction';notice.hidden=true;
  notice.setAttribute('role','status');stage.append(notice);
  let timer;
  function close(){clearTimeout(timer);notice.hidden=true;notice.replaceChildren();}
  signal.addEventListener('abort',close,{once:true});
  stage.addEventListener('keydown',event=>{if(event.key==='Escape')close();},{signal});
  stage.addEventListener('pointerdown',event=>{if(!notice.contains(event.target))close();},{capture:true,signal});
  return (event,state)=>{
    const doc=project.document;
    if(!doc)return;
    const hit=viewport.pickTargetUV(event.clientX,event.clientY,true,true)?.sourceMaterial;
    const layer=state.layer,mask=!!state.maskTarget;
    const reason=project.brushBlock({hit,mask,hidden:layer?.visible===false,locked:!!layer?.locked,
      missing:!layer||(!mask&&layer.kind!=='paint')||!!state.wrongTarget});
    const messages={
      miss:'请在有 UV 的模型表面落笔',switch:'这里是 '+hit+'，当前为 '+doc.source.material,
      locked:'请先解锁图层或所在组',hidden:'请先显示图层和所在组',
      mask:'请先选中蒙版缩略图',layer:'请选择绘制层',busy:'请等待当前编辑完成后重试'
    };
    notice.textContent=messages[reason];
    if(reason==='switch'||reason==='layer'){
      const action=document.createElement('button');action.type='button';
      action.textContent=reason==='switch'?'切换至 '+hit:'新建绘制层';
      action.onclick=async()=>{
        close();
        if(doc!==project.document||signal.aborted)return;
        try{if(reason==='switch')await switchSlot(hit);else await addLayer();}
        catch(failure){error(failure);}
      };
      notice.append(action);
    }
    notice.hidden=false;
    const bounds=stage.getBoundingClientRect();
    notice.style.left=Math.max(6,Math.min(event.clientX-bounds.left+12,bounds.width-notice.offsetWidth-6))+'px';
    notice.style.top=Math.max(6,Math.min(event.clientY-bounds.top+16,bounds.height-notice.offsetHeight-6))+'px';
    timer=setTimeout(close,5000);
  };
}
