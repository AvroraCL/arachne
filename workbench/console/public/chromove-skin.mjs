// SPDX-License-Identifier: GPL-3.0-only
// Based on HAREKAZE-467/Chromove's War Thunder export workflow.
import {buildSkinPlan} from './chromove-wt-plan.mjs';
import {field,element,panel} from './surface-addon.mjs';
import {downloadTexture} from './texture-output.mjs';
import {textureLayout} from './texture-layout.mjs';

function encode(request,signal,status){
  return new Promise((resolve,reject)=>{
    const worker=new Worker('/chromove-skin-worker.mjs',{type:'module'});
    const abort=()=>{worker.terminate();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    function stop(){worker.terminate();signal.removeEventListener('abort',abort);}
    worker.onerror=e=>{stop();reject(Error(e.message||'DDS 编码器无法启动'));};
    worker.onmessage=({data})=>{
      if(data.status){status.textContent=data.status;return;}
      stop();if(data.error)reject(Error(data.error));else resolve(data.file);
    };
    worker.postMessage(request);
  });
}
export function open(ctx){
  const ui=panel(ctx),{doc,slot,body,signal,status}=ui;
  const rows=[];
  const preferred=textureLayout(doc,slot).size;
  const size=field(body,'输出尺寸',preferred<=512?'512':preferred<=2048?'2048':'4096',['512','2048','4096']);
  const bundle=field(body,'包名','');
  bundle.placeholder='默认使用第一个贴图名称';
  const flip=field(body,'翻转法线 Y',false,'checkbox');
  const template=element(body,'textarea');
  template.placeholder='可粘贴游戏 BLK 模板，留空自动生成';template.setAttribute('aria-label','BLK 模板');
  const omit=field(body,'排除模板中未匹配的映射',false,'checkbox');
  for(const name of new Set([slot,doc.source.material,...Object.keys(doc.paint.textureSets??{})])){
    const group=element(body,'details');group.open=name===slot;
    const summary=element(group,'summary',name);
    const included=field(group,'导出 '+name,name===slot,'checkbox');
    const stem=field(group,'游戏贴图名称',name.replace(/[^a-zA-Z0-9_-]/g,'_'));
    const material=field(group,'包含材质 _n',true,'checkbox');
    const damage=field(group,'损伤贴图',false,'checkbox');
    const fixed=field(group,'固定颜色 set_tex',false,'checkbox');
    const colorFrom=field(group,'颜色源名',''),normalFrom=field(group,'材质源名','');
    rows.push(()=>{
      summary.textContent=name+(included.checked?' ✓':'');
      if(!included.checked)return [];
      if(textureLayout(doc,name).tiles.length)throw Error(name+' 含独立 UDIM 瓦片，请先合成单张贴图');
      return [{slot:name,name:stem.value,material:material.checked,damage:damage.checked,
        fixed:fixed.checked,colorFrom:colorFrom.value,normalFrom:normalFrom.value}];
    });
  }
  const plan=()=>buildSkinPlan(rows.flatMap(read=>read()),{bundle:bundle.value,template:template.value,omit:omit.checked});
  function describe(){
    try{
      const p=plan();
      status.textContent=[...p.warnings,...p.maps.map(m=>m.from+' → '+m.to),p.name+'.blk'].join('\n');
    }catch(e){status.textContent=e.message;}
  }
  body.oninput=describe;describe();
  ui.action('导出并校验',async()=>{
    const p=plan();
    const file=await encode({id:doc.id,revision:doc.revision,plan:p,size:Number(size.value),flip:flip.checked},signal,status);
    await ui.verify();
    downloadTexture(file,p.name+'.zip');
    status.textContent=p.files.length+' 张 DDS 已校验，每张 '+(Math.log2(size.value)+1)+' 级，BLK 引用和压缩包完整';
  },true);
}
