import {renderFormats} from './render-limits.mjs';

export const renderFormatLabel=format=>renderFormats[format]?.label??'PNG';

export function renderDownloadFilename(job,projectName){
  const {extension}=job.outputUrl?renderFormats.OPEN_EXR:renderFormats.PNG;
  const clean=name=>name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g,'-').trim().replace(/[. ]+$/,'');
  if(job.renderBookmark){
    const project=clean(projectName).slice(0,36)||'Arachne',camera=clean(job.renderBookmark.name).slice(0,30)||'Camera';
    return `${project}-${camera}-r${job.revision}-${job.id.slice(0,8)}.${extension}`;
  }
  return clean(projectName)+'-r'+job.revision+(job.render?'-PathTracing.':'-Cycles.')+extension;
}

export function showRenderDownload(anchor,job,projectName){
  const {label}=job.outputUrl?renderFormats.OPEN_EXR:renderFormats.PNG;
  anchor.textContent=job.paintSettings?.multilayer?'下载多层 EXR':'下载 '+label;
  anchor.href=job.outputUrl||job.renderUrl;
  anchor.download=renderDownloadFilename(job,projectName);
}

export function showRenderPassDownload(anchor,job){
  anchor.hidden=!job?.passesUrl;
  if(job?.passesUrl){
    anchor.href=job.passesUrl;
    anchor.download='Cycles-r'+job.revision+'-Passes.exr';
  }else anchor.removeAttribute('href');
}

export function showCompositor(button,projectId,result,jobs){
  if(!button)return;
  button.hidden=!(result?.paintSettings?.multilayer&&result.outputUrl&&!result.extensionRenderer);
  button.onclick=button.hidden?null:()=>import('./render-compositor.mjs').then(m=>m.openCompositor(projectId,result,jobs));
}
