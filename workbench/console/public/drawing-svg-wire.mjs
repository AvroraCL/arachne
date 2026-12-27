// Recognize only our own unstyled UV line sheets. A file with edited paint,
// CSS, transforms, curves, nested elements or extra attributes goes through
// the ordinary SVG importer without merging. The result still goes through
// its normal SVG, geometry and document validators.
import {drawingLayerLimit} from './uv-selection-geometry.mjs';

const header=/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="(\d+)" height="(\d+)" viewBox="0 0 \1 \2" fill="none" stroke="#191919" stroke-width="1\.5" stroke-linejoin="round">$/;
const line=/^<path id="UV-(\d+)-\d+" d="(M[0-9. ]+(?:L[0-9. ]+)+Z?)"\/>$/;
const maxAnchors=16384,maxParts=1024;

export function uvWireSheet(text){
  if(typeof text!=='string'||text.length>24*1024*1024||!text.startsWith('<svg ')||
     !header.test(text.slice(0,text.indexOf('\n')))||text.includes('data-arachne-strokes'))return null;
  const rows=text.trimEnd().split('\n');
  if(rows.pop()!=='</svg>'||rows.length<3)return null;
  const first=rows.shift(),islands=new Map(),all=[];
  let total=0;
  for(const row of rows){
    const match=line.exec(row);
    if(!match)return null;
    const [,island,d]=match;
    const anchors=1+(d.match(/L/g)?.length??0);
    if(anchors>256)return null;
    total+=anchors;
    if(!islands.has(island))islands.set(island,[]);
    const parts=islands.get(island);
    let group=parts.at(-1);
    if(!group||group.d.length>=maxParts||group.count+anchors>maxAnchors){
      group={d:[],count:0};
      parts.push(group);
    }
    group.d.push(d);group.count+=anchors;
    all.push(d);
  }
  const layers=Array.from(islands.values()).reduce((sum,parts)=>sum+parts.length,0);
  const single=total<=maxAnchors&&all.length<=maxParts;
  function materialize(merge){
    if(merge&&!single)throw Error('UV 线稿较复杂，请按岛导入或只导出所选区域');
    const result=[first];
    const append=(id,paths)=>result.push('<path id="'+id+'" data-arachne-strokes="1" d="'+paths.join(' ')+'"/>');
    if(merge)append('UV',all);
    else for(const [island,parts] of islands){
      for(const [i,group] of parts.entries())append('UV-'+island+(i?'-'+(i+1):''),group.d);
    }
    return result.join('\n')+'\n</svg>';
  }
  return {islands:islands.size,layers,paths:rows.length,single,materialize};
}

export async function chooseUVLayers(text,image,signal){
  if(signal.aborted)return;
  const wire=uvWireSheet(text);
  if(!wire)return text;
  const available=drawingLayerLimit()-(image?.layers.length??0);
  if(available<1||wire.layers>available&&!wire.single)
    throw Error('当前画板剩余图层不足，请只导出所选 UV 或作为新图像打开');
  const dialog=document.createElement('dialog');
  dialog.className='image-size-dialog image-profile-dialog';
  dialog.setAttribute('aria-label','导入 UV 线稿');
  dialog.innerHTML='<form method="dialog"><h3>导入 UV 线稿</h3><p class="profile-source"></p>'+
    '<div class="profile-proof-options"><label><input type="checkbox">合并为单个矢量图层</label></div>'+
    '<output></output><footer><button value="">取消</button><button value="ok" class="primary">导入</button></footer></form>';
  dialog.querySelector('p').textContent=wire.islands+' 个 UV 岛，'+wire.paths+' 条路径';
  const check=dialog.querySelector('input'),hint=dialog.querySelector('output');
  check.checked=wire.layers>available||wire.layers===1;
  check.disabled=check.checked||!wire.single;
  check.onchange=()=>{
    hint.textContent=!wire.single?'线稿较密，将按岛拆为 '+wire.layers+' 层。':
      wire.layers>available?'按岛导入超过画板剩余图层，合并后仍可编辑节点。':
      check.checked?'统一调整描边，各条线的节点仍可单独编辑。':'按 UV 岛生成 '+wire.layers+' 个图层，可分别移动和调色。';
  };
  check.onchange();
  const accepted=await new Promise(resolve=>{
    const close=()=>dialog.close('');
    dialog.onclose=()=>{signal.removeEventListener('abort',close);dialog.remove();resolve(dialog.returnValue==='ok');};
    document.body.append(dialog);dialog.showModal();
    signal.addEventListener('abort',close,{once:true});
    dialog.querySelector('.primary').focus();
  });
  if(accepted)return wire.materialize(check.checked);
}
