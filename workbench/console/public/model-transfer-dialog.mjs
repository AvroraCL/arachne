import {transferExamples,transferReport,transferCoverage} from './model-transfer-report.mjs';
import {transferView} from './model-transfer-view.mjs';

export function reviewTransfer({file,summary,names,restoredOrder,orderChanges,orderChangeTotal,remappedObjects,unusedTransfers}){
  const samples=summary.flatMap(row=>transferExamples(row,names));
  const missed=summary.reduce((n,r)=>n+r.missed,0);
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog transfer-review';
  dialog.setAttribute('aria-labelledby','transfer-title');
  dialog.innerHTML=`<header><h2 id="transfer-title">迁移涂装</h2><span></span></header>
    <section><div class="transfer-preview">
      <div class="transfer-stage"></div><output aria-live="polite"></output>
      <div><span>新模型</span><button data-fit>查看图元</button><button data-focus>聚焦问题面</button></div>
    </div><div class="transfer-sidebar">
      <strong></strong><div class="transfer-list" role="group" aria-label="未匹配面"></div>
      <details><summary>迁移报告</summary><div></div></details>
    </div></section>
    <footer class="paint-form-footer"><span>未匹配的面可能需要补绘。原图层保留，更新后可撤销。</span>
      <button data-cancel autofocus>取消</button><button class="primary" data-confirm>迁移并更新</button></footer>`;
  const get=s=>dialog.querySelector(s);
  const viewport=get('.transfer-stage'),status=get('output'),list=get('.transfer-list');
  get('header span').textContent=file.name;
  get('strong').textContent=transferCoverage(summary)+'\n'+missed+' 个面未匹配'+(samples.length<missed?'，显示 '+samples.length+' 个示例':'');
  get('details div').textContent=transferReport(summary,names,restoredOrder,orderChanges,orderChangeTotal,remappedObjects,unusedTransfers);
  let view,selected;
  const focus=get('[data-focus]'),fit=get('[data-fit]');
  focus.onclick=()=>view?.fit(true);fit.onclick=()=>view?.fit(false);
  async function show(item,button){
    selected?.setAttribute('aria-pressed','false');
    selected=button;button.setAttribute('aria-pressed','true');
    focus.disabled=fit.disabled=true;viewport.style.visibility='hidden';status.textContent='正在读取图元…';
    try{
      view??=transferView(viewport,file);
      await view.select(item);
      if(selected!==button||!dialog.open)return;
      focus.disabled=fit.disabled=false;viewport.style.visibility='';status.textContent='';
    }catch(error){
      if(selected===button&&dialog.open&&error.name!=='AbortError'){
        status.textContent=error.message?.includes('图元')?error.message:'无法显示三维预览，请查看迁移报告';
      }
    }
  }
  for(const item of samples){
    const button=document.createElement('button');
    button.innerHTML='<b></b><small></small><span></span>';
    button.querySelector('b').textContent=item.label||'物体 #'+item.node;
    button.querySelector('small').textContent=item.material+'　图元 #'+item.primitive+'　面 #'+item.face;
    button.querySelector('span').textContent=item.hint;
    button.onclick=()=>show(item,button);
    list.append(button);
  }
  return new Promise(resolve=>{
    get('[data-cancel]').onclick=()=>dialog.close();
    get('[data-confirm]').onclick=()=>dialog.close('apply');
    dialog.onclose=()=>{
      view?.dispose();dialog.remove();resolve(dialog.returnValue==='apply');
    };
    document.body.append(dialog);dialog.showModal();
    show(samples[0],list.firstElementChild);
  });
}
