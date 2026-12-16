import {mountPluginButtons} from './plugin-buttons.mjs';
import {runCommand} from './plugin-commands.mjs';
import {viewportTextureRunner} from './texture-plugins.mjs';

// Crossing into a plugin moves focus only. Running a command always requires
// an explicit click, Enter or Space, never an arrow used to browse the tabs.
function navigate(event){
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  const buttons=[...event.currentTarget.querySelectorAll('[role=tab]:not([hidden],:disabled)')];
  const index=buttons.indexOf(event.target);
  if(index<0)return;
  const step=event.key==='ArrowDown'?1:-1;
  const next=event.key==='Home'?buttons[0]:event.key==='End'?buttons.at(-1):
    buttons[(index+step+buttons.length)%buttons.length];
  if(!event.target.dataset.pluginTab&&!next.dataset.pluginTab)return;
  event.preventDefault();event.stopPropagation();next.focus();
}

const vehicleTools=plugin=>plugin.kind==='aep'&&plugin.native_id==='wt-assets';
export function mountViewportPlugins({tabs,toggleExtra},{areaId,project,bridge,viewport,className=''}){
  const texture=viewportTextureRunner(project,bridge);
  tabs.addEventListener('keydown',navigate,true);
  const unmount=mountPluginButtons({
    points:['workspace.command','texture.export','blender.operator','aep.command'],
    add(button,plugin){
      if(vehicleTools(plugin))button.textContent='战雷涂装';
      button.id='viewport-'+areaId+'-tab-plugin-'+plugin.id;
      button.className=className;
      button.title=button.textContent;
      button.dataset.pluginTab=plugin.id;
      button.dataset.flow='viewport.plugin.'+plugin.id;
      button.setAttribute('role','tab');
      button.setAttribute('aria-selected','false');
      tabs.append(button);
    },
    async run(plugin,signal){
      if(plugin.point==='workspace.command')return runCommand(plugin,signal);
      if(plugin.point==='texture.export')return texture(plugin,signal);
      if(plugin.kind==='aep'){
        if(vehicleTools(plugin)){
          const page=toggleExtra(tabs.querySelector('[data-plugin-tab="'+CSS.escape(plugin.id)+'"]'),signal);
          if(!page)return;
          try{
            const {mountVehicleTools}=await import('./vehicle-tools.mjs');
            if(!page.signal.aborted)mountVehicleTools(page,project,bridge,viewport);
          }catch(e){if(!page.signal.aborted)page.body.textContent=e.message;}
          return;
        }
        return (await import('./extension-center.mjs')).openAep(plugin,signal);
      }
      const {openBlenderPlugin}=await import('./plugin-blender.mjs');
      signal.throwIfAborted();
      return openBlenderPlugin(plugin,{project,bridge,signal});
    }
  });
  return ()=>{tabs.removeEventListener('keydown',navigate,true);unmount();};
}
