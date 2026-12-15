import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createBlenderAdapter} from '../plugins/blender/index.mjs';
import pinned from '../plugins/blender/catalog-win32-x64.json' with {type:'json'};

// Exact, reviewed Blender 3.2 module names. Do not turn this into a loop that imports every discovered plugin.
// Registration runs plugin Python. Use only against a trusted, unmodified distribution.
const approved=new Set((
  'add_camera_rigs add_curve_extra_objects add_curve_ivygen add_curve_sapling add_mesh_BoltFactory '+
  'add_mesh_discombobulator add_mesh_extra_objects add_mesh_geodesic_domes amaranth '+
  'animation_add_corrective_shape_key animation_animall ant_landscape archimesh bone_selection_sets '+
  'btrace camera_turnaround copy_global_transform curve_assign_shapekey curve_simplify curve_tools cycles '+
  'depsgraph_debug development_edit_operator development_icon_get development_iskeyfree greasepencil_tools '+
  'io_anim_bvh io_anim_camera io_anim_nuke_chan io_curve_svg io_export_dxf io_export_paper_model '+
  'io_export_pc2 io_import_BrushSet io_import_dxf io_import_images_as_planes io_import_palette io_mesh_atomic '+
  'io_mesh_ply io_mesh_stl io_mesh_uv_layout io_scene_fbx io_scene_gltf2 io_scene_obj io_scene_x3d io_shape_mdd '+
  'lighting_dynamic_sky lighting_tri_lights magic_uv materials_utils measureit mesh_auto_mirror mesh_bsurfaces '+
  'mesh_f2 mesh_inset mesh_looptools mesh_snap_utilities_line mesh_tiny_cad mesh_tissue mesh_tools '+
  'node_arrange node_presets node_wrangler object_boolean_tools object_carver object_collection_manager '+
  'object_color_rules object_edit_linked object_fracture_cell object_print3d_utils object_scatter object_skinify '+
  'paint_palette pose_library precision_drawing_tools real_snow render_copy_settings render_freestyle_svg '+
  'render_ui_animation_render rigify space_clip_editor_refine_solution space_view3d_3d_navigation '+
  'space_view3d_align_tools space_view3d_brush_menus space_view3d_copy_attributes space_view3d_math_vis '+
  'space_view3d_modifier_tools space_view3d_pie_menus space_view3d_spacebar_menu space_view3d_stored_views '+
  'sun_position system_blend_info system_property_chart'
).split(' '));
const skipped=new Map([
  ['blender_id','账户认证'],['io_coat3D','外部应用联动'],['materials_library_vx','初始化可能创建材质库文件'],
  ['power_sequencer','可能探测外部 FFmpeg'],['render_povray','外部渲染器集成'],
  ['system_demo_mode','自动切换工程'],['ui_translate','读取翻译配置或调用外部工具'],
  ['viewport_vr_preview','外部 XR 运行时']
]);
const executable=process.env.ARACHNE_BLENDER_TEST_BIN;
if(!executable)throw Error('Set ARACHNE_BLENDER_TEST_BIN to a trusted Blender 3.2 binary before running the inventory.');
const root=process.env.ARACHNE_BLENDER_TEST_TMP||os.tmpdir();
const dir=await fs.mkdtemp(path.join(root,'native-inventory-'));
const data=path.join(dir,'data');
try{
  const adapter=createBlenderAdapter({executable,data,timeoutMs:45000});
  const catalog=await adapter.discover(),rows=[];
  const seen=new Set(),suggestions={};
  if(process.env.ARACHNE_BLENDER_OPERATOR_INDEX&&
    (catalog.length!==pinned.length||catalog.some(p=>!pinned.some(k=>p.id===k.id&&p.hash===k.hash))))
    throw Error('Only the pinned distribution can supply offline suggestions');
  console.log('inventory',dir,'catalog',catalog.length);
  for(const {id,module,source,hash,name,category} of catalog){
    if(seen.has(id))throw Error('Duplicate plugin '+id);
    seen.add(id);
    const row={id,module,name,category,hash};
    rows.push(row);
    if(source!=='bundled'||!approved.has(module)||skipped.has(module)){
      row.status='skipped';
      row.message=skipped.get(module)||'未列入审查名单';
    }else{
      try{
        const result=await adapter.describe(id,{hash});
        row.version=result.blenderVersion;
        row.status=result.status;
        row.message=result.message;
        row.operators=result.operators.length;
        row.available=result.operators.filter(op=>op.supported).length;
        if(row.available)suggestions[id]={hash,operators:result.operators.filter(op=>op.supported)
          .map(({id,name})=>({id,name})).sort((a,b)=>a.id.localeCompare(b.id,'en'))};
      }catch(error){
        row.status=error.status===504?'timeout':error.status===409?'changed':'inspection-failed';
        row.message=error.message;
      }
    }
    console.log(JSON.stringify(row));
  }
  const counts={};
  for(const {status} of rows)counts[status]=(counts[status]||0)+1;
  const summary={discovered:rows.length,counts,
    withOperators:rows.filter(row=>row.operators>0).length,
    operators:rows.reduce((n,row)=>n+(row.operators||0),0),
    available:rows.reduce((n,row)=>n+(row.available||0),0)};
  console.log(JSON.stringify(summary));
  await fs.writeFile(path.join(dir,'inventory.json'),JSON.stringify({summary,rows},null,2));
  const output=process.env.ARACHNE_BLENDER_OPERATOR_INDEX;
  if(output){
    if(rows.some(row=>row.status!==pinned.find(p=>p.id===row.id).status||
      (row.available??0)!==pinned.find(p=>p.id===row.id).operators))throw Error('Operator totals changed');
    const entries=Object.entries(suggestions).map(([id,row])=>'  '+JSON.stringify(id)+': '+JSON.stringify(row));
    await fs.writeFile(output,'{\n'+entries.join(',\n')+'\n}\n',{flag:'wx'});
  }
}finally{
  if(process.env.ARACHNE_KEEP_TEST_DATA!=='1')await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
}
