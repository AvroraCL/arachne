import {worldDefaults,oceanDefault,oceanOptics,importPanorama,panoramaWidth} from './world-texture.mjs';
import {syncSelectMenu} from './paint-select.mjs';

export function worldEditor({el,row,number,check,hullObjects,parent,edit,project,error}){
  const mode=el('select');
  mode.setAttribute('aria-label','世界环境');
  mode.append(new Option('默认',''),new Option('物理天空','daylight'),new Option('HDR 全景','hdr'));
  row(parent,'世界环境',mode);
  const resolution=el('select');
  resolution.setAttribute('aria-label','全景导入上限');
  resolution.append(new Option('1K','1024'),new Option('2K','2048'),new Option('4K','4096'));
  resolution.value='2048';
  resolution.title='仅影响下次导入。4K 全景解码前的 RGBE 数据为 32 MiB，运行时还需额外内存。旧版无法打开 4K 全景工程，请保留原件。';
  row(parent,'全景导入上限',resolution);
  const picker=el('input');picker.type='file';picker.accept='.hdr,.exr';picker.hidden=true;
  const open=el('button','','导入 HDR / EXR');open.type='button';parent.append(picker,open);
  const body=el('div');parent.append(body);
  let world=worldDefaults;
  const update=patch=>edit({world:{...world,...patch}});
  mode.onchange=()=>{
    if(mode.value==='hdr'&&!world.hdr){mode.value=project.document?.paint.renderLighting?.world?.sky||'';syncSelectMenu(mode);open.click();return;}
    void edit({world:mode.value?{...world,sky:mode.value}:null});
  };
  open.onclick=()=>{picker.value='';picker.click();};
  picker.onchange=async()=>{
    const file=picker.files[0],doc=project.document;
    if(!file||!doc)return;
    open.disabled=true;
    try{
      const patch=await importPanorama(file,Number(resolution.value));
      if(project.document?.id!==doc.id||project.document.revision!==doc.revision)throw Error('工程已变化，请重新导入环境图');
      await update(patch);
    }catch(e){error(e);}finally{open.disabled=false;}
  };
  const controls={
    mixed:check(body,'mixed','仅角色卡通着色',update),
    background:check(body,'background','显示天空',update),
    backgroundEv:number(body,'backgroundEv','背景曝光 EV',-10,10,.05,.1,update),
    rotation:number(body,'rotation','全景旋转 °',0,360,.5,.1,update),
    azimuth:number(body,'azimuth','太阳方位 °',0,360,.5,.1,update),
    elevation:number(body,'elevation','太阳高度 °',-12,90,.2,.1,update),
    strength:number(body,'strength','太阳强度',0,20,.02,.01,update),
    haze:number(body,'haze','大气浑浊度',0,1,.005,.01,update),
    fog:number(body,'fog','高度雾',0,2,.005,.001,update)
  };
  const enable=check(body,'ocean','海洋',({ocean})=>update({ocean:ocean?oceanDefault:null}));
  const sea=el('div');body.append(sea);
  const waves=patch=>update({ocean:{...world.ocean,...patch}});
  const color=el('input');color.type='color';color.setAttribute('aria-label','海水颜色');
  row(sea,'海水颜色',color);
  color.onchange=()=>waves({waterColor:color.value});
  const fields={
    waterColor:color,
    level:number(sea,'level','海平面',-1e6,1e6,.01,.01,waves),
    height:number(sea,'height','浪高',0,20,.01,.01,waves),
    swell:number(sea,'swell','波长倍率',.25,4,.01,.01,waves),
    wetness:number(sea,'wetness','水线湿润',0,1,.01,.01,waves),
    detail:number(sea,'detail','细波强度',0,2,.01,.01,waves),
    wind:number(sea,'wind','风速',0,50,.1,.1,waves),
    direction:number(sea,'direction','风向 °',0,360,.5,.1,waves),
    foam:number(sea,'foam','浪花',0,1,.01,.01,waves)
  };
  const wakeToggle=check(sea,'wake','船舶航迹',({wake})=>waves({wake:wake?{x:0,z:0,length:100,beam:15,heading:0}:null}));
  const trail=el('div');sea.append(trail);
  fields.wakeFoam=number(trail,'wakeFoam','航迹泡沫',0,1,.01,.01,waves);
  const hull=el('select');
  hull.setAttribute('aria-label','跟随船体');
  row(trail,'跟随船体',hull);
  hull.onchange=()=>waves({wake:{...world.ocean.wake,anchor:hull.value===''?null:Number(hull.value)}});
  let hullKey;
  const wakeFields={};
  for(const [key,label,min,max] of [['x','中心 X',-1e6,1e6],['z','中心 Z',-1e6,1e6],['heading','航向 °',0,360],['length','船长',.1,10000],['beam','船宽',.1,10000]]){
    wakeFields[key]=number(trail,key,label,min,max,.1,.1,patch=>waves({wake:{...world.ocean.wake,...patch}}));
  }
  return (value,busy)=>{
    world=value||worldDefaults;
    body.hidden=!value;
    mode.disabled=open.disabled=resolution.disabled=busy;mode.value=value?.sky||'';syncSelectMenu(mode);
    enable.disabled=busy;enable.checked=!!world.ocean;sea.hidden=!world.ocean;
    if(world.ocean)for(const [k,input] of Object.entries(fields)){
      input.disabled=busy;
      if(!input.closest('.workspace-range-field')?.matches('[data-dragging],[data-editing]'))input.value=world.ocean[k]??oceanOptics[k]??world.ocean.foam;
    }
    const wake=world.ocean?.wake;
    wakeToggle.disabled=busy;wakeToggle.checked=!!wake;trail.hidden=!wake;
    open.textContent=world.hdr?'导入 HDR / EXR ('+panoramaWidth(world.hdr)+' × '+panoramaWidth(world.hdr)/2+')':'导入 HDR / EXR';
    if(wake){
      const entries=hullObjects?.()||new Map();
      if(wake.anchor!=null&&!entries.has(wake.anchor))entries.set(wake.anchor,'物体不可见，航迹暂停');
      const key=JSON.stringify([...entries]);
      if(key!==hullKey){
        hullKey=key;
        hull.replaceChildren(new Option('固定在世界坐标',''),...Array.from(entries,([id,name])=>new Option(name,id)));
      }
      hull.value=String(wake.anchor??'');hull.disabled=busy;syncSelectMenu(hull);
      hull.title='绑定后，中心坐标、航向和尺寸以船体局部坐标为准';
    }
    if(wake)for(const [k,input] of Object.entries(wakeFields)){
      input.disabled=busy;
      if(!input.closest('.workspace-range-field')?.matches('[data-dragging],[data-editing]'))input.value=wake[k];
    }
    controls.rotation.closest('label').hidden=world.sky!=='hdr';
    controls.haze.closest('label').hidden=world.sky==='hdr';
    for(const [k,input] of Object.entries(controls)){
      input.disabled=busy;
      if(input.type==='checkbox')input.checked=world[k];
      else if(!input.closest('.workspace-range-field')?.matches('[data-dragging],[data-editing]'))input.value=world[k]??worldDefaults[k];
    }
  };
}
