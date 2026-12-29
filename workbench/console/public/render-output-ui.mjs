import {renderFormats,renderPngSpaces} from './render-limits.mjs';

export const renderFormatLabel=format=>renderFormats[format]?.label??'PNG';
export const renderOutputId=job=>job.id.slice(0,8);

// The "next render" controls may already describe a different format.
// Match the actual download, including legacy results with only a preview.
export function renderOutputLabel(job){
  const format=job.outputUrl?'OPEN_EXR':'PNG',report=job.render||job.cycles?.render_effective;
  const label=renderFormatLabel(format);
  if(!report||report.fileFormat!==format)return label;
  const depth=report.bitDepth?`${report.bitDepth} 位${job.outputUrl?'浮点':''}`:'';
  const profile=job.outputUrl?report.colorSpace:
    renderPngSpaces[report.pngSpace??(report.engine==='PATH_TRACING'?'srgb':'')];
  return [label,depth,profile,report.transparent?'透明':''].filter(Boolean).join(' ');
}

export function renderDownloadFilename(job,projectName){
  const {extension}=job.outputUrl?renderFormats.OPEN_EXR:renderFormats.PNG;
  const clean=name=>name.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g,'-').trim().replace(/[. ]+$/,'');
  const project=clean(projectName).slice(0,36)||'Arachne';
  const camera=job.renderBookmark?'-'+(clean(job.renderBookmark.name).slice(0,30)||'Camera'):'';
  const renderer=camera?'':job.render?'-PathTracing':'-Cycles';
  return `${project}${camera}-r${job.revision}${renderer}-${renderOutputId(job)}.${extension}`;
}

export function showRenderDownload(anchor,job,projectName){
  const {label}=job.outputUrl?renderFormats.OPEN_EXR:renderFormats.PNG;
  anchor.textContent=job.paintSettings?.multilayer?'下载多层 EXR':'下载 '+label;
  anchor.href=job.outputUrl||job.renderUrl;
  anchor.download=renderDownloadFilename(job,projectName);
  anchor.title=`下载当前结果 · ${renderOutputId(job)} · ${renderOutputLabel(job)}`;
}

export function showRenderPassDownload(anchor,job){
  anchor.hidden=!job?.passesUrl;
  if(job?.passesUrl){
    anchor.href=job.passesUrl;
    anchor.download=`Cycles-r${job.revision}-Passes-${renderOutputId(job)}.exr`;
  }else anchor.removeAttribute('href');
}

export function showCompositor(button,projectId,result,jobs){
  if(!button)return;
  button.hidden=!(result?.paintSettings?.multilayer&&result.outputUrl&&!result.extensionRenderer);
  button.onclick=button.hidden?null:()=>import('./render-compositor.mjs').then(m=>m.openCompositor(projectId,result,jobs));
}
