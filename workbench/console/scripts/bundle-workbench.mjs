// Only replace entry points in a staged desktop copy. Plugins, workers and
// dynamic imports continue to use the original module URLs and singletons.
import fs from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild-wasm';

export async function bundleWorkbench(root,target){
  if(path.resolve(root)===path.resolve(target))throw Error('需要独立的打包目录');
  const source=path.join(root,'public'),out=path.join(target,'public');
  const files=(await fs.readdir(source)).filter(name=>name.endsWith('.mjs')).sort();
  const entry='paint-ui.mjs',edges=new Map(files.map(name=>[name,[]]));
  const shared=new Set(['extension-center.mjs','uv-selection-geometry.mjs']);
  const options={absWorkingDir:source,write:false,bundle:true,format:'esm',target:'es2022',
    logLevel:'silent',charset:'utf8',outdir:'dist',packages:'external',external:['/vendor/*']};
  // Inspect dependencies with the same parser used to bundle them. Anything
  // reachable outside the main static graph stays external, transitively.
  await build({...options,entryPoints:files,plugins:[{name:'dependencies',setup(api){
    api.onResolve({filter:/^\.\//},args=>{
      if(args.kind==='entry-point')return;
      const name=args.path.slice(2);
      if(args.kind==='import-statement')edges.get(path.basename(args.importer))?.push(name);
      else shared.add(name);
      return {path:args.path,external:true};
    });
  }}]});
  function reachable(roots){
    const seen=new Set(roots);
    for(const item of seen)for(const dependency of edges.get(item)??[])seen.add(dependency);
    return seen;
  }
  const main=reachable([entry]);
  const separate=reachable([...shared,...files.filter(name=>!main.has(name))]);
  const result=await build({...options,entryPoints:[entry],metafile:true,plugins:[{name:'private-only',setup(api){
    api.onResolve({filter:/^\.\//},args=>{
      if(args.kind!=='entry-point'&&(args.kind!=='import-statement'||separate.has(args.path.slice(2))))
        return {path:args.path,external:true};
    });
  }}]});
  const html=await fs.readFile(path.join(source,'paint.html'),'utf8');
  const styles=[];
  const page=html.replace(/<link rel="stylesheet" href="\/([\w-]+\.css)">/g,(_,name)=>{
    styles.push(name);
    return styles.length===1?'<link rel="stylesheet" href="/workbench-start.css">':'';
  });
  const sheets=await Promise.all(styles.map(file=>fs.readFile(path.join(source,file),'utf8')));
  if(sheets.some(s=>/^\s*@(?:import|charset)\b/m.test(s)))throw Error('工作台样式需要独立加载');
  await fs.writeFile(path.join(out,entry),result.outputFiles[0].contents);
  await fs.writeFile(path.join(out,'workbench-start.css'),sheets.join('\n'));
  await fs.writeFile(path.join(out,'paint.html'),page);
  return {modules:Object.keys(result.metafile.inputs).length,styles:styles.length};
}
