import {meshLabels} from './mesh-operation-dialog.mjs';
import {stackModifier,linkable} from './modifier-stack-data.mjs';

export function createModifierStack({request,focus,edit,origin,signal}){
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog modifier-stack';
  dialog.setAttribute('aria-label','修改器堆栈');
  dialog.innerHTML='<header><h2>修改器堆栈</h2><span></span></header><div class="paint-form-content"></div>'+
    '<footer class="paint-form-footer"><span role="alert"></span><button>关闭</button></footer>';
  document.body.append(dialog);
  const list=dialog.querySelector('.paint-form-content'),status=dialog.querySelector('[role=alert]');
  let pending=false,drag=null;
  const close=dialog.querySelector('footer button');
  close.onclick=()=>dialog.close();
  const analyze=button('分析性能',null,true);
  analyze.title='按视口设置重新计算。缓存按当前预览检查点的序列化大小估算，计入最后生成该结果的一项。';
  close.before(analyze);
  const size=n=>n>=1048576?(n/1048576).toFixed(2)+' MiB':n?(n/1024).toFixed(1)+' KiB':'0 B';
  function lock(value){
    pending=list.inert=close.disabled=value;
    analyze.disabled=value||!list.childElementCount;
  }
  dialog.oncancel=e=>{if(pending)e.preventDefault();};
  dialog.onclose=()=>{drag=null;focus();};
  signal.addEventListener('abort',()=>dialog.remove(),{once:true});
  function button(text,click,disabled=false){
    const el=document.createElement('button');el.type='button';el.textContent=text;
    el.onclick=click;el.disabled=disabled;return el;
  }
  async function open(node,items){
    if(pending||dialog.open)return;
    dialog.querySelector('header span').textContent=items.find(o=>o.id===node)?.label??'';
    dialog.showModal();
    const project=origin().id;
    async function refresh(stack){
      if(pending)return;
      const context=origin();
      if(context.id!==project)return dialog.close();
      lock(true);status.textContent=stack?'正在更新…':'正在读取…';
      try{
        if(stack)await request(context,{stack});
        const current=origin();
        if(signal.aborted||current.id!==project)return dialog.close();
        const steps=await request(current,{history:true});
        if(signal.aborted||current.id!==origin().id||current.revision!==origin().revision)return dialog.close();
        list.replaceChildren();status.textContent='';
        const reports=new Map();
        analyze.onclick=async()=>{
          if(pending)return;
          if(current.revision!==origin().revision||project!==origin().id)return refresh();
          lock(true);status.textContent='正在重算视口修改器…';
          try{
            const report=await request(current,{history:true,profileNode:node});
            if(project!==origin().id||current.revision!==origin().revision)return dialog.close();
            for(const {index,ms,cacheBytes} of report.rows){
              const field=reports.get(index);
              if(!field)continue;
              field.hidden=false;
              field.textContent=(ms===null?'视口已停用':ms.toFixed(2)+' ms')+'　缓存约 '+size(cacheBytes);
              field.title=analyze.title;
            }
            status.textContent='整栈重算 '+report.replayMs.toFixed(1)+' ms　此物体缓存约 '+size(report.cacheBytes);
          }catch(e){status.textContent=e.message;}
          finally{lock(false);}
        };
        for(const [index,s] of steps.entries()){
          if(s.node!==node||!stackModifier(s))continue;
          const row=document.createElement('section'),head=document.createElement('div'),tools=document.createElement('div');
          const run=(action,to)=>{
            if(action==='apply'&&!confirm('将此项及其之前的修改器应用到当前网格？可通过工程历史撤销。'))return;
            if(current.revision!==origin().revision)return refresh();
            return refresh({node,index,action,to});
          };
          const details=[s.axis,s.count!=null?'×'+s.count:'',s.mm!=null?s.mm+' mm':''].filter(Boolean).join('  ');
          const title=button(meshLabels[s.type]+(details?'  '+details:'')+(s.disabled?'（已停用）':'')+(s.link?'  共享 '+s.link:''),()=>{
            dialog.close();edit(current,items,index);
          });
          title.title='编辑参数和显示方式';
          const handle=document.createElement('span');
          handle.textContent=linkable(s)?'⠿':'–';handle.title=linkable(s)?'拖动排序':'含独立材质、引用或控制笼';
          row.draggable=linkable(s);
          row.ondragstart=e=>{drag=index;e.dataTransfer.setData('text/plain',String(index));e.dataTransfer.effectAllowed='move';};
          row.ondragover=e=>{if(drag!=null&&drag!==index){e.preventDefault();row.classList.add('drop');}};
          row.ondragleave=()=>row.classList.remove('drop');
          row.ondragend=()=>{drag=null;list.querySelectorAll('.drop').forEach(r=>r.classList.remove('drop'));};
          row.ondrop=e=>{
            e.preventDefault();row.classList.remove('drop');
            if(drag==null||drag===index)return;
            const from=drag;drag=null;
            if(current.revision!==origin().revision)return refresh();
            const range=steps.slice(Math.min(index,from),Math.max(index,from)+1);
            if(range.every(t=>JSON.stringify(t)===JSON.stringify(s)))return;
            refresh({node,index:from,action:'move',to:index});
          };
          head.append(handle,title,button('复制',()=>run('duplicate'),!linkable(s)),button('应用至此',()=>run('apply'),!!s.disabled));
          row.append(head);
          if(linkable(s)){
            const select=document.createElement('select');
            select.setAttribute('aria-label','共享目标物体');
            select.append(new Option('选择目标物体',''));
            for(const o of items)if(o.id!==node&&o.id>=0)select.append(new Option(o.label,String(o.id)));
            const share=button('共享到',()=>run('link',Number(select.value)),true);
            select.onchange=()=>share.disabled=select.value==='';
            tools.append(select,share);
            if(s.link)tools.append(button('取消共享',()=>run('unlink')));
            row.append(tools);
          }
          const report=document.createElement('small');
          report.hidden=true;reports.set(index,report);row.append(report);
          list.append(row);
        }
        if(!list.childElementCount)list.textContent='当前物体没有修改器';
      }catch(e){status.textContent=e.message;}
      finally{lock(false);}
    }
    list.replaceChildren();await refresh();
  }
  return {open};
}
