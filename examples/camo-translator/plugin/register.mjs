// Only loaded by the Camo launcher. No registration on a normal server start.
import {modules} from '../../../workbench/console/plugins/bundled.mjs';

modules.push({id:'camo',base:new URL('./',import.meta.url),
  files:['agent.mjs','service.mjs','../bridge.py','../panel.py','../agent_bridge.py','../fbx_to_glb.py'],
  load:()=>import('./service.mjs'),agent:()=>import('./agent.mjs')});
