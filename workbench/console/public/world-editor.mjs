import {worldDefaults,importPanorama} from './world-texture.mjs';
import {syncSelectMenu} from './paint-select.mjs';

export function worldEditor({el,row,number,check,parent,edit,project,error}){
  const mode=el('select');
  mode.setAttribute('aria-label','世界环境');
  mode.append(new Option('默认',''),new Option('物理天空','daylight'),new Option('HDR 全景','hdr'));
  row(parent,'世界环境',mode);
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
      const patch=await importPanorama(file);
      if(project.document?.id!==doc.id||project.document.revision!==doc.revision)throw Error('工程已变化，请重新导入环境图');
      await update(patch);
    }catch(e){error(e);}finally{open.disabled=false;}
  };
  const controls={
    background:check(body,'background','显示天空',update),
    azimuth:number(body,'azimuth','太阳方位 °',0,360,.5,.1,update),
    elevation:number(body,'elevation','太阳高度 °',-12,90,.2,.1,update),
    strength:number(body,'strength','太阳强度',0,20,.02,.01,update),
    haze:number(body,'haze','大气浑浊度',0,1,.005,.01,update),
    fog:number(body,'fog','高度雾',0,2,.005,.001,update)
  };
  const oceanDefault={level:0,height:1,wind:10,direction:45,foam:.58};
  const enable=check(body,'ocean','实时海洋',({ocean})=>update({ocean:ocean?oceanDefault:null}));
  const sea=el('div');body.append(sea);
  const waves=patch=>update({ocean:{...world.ocean,...patch}});
  const fields={
    level:number(sea,'level','海平面',-1e6,1e6,.01,.01,waves),
    height:number(sea,'height','浪高',0,20,.01,.01,waves),
    wind:number(sea,'wind','风速',0,50,.1,.1,waves),
    direction:number(sea,'direction','风向 °',0,360,.5,.1,waves),
    foam:number(sea,'foam','浪花',0,1,.01,.01,waves)
  };
  return (value,busy)=>{
    world=value||worldDefaults;
    body.hidden=!value;
    mode.disabled=open.disabled=busy;mode.value=value?.sky||'';syncSelectMenu(mode);
    enable.disabled=busy;enable.checked=!!world.ocean;sea.hidden=!world.ocean;
    if(world.ocean)for(const [k,input] of Object.entries(fields)){
      input.disabled=busy;
      if(!input.closest('.workspace-range-field')?.matches('[data-dragging],[data-editing]'))input.value=world.ocean[k];
    }
    controls.haze.closest('label').hidden=world.sky==='hdr';
    for(const [k,input] of Object.entries(controls)){
      input.disabled=busy;
      if(input.type==='checkbox')input.checked=world[k];
      else if(!input.closest('.workspace-range-field')?.matches('[data-dragging],[data-editing]'))input.value=world[k];
    }
  };
}
