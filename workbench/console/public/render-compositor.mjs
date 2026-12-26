import {nodeChain} from './node-chain.mjs';

export function schema(labels){
  const mask=(caption,items)=>[caption,{id:['名称',Number(Object.keys(items)[0]),null,null,null,Object.entries(items)]}];
  const radius=['半径 (px)',4,1,256,1];
  return {
    grade:['调色',{exposure:['曝光 (EV)',0,-24,24],saturation:['饱和度',1,0,10]}],
    glow:['辉光',{threshold:['阈值',.8,0],radius,strength:['强度',.45,0,10]}],
    focus:['景深',{distance:['焦距',2,0],range:['清晰范围',.5,.00001],radius}],
    object:mask('提取物体',labels.objects), material:mask('提取材质',labels.materials),
    depthMerge:['深度合成',{}]
  };
}

export async function openCompositor(project,result,jobs){
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog render-compositor';
  dialog.innerHTML=`<form>
    <header><h2>合成节点</h2><button type="button" aria-label="关闭">×</button></header>
    <div class="compositor-body"><img alt="合成预览">
    <fieldset disabled class="paint-form-content">
      <label hidden>深度合成来源<select><option value="">选择同一机位的另一张多层结果</option></select></label>
    </fieldset></div>
    <footer class="paint-form-footer"><output role="alert"></output>
    <button type="button" disabled title="写入原始物体和材质遮罩，每像素一个命中">导出 Cryptomatte EXR</button>
    <a hidden download="Arachne-composite.png">下载 PNG</a>
    <button disabled class="primary">预览合成</button></footer></form>`;
  const form=dialog.firstElementChild,find=s=>form.querySelector(s);
  const controls=find('fieldset'),other=find('select'),preview=find('img'),png=find('a');
  const status=find('output'),crypto=find('footer button'),submit=find('.primary');
  const controller=new AbortController();
  let url,read;
  preview.src=result.renderUrl;
  find('header button').onclick=()=>dialog.close();
  dialog.onclose=()=>{controller.abort();if(url)URL.revokeObjectURL(url);dialog.remove();};
  for(const j of jobs){
    if(j.id!==result.id&&j.status==='completed'&&j.paintSettings?.multilayer&&j.outputUrl&&!j.extensionRenderer)
      other.add(new Option([j.renderBookmark?.name,'r'+j.revision,j.id.slice(0,8)].filter(Boolean).join(' '),j.id));
  }
  document.body.append(dialog);dialog.showModal();
  const invalidate=()=>{png.hidden=true;status.textContent='参数已更改，请预览';};
  form.oninput=invalidate;
  form.onsubmit=e=>{e.preventDefault();run('compose');};
  crypto.onclick=()=>run('crypto');
  async function run(action){
    const nodes=read?.();
    const merge=action==='compose'&&nodes.some(n=>n.type==='depthMerge');
    if(merge&&!other.value){status.textContent='请选择另一张多层结果';return;}
    controls.disabled=submit.disabled=crypto.disabled=true;
    status.textContent=action==='labels'?'读取通道中…':'处理中…';
    try{
      const response=await fetch('/api/projects/'+project+'/paint/render-compose',{
        method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
        body:JSON.stringify({jobId:result.id,action,nodes,secondId:merge?other.value:null})
      });
      if(!response.ok)throw Error((await response.json()).error||'合成失败');
      if(action==='labels'){
        read=nodeChain(controls,schema(await response.json()),[{type:'grade'}],rows=>{
          other.parentElement.hidden=!rows.some(n=>n.type==='depthMerge');invalidate();
        });
        status.textContent='原始渲染';
      }else{
        const blob=await response.blob();
        if(!dialog.open)return;
        const next=URL.createObjectURL(blob);
        if(action==='crypto'){
          const link=document.createElement('a');
          link.href=next;link.download='Arachne-Cryptomatte.exr';link.click();
          setTimeout(()=>URL.revokeObjectURL(next),60000);
          status.textContent='已导出原始遮罩';
        }else{
          if(url)URL.revokeObjectURL(url);
          png.href=preview.src=url=next;png.hidden=false;status.textContent='合成预览';
        }
      }
    }catch(e){status.textContent=e.message;}
    finally{controls.disabled=submit.disabled=crypto.disabled=!read;}
  }
  await run('labels');
}
