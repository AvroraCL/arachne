import {worldDefaults,importPanorama} from './world-texture.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';

// World controls edit the same lighting transaction as the render properties.
// The wiring follows that pipeline, with no duplicate HDR image in the node graph.
const stages=[
  ['worldSource','环境纹理'],['worldMapping','方向映射'],['worldMix','混合天空'],
  ['environment','背景与照明'],['worldOutput','世界输出']
];
const socket={surface:'surface'};
export const worldTypes=Object.fromEntries(stages.map(([id,name],i)=>[id,{
  name,inputs:i?socket:{},outputs:i<stages.length-1?socket:{}
}]));
export const worldGraph={
  nodes:stages.map(([type],i)=>({id:type,type,x:40+275*i,y:55})),
  links:stages.slice(1).map(([id],i)=>({
    from:{node:stages[i][0],port:'surface'},to:{node:id,port:'surface'}
  }))
};
export function mountWorldNode(type,fields,{doc,save,busy,el,showError}){
  const current=doc.paint.renderLighting?.world;
  const w={...worldDefaults,...current},hdr=w.sky==='hdr';
  const edit=async patch=>{
    if(!fields.isConnected||busy())return;
    try{await save(patch?{...w,...patch}:null,doc);}
    catch(e){showError(e);}
  };
  function row(label,input){
    const line=el('label','shader-parameter-row');
    input.setAttribute('aria-label',label);
    line.append(el('span','shader-param-name',label),input);fields.append(line);
    return input;
  }
  function number(label,key,min,max,step=.01,disabled=false){
    const input=row(label,el('input'));
    Object.assign(input,{type:'number',min,max,step:'any',value:w[key]??0,disabled:!current||disabled});
    input.dataset.scrubSpeed=step;
    input.onchange=()=>{
      if(input.value&&input.checkValidity())void edit({[key]:input.valueAsNumber});
      else input.value=w[key]??0;
    };
  }
  if(type==='worldSource'){
    const mode=row('光源',el('select'));
    mode.append(new Option('默认',''),new Option('物理天空','daylight'),new Option('HDR 全景','hdr'));
    mode.value=current?.sky||'';
    const open=el('button','shader-image-open','导入 HDR / EXR'),file=el('input');
    open.type='button';file.type='file';file.accept='.hdr,.exr';file.hidden=true;
    open.onclick=()=>{file.value='';file.click();};
    file.onchange=async()=>{
      if(!file.files.length)return;
      try{await edit(await importPanorama(file.files[0]));}catch(e){showError(e);}
    };
    mode.onchange=()=>{
      if(mode.value==='hdr'&&!w.hdr){mode.value=current?.sky||'';open.click();return;}
      void edit(mode.value?{sky:mode.value}:null);
    };
    enhanceSelectMenu(mode);fields.append(open,file);
  }else if(type==='worldMapping'){
    number('方向角 °','azimuth',0,360,1);
    number('仰角 °','elevation',-12,90,1);
    number('全景旋转 °','rotation',0,360,1,!hdr);
  }else if(type==='worldMix'){
    number('天空占比','skyMix',0,1,.01,!hdr);
    number('薄雾','haze',0,1);
    number('太阳强度','strength',0,20);
  }else if(type==='environment'){
    const bg=row('显示背景',el('input'));
    Object.assign(bg,{type:'checkbox',checked:w.background,disabled:!current});
    bg.onchange=()=>void edit({background:bg.checked});
    number('曝光 EV','backgroundEv',-10,10,.1);
  }
}
