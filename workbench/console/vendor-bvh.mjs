import fs from 'node:fs';

// Module workers do not inherit paint.html's import map. Use the same
// installed Three and BVH builds as the main thread.
export function sendWorkerBVH(res,file){
  const source=fs.readFileSync(file,'utf8');
  res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-cache'});
  res.end(source.replaceAll("from 'three'","from '/vendor/three/build/three.module.js'"));
}
