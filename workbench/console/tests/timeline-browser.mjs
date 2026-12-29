import {withUVBrowser} from './m01-uv-browser.mjs';

// A fresh M-01 project and a real server per workflow.
export function withTimeline(run,{markers,frames=[1,12,14,39],tracks}={}){
  return withUVBrowser(async({base,project,page,until})=>{
    const url=base+'/api/projects/'+project;
    const read=async()=>await (await fetch(url)).json();
    const keys=frames.map(frame=>({frame,values:[frame/100,0,0,0,0,0,1,1,1],interpolation:'linear'}));
    const camera={kind:'camera',target:'view',keys:[{frame:1,values:[2,1,3,0,0,0,0,1,0,38,1,0],interpolation:'linear'}]};
    const clip={start:1,end:120,fps:24,markers,tracks:tracks??[{kind:'object',target:'*',keys},camera]};
    const res=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,operations:[{op:'animation',clip}]})});
    if(!res.ok)throw Error(await res.text());
    const initial=await read();
    await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
    await page.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
    const area=page.locator('[data-editor=timeline]:visible').first();
    const sheet=area.locator('canvas.motion-sheet:visible');
    const field=area.getByRole('searchbox',{name:'搜索动画通道'});
    const remove=area.locator('[data-flow="timeline.remove"]');
    const focus=async()=>{await sheet.hover();await sheet.focus();};
    const choose=async(which,label)=>{
      await area.locator('.custom-select:has(select[aria-label="'+which+'"]) .custom-select-button').click();
      await page.getByRole('option',{name:label,exact:true}).click();
      await focus();
    };
    const view=name=>choose('时间轴视图',name);
    const axis=name=>choose('曲线通道',name);
    const press=k=>page.keyboard.press(k);
    await run({page,until,read,keys,initial,area,sheet,field,remove,focus,view,axis,press});
  });
}
