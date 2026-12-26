import {planJobViews} from './uv-selection-geometry.mjs';

const outputKeys=['packageUrl','archiveUrl','glbUrl','outputUrl','renderUrl'];

export function jobViews(jobs,options){
  const metadata=jobs.map(job=>{
    const {id,type,revision,status}=job;
    const entry={id,type,revision,status,hasRender:Boolean(job.renderUrl)};
    if(typeof job.retryOf==='string')entry.retryOf=job.retryOf;
    if(job.extensionRenderer)entry.external=true;
    if(options.view==='result'){
      entry.pixels=job.render?.resolution||job.cycles?.resolution||[job.paintSettings?.width||0,job.paintSettings?.height||0];
      const region=job.render?.region||job.cycles?.render_region;
      if(region?.crop)entry.crop=[region.frame,region.pixels];
    }else{
      if((options.view==='monitor'||options.details)&&(type==='paint-render'||type==='paint-export')){
        entry.legacyRender=Boolean(job.cycles||job.passesUrl);
        entry.paintSettings=job.paintSettings;
      }
      const progress=job.progress;
      if(progress)entry.progress={phase:progress.phase,total:Number(progress.total),sample:Number(progress.sample)};
      if(options.view==='monitor')entry.outputs=outputKeys.map(key=>Boolean(job[key]));
    }
    return entry;
  });
  return planJobViews({...options,jobs:metadata});
}

export const jobViewOutput=(job,output)=>output===null?undefined:job[outputKeys[output]];
