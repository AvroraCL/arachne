import {applyCapacity} from './uv-selection-geometry.mjs';
import {capacityFields} from './studio-runtime.mjs';
import {loadPreferences,normalizeSettingsBundle,preferenceDefaults,preferenceKey,saveSettingsBundle} from './paint-preferences.mjs';

const machineKeys=['gpuBackend','diskMiB','ramMiB','cache','temp','copies','historyMiB','threads','cliOutput',
  'budgetMode','ramPercent','threadPercent','gpuPercent','tracePercent','gpuMiB','traceMiB',...capacityFields.map(f=>f.id)];
function mergePolicy(local,shared){
  const studio={...preferenceDefaults.studio,...local.studio};
  for(const key of machineKeys)studio[key]=shared.studio?.[key]??preferenceDefaults.studio[key];
  return {...local,historyLimit:shared.historyLimit,studio};
}
const endpoint='/api/desktop-settings';
export const policyRevisionKey='arachne-settings-revision';

// Startup reads and automatic migrations should fail fast. An explicit save
// may queue behind e.g. a 4K preview on the local project service.
const saveTimeoutMs=15000;
async function request(options,signal=AbortSignal.timeout(2000)){
  const response=await fetch(endpoint,{...options,signal});
  const result=await response.json();
  if(!response.ok)throw Object.assign(Error(result.error||'无法读取本机设置'),{status:response.status});
  return result;
}
const writeProfile=(revision,settings,signal)=>request({method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({revision,settings})},signal);

// The service owns the shared history and autosave policy. Other web preferences
// are local to the browser. Keep an older desktop profile's tool defaults for migration.
export async function connectPaintSettings(window,storage){
  const desktop=!!(window.arachneDesktop||window.webkit?.messageHandlers?.arachne);
  let profile=null;
  function bundle(prefs){return {version:2,preferences:prefs};}
  async function refresh(local,signal){
    const fetched=await request(undefined,signal);
    if(!profile||fetched.revision>=profile.revision)profile=fetched;
    const saved=profile.settings?.preferences;
    applyCapacity(saved?.studio);
    if(!saved){
      const clean=structuredClone(local);
      for(const {id} of capacityFields)clean.studio[id]=0;
      return bundle(clean);
    }
    const prefs=desktop?{...saved}:mergePolicy(local,saved);
    // Until the first save, keep a pre-percentage browser's custom GPU value.
    if(!desktop&&local.studio.gpuMiB!==preferenceDefaults.studio.gpuMiB){
      try{
        const old=JSON.parse(storage.getItem(preferenceKey))?.studio;
        if(old&&!old.budgetMode){
          prefs.studio.gpuMiB=local.studio.gpuMiB;
          prefs.studio.budgetMode='fixed';
        }
      }catch{}
    }
    prefs.autoSave=saved.autoSave??local.autoSave;
    return bundle(prefs);
  }
  async function save(input){
    const next=normalizeSettingsBundle(input);
    const signal=AbortSignal.timeout(saveTimeoutMs);
    if(!profile)await refresh(next.preferences,signal);
    const stored=profile.settings;
    const prefs=desktop?next.preferences:{...mergePolicy(stored?.preferences??preferenceDefaults,next.preferences),autoSave:next.preferences.autoSave};
    const before=desktop?null:storage.getItem(preferenceKey);
    if(!desktop)saveSettingsBundle(storage,next);
    try{
      if(JSON.stringify(prefs)!==JSON.stringify(stored?.preferences)){
        const payload=stored?.version===1?{...stored,preferences:prefs}:bundle(prefs);
        profile=await writeProfile(profile.revision,payload,signal);
        try{storage.setItem(policyRevisionKey,String(profile.revision));}catch{}
      }
    }catch(error){
      if(!desktop&&storage.getItem(preferenceKey)===JSON.stringify(next.preferences)){
        if(before===null)storage.removeItem(preferenceKey);else storage.setItem(preferenceKey,before);
      }
      throw error;
    }
    applyCapacity(profile.settings?.preferences?.studio);
    if(desktop)try{saveSettingsBundle(storage,next);}catch{}
    return next;
  }
  const local=structuredClone(loadPreferences(storage));
  // Browser-local leftovers must never authorize a higher limit on another machine.
  for(const {id} of capacityFields)local.studio[id]=0;
  let initial=bundle(local),legacyTools=null;
  try{
    initial=await refresh(local);
    const legacyPolicy=storage.getItem('arachne-project-autosave-v1');
    if(legacyPolicy&&!profile.settings?.preferences.autoSave){
      try{
        const base=profile.settings??bundle(desktop?local:preferenceDefaults);
        const migrated=normalizeSettingsBundle({...base,preferences:{...base.preferences,autoSave:JSON.parse(legacyPolicy)}});
        profile=await writeProfile(profile.revision,migrated);
        initial.preferences.autoSave=profile.settings.preferences.autoSave;
      }catch(error){
        if(error.status===409)initial=await refresh(local);
      }
    }
    if(desktop&&!profile.settings&&storage.getItem(preferenceKey)!==null){
      try{profile=await writeProfile(profile.revision,bundle(local));}
      catch(error){if(error.status===409)initial=await refresh(local);}
    }
    if(desktop&&profile.settings?.version===1){
      const old=profile.settings;
      legacyTools={brush:storage.getItem('arachne-paint-brush-v1')===null?old.brush:null,
        display:storage.getItem('arachne-paint-display')===null?old.display:null};
    }
  }catch{}
  return {desktop,initial,legacyTools,refresh,save};
}
