// Concatenate root stylesheets in browser cascade order. Nested imports
// break after concatenation because the CSS parser sees them after rules.
import fs from 'node:fs/promises';
import path from 'node:path';

export async function workbenchStyles(source){
  const html=await fs.readFile(path.join(source,'paint.html'),'utf8');
  const styles=[];
  const page=html.replace(/<link rel="stylesheet" href="\/([\w-]+\.css)">/g,(_,name)=>{
    styles.push(name);
    return styles.length===1?'<link rel="stylesheet" href="/workbench-start.css">':'';
  });
  const sheets=await Promise.all(styles.map(async file=>{
    const sheet=await fs.readFile(path.join(source,file),'utf8');
    if(/^\s*@(?:import|charset)\b/m.test(sheet))
      throw Error(file+' 含 @import 或 @charset，请在 paint.html 中独立加载样式');
    return sheet;
  }));
  return {styles,page,css:sheets.join('\n')};
}
