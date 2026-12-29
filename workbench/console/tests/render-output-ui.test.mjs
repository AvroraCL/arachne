import assert from 'node:assert/strict';
import test from 'node:test';
import {renderDownloadFilename,renderOutputLabel,renderSubject,showRenderPassDownload} from '../public/render-output-ui.mjs';

test('view layer and camera remain identifiable together in the UI and filename',()=>{
  const job={revision:5,id:'cf0231db-abc',render:{},renderBookmark:{name:'Front:1'},paintSettings:{viewLayer:'Signal/Body'}};
  assert.equal(renderSubject(job),'Signal/Body · Front:1');
  assert.equal(renderDownloadFilename(job,'A/B'),'A-B-Front-1-Signal-Body-r5-cf0231db.png');
  job.paintSettings.viewLayer='层'.repeat(14)+'🌐';
  job.renderBookmark.name='机位'.repeat(20);
  const name=renderDownloadFilename(job,'渲染'.repeat(25));
  assert.ok(Buffer.byteLength(name)<255&&name.endsWith('-r5-cf0231db.png'));
  assert.equal(Buffer.from(name).toString(),name);
});

test('label the delivered file with its actual depth, color space and transparency',()=>{
  const png={engine:'PATH_TRACING',fileFormat:'PNG',bitDepth:8};
  assert.equal(renderOutputLabel({render:png}),'PNG 8 位 sRGB');
  assert.equal(renderOutputLabel({render:{...png,bitDepth:16,pngSpace:'display-p3',transparent:true}}),'PNG 16 位 Display P3 透明');
  const exr={fileFormat:'OPEN_EXR',bitDepth:32,colorSpace:'scene-linear sRGB'};
  assert.equal(renderOutputLabel({render:exr,outputUrl:'/image.exr'}),'OpenEXR 32 位浮点 scene-linear sRGB');
  assert.equal(renderOutputLabel({render:exr,renderUrl:'/preview.png'}),'PNG');
  assert.equal(renderOutputLabel({cycles:{render_effective:{fileFormat:'PNG',bitDepth:8}}}),'PNG 8 位');
});

test('render, pass and camera filenames identify the selected job of one revision',()=>{
  const job={revision:5,id:'cf0231db-abc',render:{},outputUrl:'/render.exr'};
  assert.equal(renderDownloadFilename(job,'A/B'),'A-B-r5-PathTracing-cf0231db.exr');
  assert.equal(renderDownloadFilename({...job,renderBookmark:{name:'Front:1'}},'A/B'),'A-B-Front-1-r5-cf0231db.exr');
  const legacy={revision:5,id:'3ac2707d-abc',passesUrl:'/passes.exr'},anchor={};
  assert.equal(renderDownloadFilename(legacy,'A/B'),'A-B-r5-Cycles-3ac2707d.png');
  showRenderPassDownload(anchor,legacy);
  assert.equal(anchor.download,'Cycles-r5-Passes-3ac2707d.exr');
});
