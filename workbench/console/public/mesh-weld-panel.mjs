import {studio} from './studio-runtime.mjs';
// The selection belongs to the mesh before the weld. Re-evaluate that same
// recipe step when its settings change, even after the viewport reloads the GLB.
export function createWeldPanel(stage,{origin,request,preview,undo}){
  const panel=document.createElement('details');
  panel.className='mesh-weld-panel';
  panel.hidden=true;
  panel.innerHTML=`<summary>按距离合并 <span></span></summary>
    <label><span>合并距离</span><input name="mm" aria-label="合并距离（局部 mm）" type="number" min="0" step="any" data-scrub-number data-scrub-speed=".01" data-scrub-suffix=" mm"></label>
    <label><input name="centroid" type="checkbox">向质心合并</label>
    <label><input name="useUnselected" type="checkbox">未选中项</label>
    <label><input name="sharpEdges" type="checkbox">锐边</label>
    <output aria-live="polite"></output>`;
  panel.setAttribute('aria-label','调整按距离合并');
  stage.append(panel);
  const field=name=>panel.querySelector('input[name="'+name+'"]');
  const status=panel.querySelector('output');
  let session=null;
  function clearDraft(s){s?.clear?.();if(s)s.clear=null;}
  function close(){clearDraft(session);session=null;panel.hidden=true;}
  function valid(s){const doc=origin();return doc?.id===s.id&&doc.revision===s.revision;}

  async function drain(s){
    while(s===session&&s.next){
      if(!valid(s)){close();break;}
      const {operation,draft}=s.next;s.next=null;
      try{
        if(!draft&&s.last&&Object.keys(s.last).every(key=>operation[key]===s.last[key])){
          clearDraft(s);status.textContent='已合并 '+s.count+' 个顶点';continue;
        }
        const result=await request({id:s.id,revision:s.revision},{operation,index:s.index,weldStart:s.start,preview:draft},doc=>{
          s.revision=doc.revision;s.index=doc.meshStepIndex;
        });
        if(s!==session)break;
        if(draft){
          if(!s.scrubbing)continue;
          clearDraft(s);
          s.clear=preview(operation,result.parts);
          status.textContent='合并 '+result.mergedCount+' 个顶点';
        }else{
          clearDraft(s);
          s.last=operation;s.count=result.mergedCount;
          if(!s.next)status.textContent='已合并 '+result.mergedCount+' 个顶点';
        }
      }catch(error){
        if(s===session){clearDraft(s);if(!s.next)status.textContent=error.message;}
      }
    }
  }
  function update(draft=false){
    const s=session;if(!s)return;
    const mm=field('mm').valueAsNumber;
    panel.querySelector('summary span').textContent=mm>0?Number((mm/1000).toPrecision(10))+' m':'';
    if(!(mm>0)){s.next=null;status.textContent='请输入大于零的距离';return;}
    const operation={...s.operation,mm,centroid:field('centroid').checked,useUnselected:field('useUnselected').checked,sharpEdges:field('sharpEdges').checked};
    s.next={operation,draft};
    if(!draft||!s.clear)status.textContent='正在计算…';
    if(!s.running)s.running=drain(s).finally(()=>{s.running=null;});
  }
  panel.addEventListener('input',event=>{
    if(!session||!event.target.name)return;
    session.scrubbing=!!event.target.closest('[data-dragging]');
    update(session.scrubbing);
  });
  panel.addEventListener('change',event=>{
    if(!session?.scrubbing||event.target!==field('mm'))return;
    session.scrubbing=false;update();
  });
  panel.addEventListener('workspace-range-cancel',()=>{
    if(!session)return;
    session.scrubbing=false;clearDraft(session);
  });
  panel.addEventListener('keydown',event=>{
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'&&!event.target.closest('.workspace-range-editor')){
      event.preventDefault();event.stopPropagation();undo(event.shiftKey?'redo':'undo');
    }
  });
  return {
    open(operation){
      const {id,revision}=origin();
      session={id,revision,start:revision,operation,index:undefined};
      field('mm').value=String(studio.weld);field('mm').dispatchEvent(new Event('range-ui'));
      field('centroid').checked=true;field('useUnselected').checked=false;field('sharpEdges').checked=false;
      panel.hidden=false;panel.open=true;update();
    },
    sync(){if(session&&!valid(session))close();},
    async finish(){const s=session;if(!s)return;await s.running;if(session===s)close();},
    close,dispose(){close();panel.remove();}
  };
}
