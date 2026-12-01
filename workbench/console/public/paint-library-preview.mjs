import {evaluateBrushGraph,materialThumbnail} from './paint-library.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {compositionKey} from './text-input.mjs';
import {brushLibraryAsset,writeBrushLibraryPreview} from './uv-selection-geometry.mjs';

export function drawBrushPreview(canvas,settings,tip=null,texture=null){
  canvas.width=200;canvas.height=100;
  const ctx=canvas.getContext('2d'),image=ctx.createImageData(canvas.width,canvas.height);
  writeBrushLibraryPreview(image.data,settings,tip,texture);
  ctx.putImageData(image,0,0);
}

function loadBrushPreview(url,tip){
  const image=new Image();
  return new Promise(resolve=>{
    image.onload=()=>{
      const canvas=document.createElement('canvas'),scale=Math.min(1,96/Math.max(image.naturalWidth,image.naturalHeight));
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const frame=ctx.getImageData(0,0,canvas.width,canvas.height);
      const pixels=brushLibraryAsset(frame.data,tip);
      resolve({width:canvas.width,height:canvas.height,pixels});
    };
    image.onerror=()=>resolve(null);
    image.src=url;
  });
}


function previewImage(url){
  const image=document.createElement('img');
  image.alt='';image.draggable=false;image.loading='lazy';image.decoding='async';image.src=url;
  return image;
}

export function resourcePreview(kind,item,assetUrl){
  const preview=document.createElement('div');
  preview.className='library-preview';
  if(kind==='images'){
    preview.append(previewImage(assetUrl(item.image||item.id)));
  }else if(kind==='brushes'){
    const canvas=document.createElement('canvas');
    const settings=evaluateBrushGraph(item.graph);
    drawBrushPreview(canvas,settings);preview.append(canvas);
    if(settings.tipAsset||settings.textureAsset&&settings.grain)void Promise.all([
      settings.tipAsset?loadBrushPreview(assetUrl(settings.tipAsset),true):null,
      settings.textureAsset&&settings.grain?loadBrushPreview(assetUrl(settings.textureAsset),false):null
    ]).then(([tip,texture])=>drawBrushPreview(canvas,settings,tip,texture));
  }else if(kind==='smartMaterials'){
    const stack=document.createElement('span');
    stack.className='library-smart-preview';
    stack.style.setProperty('--material-color',item.color||'#808080');
    stack.innerHTML=workspaceIcons.fillLayer;
    preview.append(stack);
  }else{
    const sphere=document.createElement('span');
    sphere.className='library-sphere';
    const {color,asset}=materialThumbnail(item.graph);
    sphere.style.setProperty('--material-color',color);
    if(asset)sphere.append(previewImage(assetUrl(asset)));
    preview.append(sphere);
  }
  return preview;
}

export function enableResourceSearchKeys(input){
  input.setAttribute('aria-keyshortcuts','ArrowDown');
  input.title='↓ 聚焦第一项搜索结果';
  input.addEventListener('keydown',event=>{
    if(event.key!=='ArrowDown'||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||compositionKey(event))return;
    const area=input.closest('.editor-area');
    if(!area)return;
    const first=Array.from(area.querySelectorAll('button.library-tile:enabled')).find(tile=>tile.getClientRects().length);
    if(!first)return;
    event.preventDefault();
    first.focus();
  });
}

export function enableResourceGridKeys(grid){
  grid.addEventListener('keydown',event=>{
    if(event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||event.defaultPrevented)return;
    const current=event.target.closest('button.library-tile');
    const key=event.key;
    if(!current||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(key))return;
    const tiles=[...grid.querySelectorAll('button.library-tile:enabled')];
    const index=tiles.indexOf(current);
    if(index<0)return;
    let next;
    if(key==='Home')next=tiles[0];
    else if(key==='End')next=tiles.at(-1);
    else if(key==='ArrowLeft'||key==='ArrowRight')next=tiles[index+(key==='ArrowLeft'?-1:1)];
    else{
      const direction=key==='ArrowUp'?-1:1;
      const origin=current.getBoundingClientRect(),center=origin.x+origin.width/2;
      const candidates=tiles.map(tile=>({tile,rect:tile.getBoundingClientRect()}))
        .filter(({rect})=>(rect.y-origin.y)*direction>2);
      candidates.sort((a,b)=>(a.rect.y-b.rect.y)*direction||
        Math.abs(a.rect.x+a.rect.width/2-center)-Math.abs(b.rect.x+b.rect.width/2-center));
      next=candidates[0]?.tile;
    }
    event.preventDefault();
    next?.focus();
  });
}

export function revealSelectedResource(grid,focus){
  const selected=grid.querySelector('.library-tile[aria-pressed=true]');
  if(focus)selected?.focus({preventScroll:true});
  selected?.scrollIntoView({block:'nearest',inline:'nearest'});
}
