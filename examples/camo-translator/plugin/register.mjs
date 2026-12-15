// Loaded by the community distribution profile or an explicit source launcher.
import {modules} from '../../../workbench/console/plugins/bundled.mjs';
import {direct} from './aep.mjs';

modules.push({id:'camo',base:new URL('./',import.meta.url),
  direct,files:['agent.mjs','service.mjs','aep.json','aep.mjs','../bridge.py','../panel.py','../agent_bridge.py','../fbx_to_glb.py'],
  load:()=>import('./service.mjs'),agent:()=>import('./agent.mjs')});
