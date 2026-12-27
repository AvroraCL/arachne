// three-gpu-pathtracer's MeshDiff checks BufferAttribute versions. Two
// different attributes may have the same version, particularly after undo.
// In that case the tracer must also forget the old borrowed surface.
const channels=['position','normal','tangent','uv','uv1','uv2','uv3','color'];
export const attributeVersion=attr=>attr?.isInterleavedBufferAttribute?attr.data.version:attr?.version;

export function traceGeometryRevisions(surfaces){
  const seen=new WeakMap();
  let serial=0;
  return mesh=>{
    const {geometry}=mesh;
    let state=seen.get(mesh);
    if(!state||state.geometry!==geometry){
      state={geometry,attributes:[],versions:[],revision:0};
      seen.set(mesh,state);
    }
    let replaced=false,changed=false;
    for(let i=0;i<=channels.length;i++){
      const attr=i===channels.length?geometry.index:geometry.attributes[channels[i]];
      const version=attributeVersion(attr);
      if(state.attributes[i]!==attr){
        state.attributes[i]=attr;
        replaced=true;
      }
      if(state.versions[i]!==version){
        state.versions[i]=version;
        // MeshDiff only reads attr.version, which is absent on interleaved attributes.
        if(attr?.isInterleavedBufferAttribute)replaced=true;
        changed=true;
      }
    }
    if(replaced&&state.revision)surfaces.delete(mesh);
    if(changed||replaced||!state.revision)state.revision=++serial;
    return state.revision;
  };
}
