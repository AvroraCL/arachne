import {registerHooks} from 'node:module';
registerHooks({load(url,ctx,next){
 const item=next(url,ctx);
 if(url.endsWith('/path-trace-render.mjs')){
 const start='export async function renderPathTrace(input,files,options){';
 item.source=String(item.source).replace(start,start+`
 const p=process.env.M01_CAPTURE;
 await fs.mkdir(p+'/input',{recursive:true});
 for(const [key,src] of Object.entries(files))await fs.copyFile(src,p+key);
 await fs.writeFile(p+'/frame.json',JSON.stringify({input,files:Object.fromEntries(Object.keys(files).map(k=>[k,p+k]))}));
 `);
 }
 return item;
}});
