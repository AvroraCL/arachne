import sharp from 'sharp';
import {workspaceIcons} from '../public/workspace-icons.mjs';
import {titleMenuIcons,nativeExtraIcons} from '../public/title-menu-icons.mjs';

// Electron's native menus need bitmaps. Generate both DPI representations from the web glyphs.
export async function windowsMenuIcons(){
  const names=new Set([...Object.values(titleMenuIcons),...Object.values(nativeExtraIcons)]);
  const icons={};
  for(const name of names){
    const variants={};
    for(const [theme,color] of [['dark','#cccccc'],['light','#383838']]){
      const svg=workspaceIcons[name].replace('<svg ','<svg xmlns="http://www.w3.org/2000/svg" ').replaceAll('currentColor',color);
      variants[theme]=await Promise.all([16,32].map(async size=>
        (await sharp(Buffer.from(svg),{density:144}).resize(size,size).png().toBuffer()).toString('base64')));
    }
    icons[name]=variants;
  }
  return icons;
}
