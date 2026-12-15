// Only loaded by the Camo launcher. No registration on a normal server start.
import {modules} from '../../../workbench/console/plugins/bundled.mjs';

modules.push({id:'camo',base:new URL('./',import.meta.url),load:()=>import('./service.mjs')});
