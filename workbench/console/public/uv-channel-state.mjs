// Only non-paint channels need an override. The selected channel of one
// material must never become another material's default in a split editor.
export function uvChannelState(saved){
  const valid=set=>Number.isInteger(set)&&set>0&&set<8;
  const choices=new Map();
  let activeProject,initial=saved;
  function restore(project,stamp){
    if(activeProject===project)return;
    choices.clear();activeProject=project;
    if(!project||!initial)return;
    const prefix=JSON.stringify([project]).slice(0,-1)+',';
    const belongs=scope=>typeof scope==='string'&&scope.startsWith(prefix);
    if(stamp&&initial.stamp===stamp&&Array.isArray(initial.others)){
      for(const item of initial.others){
        if(Array.isArray(item)&&belongs(item[0])&&valid(item[1]))
          choices.set(item[0],{set:item[1]});
      }
    }
    // Older workspaces only stored the currently displayed texture.
    if(belongs(initial.scope)&&valid(initial.set))choices.set(initial.scope,{set:initial.set});
    initial=null;
  }
  return {
    read(project,scope,stamp){
      restore(project,stamp);
      const choice=choices.get(scope);
      return choice&&(!choice.missing||choice.stamp===stamp)?choice.set:0;
    },
    choose(scope,set){
      if(valid(set))choices.set(scope,{set});else choices.delete(scope);
    },
    loaded(scope,set,stamp){
      const previous=choices.get(scope);
      if(valid(set))choices.set(scope,{set,stamp});
      // Undo can remove a copy while the editor is looking at that material.
      // Restore it on redo only for the exact model where it was verified.
      else if(previous?.stamp&&previous.stamp!==stamp)previous.missing=true;
      else choices.delete(scope);
    },
    state(scope,set,stamp){
      const others=[];
      if(stamp)for(const [key,value] of choices)
        if(key!==scope&&!value.missing)others.push([key,value.set]);
      return {scope,set,...(others.length?{stamp,others}:{})};
    }
  };
}
