// Measure only screen projection on the real M-01 mesh. Compare every
// encoded row with independent renders at each tile's resolution.
import {withUVBrowser} from './m01-uv-browser.mjs';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

await withUVBrowser(async({base,page,project})=>{
  const html=await fs.readFile(new URL('../public/paint.html',import.meta.url),'utf8');
  const map=html.match(/<script type="importmap">.*?<\/script>/s)[0];
  await page.route(base+'/brush',r=>r.fulfill({contentType:'text/html',body:map+'<body></body>'}));
  const baseline=process.env.ARACHNE_BRUSH_REFERENCE;
  if(baseline){
    const code=await fs.readFile(new URL('../public/uv-selection-geometry.mjs',import.meta.url),'utf8');
    await page.route(base+'/reference.mjs',r=>r.fulfill({contentType:'text/javascript',
      body:code.replace('./uv-selection-kernel.wasm','./reference.wasm')}));
    await page.route(base+'/reference.wasm',r=>r.fulfill({contentType:'application/wasm',path:baseline}));
  }
  await page.goto(base+'/brush');
  const result=await page.evaluate(async ([project,reference])=>{
    const {createViewport}=await import('/viewport3d.mjs');
    const {projectUdimStroke}=await import('/uv-selection-geometry.mjs');
    const independent=reference?(await import('/reference.mjs')).projectUdimStroke:projectUdimStroke;
    const {projectedFaces}=await import('/texture-projection.mjs');
    const host=document.createElement('div');
    host.style.cssText='position:fixed;inset:0';document.body.append(host);
    const view=createViewport({host,localUI:true});
    try{
      const doc=await (await fetch('/api/projects/'+project)).json();
      await view.loadProject(doc);
      if(host.dataset.state!=='ready')throw Error('M-01 load failed');
      const surface=view.udimSurface();
      const width=88,height=80,mask={width,height,data:new Uint8Array(width*height*4)};
      for(let i=0;i<width*height;i++){
        const r=Math.hypot((i%width)-width/2,Math.floor(i/width)-height/2);
        mask.data[4*i+3]=Math.max(0,Math.min(255,(38-r)*32));
      }
      const box={x:Math.floor((host.clientWidth-width)/2),y:Math.floor(host.clientHeight*.44-height/2),width,height};
      const triangles=projectedFaces(surface,doc.source.material,{width:host.clientWidth,height:host.clientHeight},box);
      const tileSizes=[[1002,1024],[1011,2048],[1012,4096],[1999,8192]];
      const entries=new Map(tileSizes),side=n=>entries.get(n)??512;
      const old=()=>[512,...entries.values()].flatMap(size=>independent(size,triangles,mask).filter(t=>side(t.number)===size)).sort((a,b)=>a.number-b.number);
      const current=()=>projectUdimStroke(512,triangles,mask,{tileSizes});
      const median=arr=>arr.sort((a,b)=>a-b)[1];
      const time=fn=>{const t=performance.now(),value=fn();return [performance.now()-t,value];};
      const bytes=rows=>rows.map(t=>[t.number,new Uint8Array(t.runs.buffer)]);
      const previous=[],single=[];
      let length=0;
      for(let run=0;run<4;run++){
        const [a,expected]=time(old),[b,actual]=time(current);
        const ref=bytes(expected),out=bytes(actual);
        if(ref.length!==out.length||out.some(([n,data],i)=>ref[i][0]!==n||
          ref[i][1].length!==data.length||data.some((x,j)=>x!==ref[i][1][j])))throw Error('projection drift');
        length=out.reduce((s,t)=>s+t[1].length,0);
        if(run){previous.push(a);single.push(b);}
      }
      // Redistribute whole triangles without changing their screen-space coverage.
      // Force all four resolutions to contribute in the same stroke.
      for(let t=0;t<triangles.length;t+=19){
        const quadrant=(t/19)%4;
        for(const k of [5,11,17]){
          triangles[t+k]+=quadrant%2;
          triangles[t+k+1]-=quadrant>>1;
        }
      }
      const ref=bytes(old()),out=bytes(current());
      if(out.length!==4||ref.length!==out.length||out.some(([n,data],i)=>ref[i][0]!==n||
          ref[i][1].length!==data.length||data.some((x,j)=>x!==ref[i][1][j])))throw Error('mixed projection drift');
      return {faces:triangles.length/19,length,old:median(previous),current:median(single),
        mixed:out.map(([n,data])=>[n,data.length])};
    }finally{view.dispose();host.remove();}
  },[project,!!baseline]);
  console.log('M-01 UDIM brush projection',result);
  assert.ok(result.length>0);
  // Separate dense mesh to exercise the async worker even when none of the
  // individual M-01 parts reaches the picking index threshold.
  const dense=await page.evaluate(async()=>{
    const T=await import('three');
    const {projectedFaces}=await import('/texture-projection.mjs');
    const {pickingReady}=await import('/model-picking.mjs');
    const geometry=new T.PlaneGeometry(2,2,512,512);
    const root=new T.Mesh(geometry,new T.MeshBasicMaterial({name:'surface',side:T.DoubleSide}));
    const camera=new T.OrthographicCamera(-1,1,1,-1,.01,50);camera.position.z=3;
    const crop={x:500,y:490,width:24,height:24};
    const project=()=>projectedFaces({root,camera,visible:()=>true},'surface',{width:1024,height:1024},crop);
    const pending=project();
    if(!await pickingReady(geometry))throw Error('model picking worker failed');
    const measurements=[[],[]],stock=root.getVertexPosition,plain=stock.bind(root);
    for(let i=0;i<9;i++){
      for(const mode of i%2?[1,0]:[0,1]){
        root.getVertexPosition=mode?stock:plain;
        const start=performance.now(),faces=project();
        measurements[mode].push(performance.now()-start);
        if(faces.length!==pending.length||faces.some((v,k)=>v!==pending[k]))throw Error('BVH projection drift');
      }
    }
    const [plainMs,indexedMs]=measurements.map(a=>a.sort((x,y)=>x-y)[4]);
    return {faces:geometry.index.count/3,inBrush:pending.length/19,plainMs,indexedMs};
  });
  assert.ok(dense.inBrush>0&&dense.inBrush<1000);
  console.log('Dense plane projection',dense);
});
