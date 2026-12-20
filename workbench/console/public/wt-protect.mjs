import {panel,element} from './surface-addon.mjs';
import {activeExtension} from './extension-center.mjs';
import {textureLayout} from './texture-layout.mjs';
import {downloadTexture} from './texture-output.mjs';
import {vehicleTarget} from './vehicle-texture-source.mjs';
import {collectionIds,protectionMembers,savedProtections,saveProtection} from './wt-protection-settings.mjs';

export function open(ctx){
  const ui=panel(ctx),{doc,slot,body,status,signal}=ui;
  ui.style('/wt-protect.css');
  const source=ctx.sources.get(slot);
  const saved=()=>savedProtections(doc.id).find(r=>r.slot===slot);
  const collections=doc.paint.sceneCollections?.collections??[];
  const {tiles}=textureLayout(doc,slot);
  let size,sizeError;
  try{if(source?.colorSize)size=vehicleTarget(source.colorSize);}
  catch(e){sizeError=e.message;}
  const base=element(body,'section','','protect-source');
  element(base,'strong',slot);
  element(base,'span',size?.join(' × ')??'未载入原图');
  element(body,'p','保护合集（可多选，包含子合集）');
  const list=element(body,'div','','protect-collections');
  list.setAttribute('role','group');
  list.setAttribute('aria-label','保护合集');
  const boxes=collections.map(c=>{
    const label=element(list,'label');
    const input=element(label,'input');
    input.type='checkbox';input.value=c.id;
    element(label,'span',c.name);
    return input;
  });
  const canvas=element(body,'canvas');
  const scale=size?Math.min(1,512/Math.max(...size)):1;
  canvas.width=Math.max(1,Math.round((size?.[0]??512)*scale));
  canvas.height=Math.max(1,Math.round((size?.[1]??512)*scale));
  canvas.setAttribute('aria-label','原图保护范围');
  const g=canvas.getContext('2d');
  const legend=element(body,'div','','protect-legend');
  element(legend,'span','保留原图');element(legend,'span','共享像素优先保留原图');
  const other=element(body,'p');
  element(body,'p','仅影响当前纹理集的战雷涂装 ZIP。设置保存在本机当前工程，不随 .arcd 迁移。');
  let worker,result,generation=0;
  const stop=()=>{worker?.terminate();worker=null;};
  signal.addEventListener('abort',stop,{once:true});
  const remove=ui.action('移除保护',async()=>{
    await ui.verify();saveProtection(doc.id,slot,null);remove.disabled=true;
    status.textContent='已移除当前纹理集的保护';
  });
  const download=ui.action('保存蒙版 PNG',async()=>{
    await ui.verify();downloadTexture(result.png,'UV-protection-'+size.join('x')+'.png');
  });
  const apply=ui.action('应用保护',async()=>{
    await ui.verify();
    saveProtection(doc.id,slot,{collection:result.collection,model:result.model,objects:result.objects});
    remove.disabled=false;
    status.textContent='已保护「'+result.name+'」 · '+result.count+' 个物体 · '+result.pixels.toLocaleString()+' 像素';
  },true);
  function update(initial=false){
    const request=++generation;
    result=null;
    other.hidden=true;
    download.disabled=apply.disabled=true;
    g.clearRect(0,0,canvas.width,canvas.height);
    try{
      const rule=saved();
      const prior=rule?collectionIds(rule.collection):[];
      if(initial)for(const box of boxes)box.checked=prior.includes(box.value);
      const collection=boxes.filter(b=>b.checked).map(b=>b.value);
      remove.disabled=!rule;
      if(!activeExtension('wt-skin'))throw Error('请先在插件中心启用战雷涂装导出');
      if(tiles.length)throw Error('当前纹理集含 UDIM 瓦片，无法使用原始 UV 保护');
      if(!source?.colorLoaded||!size)throw Error(sizeError||'请切换到载具导入时已加载原图的纹理集');
      if(!collections.length)throw Error('请在建模工作区选中物体，按 M 移入合集');
      if(initial&&rule&&collection.length!==prior.length)throw Error('原合集已删除，请重新选择或移除保护');
      if(!collection.length)throw Error('选择需要保留原图的合集');
      const {objects,name}=protectionMembers(doc,collection);
      status.textContent='正在计算 '+objects.length+' 个物体的 UV 范围…';
      worker??=new Worker('/wt-protect-worker.mjs',{type:'module'});
      worker.onerror=()=>{stop();status.textContent='保护计算失败，请重新打开';};
      worker.onmessage=({data})=>{
        if(data.request!==generation)return;
        if(data.error){status.textContent=data.error;return;}
        const image=g.createImageData(canvas.width,canvas.height);
        data.preview.forEach((bits,i)=>{
          if(bits)image.data.set(bits===3?[255,152,62,255]:[218,229,242,255],i*4);
        });
        g.putImageData(image,0,0);
        result={...data,objects,name,collection};
        other.hidden=!data.others.length;
        other.textContent='合集还使用 '+data.others.join('、')+'，需单独核对。';
        const current=prior.length===collection.length&&collection.every(id=>prior.includes(id))&&rule.model===data.model&&
          JSON.stringify(rule.objects)===JSON.stringify(objects);
        status.textContent=(current?'已应用 · ':'预览 · ')+data.count+' / '+objects.length+' 个物体 · '+data.pixels.toLocaleString()+
          ' 像素 · 共享 '+data.overlap.toLocaleString()+'\n'+source.colorFrom+
          (source.normalLoaded?' + '+source.normalFrom:' · 仅颜色与 Alpha');
        download.disabled=apply.disabled=false;
      };
      worker.postMessage({request,id:doc.id,slot,size,previewWidth:canvas.width,previewHeight:canvas.height,objects,normal:source.normalLoaded});
    }catch(e){status.textContent=e.message;}
  }
  list.onchange=()=>update();
  update(true);
}
