import {workingColorCurve} from './image-display-rgb.mjs';
import {brushInputBuffer,brushTileOrigin,compositeBrushTile,decodeBrushImage,decodeBrushTile,moveKernelReady,prepareMoveKernel} from './image-move-kernel.mjs';
import {brushTileCacheChoice,decodeBrushTileReply,preferredBrushTileSide} from './uv-selection-geometry.mjs';

// Only the pixels below the brush are mutable here. The compositor supplies the
// saved layer, its mask and the composites on either side in linear premultiplied RGBA.
const grid=4096;

export function renderBrushTile(tile,edits,state,images,commit=false,clipToTile=false,progress){
  const {layer,space,inspect}=state;
  if(inspect&&!layer.maskEnabled||edits.some(e=>e?.target==='mask')&&!layer.maskEnabled)return;
  if(!edits.length)return clipToTile?(commit?true:null):undefined;
  for(const edit of edits){
    const s=edit?.stroke;
    if(edit?.action!=='stroke'||edit.layerId!==layer.id||!s?.stamps?.length||s.flow===undefined||s.brushBlend||s.symmetry||s.radius>.125||s.radius<1/4096||s.clone||s.rect||s.maskSpace||s.maskWarpIndex||s.coverage||s.regions||s.polygon||s.feather||
       (s.tip?.tipAsset&&!images.get('tip:'+s.tip.tipAsset))||(s.tip?.textureAsset&&s.tip.grain&&!images.get('texture:'+s.tip.textureAsset)))return;
  }
  return compositeBrushTile(tile,edits,state,images,workingColorCurve(space),commit,clipToTile,progress);
}

export function createBrushTiles(read,onReady=()=>{}){
  const images=new Map();
  let tile=null,previous=null,key='',loading=null,point=null,flat=null,disposed=false,painted=null;
  if(typeof window!=='undefined'&&!moveKernelReady())
    void prepareMoveKernel().then(()=>{if(!disposed&&moveKernelReady())prepare();});
  function loadImage(state,id,isTip){
    const assetKey=(isTip?'tip:':'texture:')+id;
    if(images.has(assetKey))return;
    images.set(assetKey,null);
    const img=new Image();
    img.onload=()=>{
      const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
      const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
      const rgba=ctx.getImageData(0,0,c.width,c.height).data,data=decodeBrushImage(rgba,isTip,isTip);
      if(data&&images.has(assetKey))images.set(assetKey,{data,w:c.width,h:c.height});
      else images.delete(assetKey);
    };
    img.onerror=()=>images.delete(assetKey);
    img.src='/api/projects/'+state.id+'/paint/assets/'+id;
  }
  function prepare(uv,drawing=false){
    // Start preparing the next patch while the tip is still on the current one.
    const preceding=uv&&drawing?point:null;
    if(uv)point=uv;
    if(!moveKernelReady())return;
    const state=read();
    if(!state){loading?.abort();tile=null;previous=null;flat=null;painted=null;key='';return;}
    const {layer}=state;
    for(const [id,isTip] of [[state.tip,true],[state.texture,false]])if(id)loadImage(state,id,isTip);
    if(!layer?.visible||!layer.opacity||layer.blend!=='normal')return;
    const side=preferredBrushTileSide(state.radius,layer.maskEnabled?layer.maskFeather??0:0),area=side*side;
    const [x,y]=brushTileOrigin(point??state.center,preceding,grid,side);
    const identity=[state.id,state.doc,state.revision,layer.id].join('/');
    if(painted&&painted.key!==identity)painted=null;
    const layerKey=[state.id,state.doc,layer.id].join('/');
    const frame=state.flatFrame,source=frame?.request;
    if(state.flatFrame===undefined||flat?.layerKey!==layerKey)flat=null;
    if(source?.size===grid&&!source.operation&&source.id===state.id&&source.revision===state.revision&&
       source.documentId===state.doc&&!source.inspectMask&&flat?.frame!==frame)
      flat={layerKey,frame,revision:source.revision,edits:[]};
    const choice=brushTileCacheChoice(x,y,tile?.key===identity&&tile.side===side?tile:null,
      previous?.key===identity&&previous.side===side?previous:null,key===identity&&loading?.side===side?loading:null,side);
    if(choice===2)[tile,previous]=[previous,tile];
    if(choice)return;
    loading?.abort();
    key=identity;
    if(state.empty){
      previous=tile?.key===identity?tile:null;tile={key,x,y,side,active:new Float32Array(area*4)};
      if(layer.maskEnabled){
        tile.raw=new Float32Array(area).fill(layer.maskBase??1);
        if(layer.maskFeather)tile.soft=tile.raw.slice();
      }
      return;
    }
    const [ox,oy,width,height]=state.frameBox??[0,0,grid,grid];
    if(flat?.revision===state.revision&&x>=ox&&y>=oy&&x+side<=ox+width&&y+side<=oy+height&&
       flat.frame.pixels.length===width*height*4){
      const active=decodeBrushTile(flat.frame.pixels,width,x-ox,y-oy,side,side,workingColorCurve(state.space));
      const candidate={key,x,y,side,active};
      if(active&&flat.edits.every(edit=>renderBrushTile(candidate,[edit],state,images,true,true))){
        previous=tile?.key===identity?tile:null;tile=candidate;return;
      }
      flat=null;

    }
    const controller=new AbortController();Object.assign(controller,{x,y,side});loading=controller;
    fetch('/api/projects/'+state.id+'/paint/image-live',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:state.revision,documentId:state.doc,resolution:256,brushTile:{layerId:layer.id,window:[x,y,side]}})})
      .then(async response=>{
        if(response.status===204)return;
        if(!response.ok||response.headers.get('X-Paint-Brush-Tile')!=='1'){
          controller.abort();return;
        }
        const buffer=await response.arrayBuffer();
        if(controller.signal.aborted)return;
        if(!buffer.byteLength){tile={key,x,y,side};return;}
        const planes=decodeBrushTileReply(buffer,side);
        previous=tile?.key===identity?tile:null;
        tile={key:identity,x,y,side,...planes};
        onReady();
      }).catch(error=>{if(!controller.signal.aborted)console.warn('无法预备局部笔刷像素',error);})
      .finally(()=>{if(loading===controller)loading=null;});
  }
  return {prepare,advance(edit){
    const state=read();
    if(!edit||!state)return;
    const layerKey=[state.id,state.doc,state.layer.id].join('/');
    if(state.flatFrame!==undefined&&flat?.layerKey===layerKey&&flat.revision===state.revision-1){
      flat.edits.push(edit);flat.revision=state.revision;
    }
    const old=[state.id,state.doc,state.revision-1,state.layer.id].join('/');
    for(const candidate of [tile,previous]){
      if(candidate?.active&&candidate.key===old&&renderBrushTile(candidate,[edit],state,images,true,true))
        candidate.key=[state.id,state.doc,state.revision,state.layer.id].join('/');
    }
  },render(edits,displayed){
    if(!moveKernelReady())return;
    const state=read();
    if(!state)return;
    for(const edit of edits){
      const tip=edit?.stroke?.tip;
      if(tip?.tipAsset)loadImage(state,tip.tipAsset,true);
      if(tip?.textureAsset)loadImage(state,tip.textureAsset,false);
    }
    const identity=[state.id,state.doc,state.revision,state.layer?.id].join('/');
    const edit=edits.length===1?edits[0]:null,stamps=edit?.stroke?.stamps;
    // A filtered mask also depends on pixels outside the new marks.
    const track=edit?.stroke?.[brushInputBuffer]&&stamps.length&&!(edit.target==='mask'&&state.layer.maskFeather);
    const extend=track&&painted&&painted.edit===displayed&&painted.key===identity&&
      edit.stroke[brushInputBuffer]===displayed.stroke[brushInputBuffer]&&stamps.length>painted.count&&
      stamps[0]===displayed.stroke.stamps[0]&&stamps[painted.count-1]===displayed.stroke.stamps.at(-1);
    for(const clip of [false,true])for(const candidate of [tile,previous]){
      if(!candidate?.active||candidate.key!==identity)continue;
      const progress=track?{
        previous:extend&&painted.tile===candidate?painted:null,
        replay:clip&&extend&&painted.complete&&painted.tile!==candidate?painted:null
      }:null;
      const patch=renderBrushTile(candidate,edits,state,images,false,clip,progress);
      if(!patch)continue;
      const complete=clip?!!progress?.coversTail:!progress?.previous||painted.complete;
      painted=progress?.next?{...progress.next,tile:candidate,key:identity,edit,complete}:null;
      return {...patch,empty:state.empty,complete,resample:state.frameBox===null};
    }
  },dispose(){disposed=true;loading?.abort();images.clear();tile=null;previous=null;flat=null;painted=null;}};
}
