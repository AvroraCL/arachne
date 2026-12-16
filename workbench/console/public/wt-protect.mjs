import {panel,element,field} from './surface-addon.mjs';
import {activeExtension} from './extension-center.mjs';
import {textureLayout} from './texture-layout.mjs';
import {downloadTexture} from './texture-output.mjs';
import {protectionMembers,savedProtections,saveProtection} from './wt-protection-settings.mjs';

export function open(ctx){
  const ui=panel(ctx),{doc,slot,body,status,signal}=ui;
  ui.style('/wt-protect.css');
  const source=ctx.sources.get(slot);
  const saved=()=>savedProtections(doc.id).find(r=>r.slot===slot);
  const collections=doc.paint.sceneCollections?.collections??[];
  const {size:preferred,tiles}=textureLayout(doc,slot);
  const size=Math.min(4096,preferred);
  const base=element(body,'section','','protect-source');
  element(base,'strong',slot);
  element(base,'span',size+' × '+size);
  const list=field(body,'保护合集','',[]);
  list.add(new Option('选择合集（含子合集）',''));
  for(const c of collections)list.add(new Option(c.name,c.id));
  const canvas=element(body,'canvas');
  canvas.width=canvas.height=512;
  canvas.setAttribute('aria-label','原图保护范围');
  const g=canvas.getContext('2d');
  const legend=element(body,'div','','protect-legend');
  element(legend,'span','保留原图');element(legend,'span','共享像素优先保留原图');
  const other=element(body,'p');
  element(body,'p','仅影响当前纹理集的战雷涂装 ZIP。设置保存在本机当前工程，不随 .arcd 迁移。');
  let worker,result;
  const stop=()=>{worker?.terminate();worker=null;};
  signal.addEventListener('abort',stop,{once:true});
  const remove=ui.action('移除保护',async()=>{
    await ui.verify();saveProtection(doc.id,slot,null);remove.disabled=true;
    status.textContent='已移除当前纹理集的保护';
  });
  const download=ui.action('保存蒙版 PNG',async()=>{
    await ui.verify();downloadTexture(result.png,'UV-protection-'+size+'.png');
  });
  const apply=ui.action('应用保护',async()=>{
    await ui.verify();
    saveProtection(doc.id,slot,{collection:list.value,model:result.model,objects:result.objects});
    remove.disabled=false;
    status.textContent='已保护「'+result.name+'」 · '+result.count+' 个物体 · '+result.pixels.toLocaleString()+' 像素';
  },true);
  function update(initial=false){
    result=null;
    other.hidden=true;
    download.disabled=apply.disabled=true;
    g.clearRect(0,0,512,512);
    try{
      const rule=saved();
      if(initial)list.value=rule?.collection??'';
      remove.disabled=!rule;
      if(!activeExtension('wt-skin'))throw Error('请先在插件中心启用战雷涂装导出');
      if(tiles.length)throw Error('当前纹理集含 UDIM 瓦片，无法使用原始 UV 保护');
      if(!source?.colorLoaded)throw Error('请切换到载具导入时已加载原图的纹理集');
      if(!collections.length)throw Error('请在建模工作区选中物体，按 M 移入合集');
      if(!list.value)throw Error(rule?'原合集已删除，请重新选择或移除保护':'选择需要保留原图的合集');
      const {objects,name}=protectionMembers(doc,list.value);
      status.textContent='正在计算 '+objects.length+' 个物体的 UV 范围…';
      list.disabled=true;
      worker??=new Worker('/wt-protect-worker.mjs',{type:'module'});
      worker.onerror=()=>{stop();list.disabled=false;status.textContent='保护计算失败，请重新打开';};
      worker.onmessage=({data})=>{
        list.disabled=false;
        if(data.error){status.textContent=data.error;return;}
        const image=g.createImageData(512,512);
        data.preview.forEach((bits,i)=>{
          if(bits)image.data.set(bits===3?[255,152,62,255]:[218,229,242,255],i*4);
        });
        g.putImageData(image,0,0);
        result={...data,objects,name};
        other.hidden=!data.others.length;
        other.textContent='合集还使用 '+data.others.join('、')+'，需单独核对。';
        const current=rule?.collection===list.value&&rule.model===data.model&&
          JSON.stringify(rule.objects)===JSON.stringify(objects);
        status.textContent=(current?'已应用 · ':'预览 · ')+data.count+' / '+objects.length+' 个物体 · '+data.pixels.toLocaleString()+
          ' 像素 · 共享 '+data.overlap.toLocaleString()+'\n'+source.colorFrom+
          (source.normalLoaded?' + '+source.normalFrom:' · 仅颜色与 Alpha');
        download.disabled=apply.disabled=false;
      };
      worker.postMessage({id:doc.id,slot,size,objects,normal:source.normalLoaded});
    }catch(e){list.disabled=false;status.textContent=e.message;}
  }
  list.onchange=()=>update();
  update(true);
}
