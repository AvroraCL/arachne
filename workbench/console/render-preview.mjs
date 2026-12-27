// The preview belongs to a single render attempt, never to the artifact list.
// A viewer renews a short lease. Closed/background windows cost no GPU readbacks.
const active=new Map();
export function openRenderPreview(project,id){
  let until=0,frame=null,next=0;
  const stream={
    wanted:(finishBand=false)=>Date.now()<until&&(finishBand||Date.now()>=next),
    publish(sample,bytes,band=1,bands=1){
      if(![sample,band,bands].every(n=>Number.isSafeInteger(n)&&n>0)||band>bands||
         (frame&&(band<frame.band||band===frame.band&&sample<=frame.sample))||
         !bytes?.length||bytes.length>8*1024*1024)return;
      frame={sample,bytes,band,bands};
      next=Date.now()+(sample<32?450:1200);
    },
    read(){until=Date.now()+3500;return frame;},
    close(){
      frame=null;until=0;
      if(active.get(project)?.get(id)!==stream)return;
      active.get(project).delete(id);
      if(!active.get(project).size)active.delete(project);
    }
  };
  if(!active.has(project))active.set(project,new Map());
  active.get(project).set(id,stream);
  return stream;
}

export function serveRenderPreview(req,res,project,id){
  const frame=active.get(project)?.get(id)?.read();
  res.setHeader('Cache-Control','no-store');
  if(!frame){res.writeHead(204);res.end();return;}
  const tag='"'+frame.band+'-'+frame.sample+'"';
  res.setHeader('ETag',tag);
  if(req.headers['if-none-match']===tag){res.writeHead(304);res.end();return;}
  if(frame.bands>1)res.setHeader('X-Render-Band',frame.band+'/'+frame.bands);
  res.writeHead(200,{'Content-Type':'image/webp','Content-Length':frame.bytes.length,
    'X-Render-Sample':frame.sample,'X-Content-Type-Options':'nosniff'});
  res.end(frame.bytes);
}
