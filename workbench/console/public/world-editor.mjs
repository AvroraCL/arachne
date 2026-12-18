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
  return (value,busy)=>{
    world=value||worldDefaults;
    body.hidden=!value;
    mode.disabled=open.disabled=busy;mode.value=value?.sky||'';syncSelectMenu(mode);
    controls.haze.closest('label').hidden=world.sky==='hdr';
    for(const [k,input] of Object.entries(controls)){
      input.disabled=busy;
      if(input.type==='checkbox')input.checked=world[k];
      else if(!input.closest('.workspace-range-field')?.matches('[data-dragging],[data-editing]'))input.value=world[k];
    }
  };
}
