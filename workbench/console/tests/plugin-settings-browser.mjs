async function waitForPluginViewport(page,project,remaining){
  const viewport=page.locator('.editor-viewport[data-project-id="'+project+'"]:visible');
  const terminal=viewport.and(page.locator('[data-state="ready"],[data-state="error"]')).first();
  await terminal.waitFor({timeout:remaining()});
  if(await terminal.getAttribute('data-state',{timeout:remaining()})!=='ready')
    throw Error('模型载入失败');
}

// The settings button becomes enabled before the model has loaded. A cold
// M-01 import competes with the archive renderer on shared CI machines.
export async function openPluginProject(page,base,project,timeout=180000){
  const started=performance.now();
  const remaining=()=>Math.max(1,Math.ceil(timeout-(performance.now()-started)));
  let failure;
  const report=error=>{failure=error.message;};
  page.on('pageerror',report);
  try{
    await page.goto(base+'/paint.html?project='+encodeURIComponent(project),{
      waitUntil:'domcontentloaded',timeout:remaining()
    });
    await waitForPluginViewport(page,project,remaining);
    console.log('Plugin viewport ready in '+((performance.now()-started)/1000).toFixed(1)+'s');
  }catch(cause){
    const inspect=page.evaluate(()=>({
      status:document.querySelector('#status')?.textContent?.trim().slice(-300),
      viewports:Array.from(document.querySelectorAll('.editor-viewport'),el=>[el.dataset.projectId,el.dataset.state])
    })).catch(()=>null);
    // Diagnostics must also finish when the renderer is unresponsive.
    const detail=await Promise.race([inspect,new Promise(resolve=>setTimeout(resolve,2000).unref())]);
    throw new Error('插件视口未就绪 '+JSON.stringify({project,failure,...detail}),{cause});
  }finally{page.off('pageerror',report);}
}

// An extension can acknowledge a commit while the host is still rebuilding
// the updated viewport. Keep real pointer input and one budget for the edit.
export async function applyPluginPanel(page,frame,project,timeout=120000){
  const started=performance.now();
  const elapsed=()=>Math.round(performance.now()-started);
  const remaining=()=>Math.max(1,timeout-elapsed());
  const dialog=page.locator('.extension-dialog');
  const stages={};
  let step='apply';
  try{
    await frame.locator('#apply').click({timeout:remaining()});
    step='acknowledge';
    await frame.getByText(/已应用/).waitFor({timeout:remaining()});
    stages.applied=elapsed();
    step='viewport';
    await waitForPluginViewport(page,project,remaining);
    stages.ready=elapsed();
    step='close';
    await dialog.locator('header button').click({timeout:remaining()});
    step='detach';
    await dialog.waitFor({state:'detached',timeout:remaining()});
    stages.closed=elapsed();
    console.log('Plugin edit milestones (ms)',stages);
  }catch(cause){
    throw new Error('插件应用失败 '+JSON.stringify({project,step,elapsed:elapsed(),stages}),{cause});
  }
}

// Saving preferences and cover artwork can outlive the click. Do not stack
// the vehicle preview or start viewport input while settings is still modal.
export async function savePluginSettings(page){
  const dialog=page.locator('#settings-dialog');
  await dialog.locator('#save-settings').click();
  try{
    await dialog.waitFor({state:'hidden',timeout:30000});
  }catch(cause){
    const detail=await dialog.evaluate(el=>{
      const invalid=el.querySelector('input:invalid,select:invalid,textarea:invalid');
      return el.querySelector('#settings-error')?.textContent.trim()||
        invalid?.validationMessage||el.querySelector('#settings-save-state')?.textContent.trim();
    }).catch(()=>null);
    throw new Error('保存插件设置后对话框未关闭'+(detail?'，'+detail:''),{cause});
  }
}
