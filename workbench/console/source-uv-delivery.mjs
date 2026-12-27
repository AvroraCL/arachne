import {hasOriginalPaint} from './viewport-source-paint.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {retainedSourceChannels} from './public/source-uv-channels.mjs';

// Project the verified reports just for model binding. Do not mutate a job,
// its replay fingerprint, its coverage report, or the exported loose PNGs.
export async function sourceUvDelivery(doc,bake,textureSetBakes,model){
  if(doc.source.format!=='glb')return {bake,textureSetBakes};
  // A verified, unmodified registration is more precise than the editable
  // 4K seed. Keep its sampler, transform and linear factors in the GLB.
  const original=bake&&hasOriginalPaint(doc,model?.metadata,model?.sha256);
  if(original){
    bake={...bake,activeChannels:[]};
    if(!Object.keys(textureSetBakes??{}).length)return {bake,textureSetBakes};
  }
  const {textureSlots}=await renderSceneObjects(doc);
  function resolve(name,report,stack){
    const slot=textureSlots[name];
    if(!slot?.secondaryUv||!Array.isArray(report?.activeChannels))return report;
    const keep=retainedSourceChannels(doc,name,slot,stack);
    return keep?{...report,activeChannels:report.activeChannels.filter(key=>!keep.has(key))}:report;
  }
  const sets=Object.create(null);
  for(const [name,set] of Object.entries(textureSetBakes??{})){
    const report=resolve(name,set.report,doc.paint.textureSets?.[name]);
    sets[name]=report===set.report?set:{...set,report};
  }
  return {bake:original?bake:resolve(doc.source.material,bake,doc.paint),textureSetBakes:sets};
}
