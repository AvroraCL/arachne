// The browser only receives progress and one short-lived download capability.
// PNGs use the same revision, layer comp and export pipeline as single images.
import {spawn} from 'node:child_process';
import {createReadStream,promises as fs} from 'node:fs';
import path from 'node:path';
import {pipeline,finished} from 'node:stream/promises';
import {boardExportPlan,boardArchiveName} from './public/drawing-board-export.mjs';
import {publishBoardOutput,discardBoardOutput} from './extension-output.mjs';
import {scratchRoot} from './workbench-scratch.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {imageExportInput} from './paint.mjs';
import {livePaint} from './paint-live.mjs';

const stale='图像已变化，请重新选择输出配置';

export function planBoards(doc,{revision,items,pngDepth}){
  if(revision!==doc.revision)throw Object.assign(Error(stale),{status:409});
  if(pngDepth!==undefined&&![8,16].includes(pngDepth))throw Error('请选择 8 或 16 位 PNG');
  if(!Array.isArray(items)||!items.length)throw Error('请选择要导出的画板或复合');
  const seen=new Set(),boards=doc.paint.imageDocuments??{};
  return boardExportPlan(items.map(({documentId,comp})=>{
    if(typeof documentId!=='string'||!Object.hasOwn(boards,documentId))throw Error('目标画板不存在');
    const board=boards[documentId];
    if(comp!==undefined&&(typeof comp!=='string'||!board.layerComps?.some(view=>comp===view.name)))
      throw Error('图层复合不存在');
    const key=JSON.stringify([documentId,comp]);
    if(seen.has(key))throw Error('画板或复合重复');
    seen.add(key);
    return {documentId,comp,name:board.name};
  }));
}

async function pack(scratch,files,render,signal){
  const zip=spawn(paintToolsExecutable(),['pack-drawing-boards',path.join(scratch,'result.zip'),String(files.length)],
    {stdio:['pipe','ignore','pipe'],windowsHide:true,signal});
  const closed=new Promise(resolve=>zip.once('close',resolve));
  let failure,reason='';
  zip.on('error',error=>{failure=error;});
  zip.stderr.on('data',chunk=>{reason=(reason+chunk).slice(-1024);});
  // Backpressure limits the pipe to a few chunks. Reuse the same scratch
  // location only after the previous read stream has closed.
  async function* packets(){
    const file=path.join(scratch,'board.png');
    for(const [index,item] of files.entries()){
      signal.throwIfAborted();
      const length=await render(index,item,file);
      signal.throwIfAborted();
      yield Buffer.from(JSON.stringify([item.filename,length])+'\n');
      yield* createReadStream(file,{signal});
      await fs.unlink(file);
    }
  }
  const source=packets();
  try{
    await pipeline(source,zip.stdin,{signal});
  }catch(error){
    zip.kill();
    failure=error;
  }finally{
    // Wait for both children before reclaiming their scratch files on Windows.
    await source.return();
    await closed;
  }
  signal.throwIfAborted();
  if(failure&&!['EPIPE','ECONNRESET'].includes(failure.code))throw failure;
  if(failure||zip.exitCode!==0)throw Error(reason.trim()||'画板打包失败');
}

export async function exportBoardArchive(doc,body,res,current){
  const files=planBoards(doc,body);
  if(res.destroyed)return;
  const controller=new AbortController(),{signal}=controller;
  const disconnect=()=>{if(!res.writableFinished)controller.abort();};
  res.once('close',disconnect);
  let scratch,output;
  function check(){
    signal.throwIfAborted();
    if(!current())throw Error(stale);
  }
  try{
    scratch=await fs.mkdtemp(path.join(scratchRoot(),'arachne-image-output-'));
    check();
    res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'});
    await pack(scratch,files,async(index,{documentId,comp},outputFile)=>{
      check();
      res.write(JSON.stringify({index})+'\n');
      const input=await imageExportInput(doc,{revision:body.revision,documentId,comp,pngDepth:body.pngDepth},{scratch,signal});
      return livePaint(input,{signal,outputFile});
    },signal);
    check();
    output=await publishBoardOutput(scratch,doc.id,boardArchiveName(doc.name));
    check();
    res.end(JSON.stringify({download:output.id})+'\n');
    await finished(res,{cleanup:true});
  }catch(error){
    if(output)await discardBoardOutput(output.id,doc.id);
    if(!res.headersSent)throw error;
    if(!res.destroyed&&!res.writableEnded)res.end(JSON.stringify({error:error.code?'画板导出失败，请检查磁盘空间':error.message})+'\n');
  }finally{
    res.off('close',disconnect);
    if(scratch)await fs.rm(scratch,{recursive:true,force:true,maxRetries:4});
  }
}
