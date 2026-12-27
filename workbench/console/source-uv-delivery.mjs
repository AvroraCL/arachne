import {renderSceneObjects} from './render-scene-objects.mjs';
import {retainedSourceChannels} from './public/source-uv-channels.mjs';

// Project the verified reports just for model binding. Do not mutate a job,
// its replay fingerprint, its coverage report, or the exported loose PNGs.
export async function sourceUvDelivery(doc,bake,textureSetBakes){
  if(doc.source.format!=='glb')return {bake,textureSetBakes};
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
  return {bake:resolve(doc.source.material,bake,doc.paint),textureSetBakes:sets};
}
