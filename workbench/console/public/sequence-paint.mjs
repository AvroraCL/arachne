import {pbrStride} from './material-frame.mjs';
import {sequencePaintSize} from './uv-selection-geometry.mjs';

export function sequenceResolution(doc,width,height,animated=false,view){
  // Detached stacks stay in the archive for future reassignment, but the
  // viewport only uploads maps for materials still bound to the model.
  const bound=view?.animationMaterials?.();
  const sets=doc.paint.textureSets||{};
  const slots=1+(bound?bound.filter(name=>Object.hasOwn(sets,name)):Object.keys(sets)).length;
  return sequencePaintSize(Math.max(width,height),slots,animated);
}

// Bind one saved revision before an offscreen frame can be captured. Loading
// the model alone leaves the GLB originals active in unmounted editors.
export async function prepareSequencePaint(view,doc,size,signal){
  const {id,revision}=doc;
  view.setAnimationPaint(null);
  await view.prepareSequenceMaterials((textureSetName,side)=>{
    signal?.throwIfAborted();
    const request=animationPaintRequest({revision,textureSetName},side);
    return readAnimationPaint(id,request,side,signal);
  },size);
}

export function animationPaintRequest(d,size,operations){
  return JSON.stringify({revision:d.revision,textureSet:d.textureSetName,animationOpacity:operations,format:'pbr8',uvGuide:true,resolution:size});
}
export async function readAnimationPaint(id,body,size,signal){
  const response=await fetch('/api/projects/'+id+'/paint/live',{method:'POST',headers:{'Content-Type':'application/json'},body,signal});
  if(!response.ok)throw Error((await response.json()).error||'无法更新图层动画');
  const bytes=new Uint8Array(await response.arrayBuffer());
  if(bytes.length!==size*size*pbrStride)throw Error('材质修订已变化，请重新预览');
  return bytes;
}
