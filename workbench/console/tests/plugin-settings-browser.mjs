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
