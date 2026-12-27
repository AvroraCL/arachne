import {projectDocument} from './material-focus.mjs';

export const isPreview=job=>['paint-preview','paint-draft'].includes(job.type);
export const previewLabel=job=>job.type==='paint-draft'?'1K 试算':'4K 预览';
export const exportLabels={'paint-export':'交付','paint-texture-export':'工程与贴图','paint-glb-export':'GLB'};
export const isPaintExport=job=>Object.hasOwn(exportLabels,job?.type);

export function completedPreviews(jobs){
  return jobs.filter(job=>isPreview(job)&&job.status==='completed')
    .sort((a,b)=>b.revision-a.revision||Number(a.type==='paint-draft')-Number(b.type==='paint-draft'));
}

// The workbench can retain independent paint on unassigned GLB materials.
// Only accept a disjoint, complete inventory. The service also checks the
// unused names against the registered geometry before publishing the bake.
export function previewCoversSets(doc,job){
  const sets=projectDocument(doc).paint.textureSets??{};
  const baked=Object.keys(job.textureSetBakes??{}),unused=job.unusedTextureSets??[];
  if(!Array.isArray(unused)||baked.length+unused.length!==Object.keys(sets).length)return false;
  const names=new Set([...baked,...unused]);
  return names.size===baked.length+unused.length&&[...names].every(name=>typeof name==='string'&&Object.hasOwn(sets,name));
}

// Approval covers every painted slot in the project, even when editing just one.
export function previewState(doc,jobs){
  const available=completedPreviews(jobs);
  const ready=available.find(job=>job.revision===doc.revision&&job.type==='paint-preview'&&
    previewCoversSets(doc,job));
  return {available,ready};
}

export function blocksAutoPreview(jobs,revision){
  return jobs.some(job=>isPreview(job)&&(job.revision===revision||['queued','running'].includes(job.status)));
}
