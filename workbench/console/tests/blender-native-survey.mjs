import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {createBlenderAdapter} from '../plugins/blender/index.mjs';

// An explicit, reproducible Blender 3.2 sample. No external directories, ZIPs or automatic execution of the catalog.
const extended=[
  ['add_curve_ivygen','curve.ivy_gen'],
  ['animation_add_corrective_shape_key','object.add_corrective_pose_shape_fast'],
  ['curve_simplify','curve.simplify',{keepShort:true}],
  ['curve_tools','curvetools.operatorloftcurves'],
  ['lighting_dynamic_sky','sky.dyn'],
  ['lighting_tri_lights','object.trilighting'],
  ['materials_utils','view3d.materialutilities_assign_material_object',{new_material:true}],
  ['mesh_bsurfaces','mesh.surfsk_add_modifiers'],
  ['object_skinify','object.skinify_rig'],
  ['real_snow','snow.create'],
  ['space_view3d_align_tools','object.align_location_all'],
  ['space_view3d_modifier_tools','object.apply_all_modifiers'],
  ['amaranth','mesh.make_symmetric'],
  ['animation_animall','anim.insert_keyframe_animall'],
  ['bone_selection_sets','pose.selection_set_add_and_assign'],
  ['btrace','object.btconvertcurve'],
  ['camera_turnaround','object.rotate_around'],
  ['curve_assign_shapekey','object.assign_shape_keys'],
  ['cycles','cycles.use_shading_nodes'],
  ['measureit','measureit.addsegment',{}, {vertices:[0,1]}],
  ['object_collection_manager','view3d.add_collection'],
  ['object_color_rules','object.color_rules_add'],
  ['pose_library','poselib.create_pose_asset'],
  ['precision_drawing_tools','pdt.wave_generator'],
  ['space_view3d_copy_attributes','object.copy_obj_vis_loc'],
  ['space_view3d_pie_menus','object.pivotobottom'],
  ['space_view3d_spacebar_menu','view3d.display_wire_all'],
  ['space_view3d_stored_views','cameraselector.add_camera_marker']
];
const examples=process.argv.includes('--extended')?extended:[
  ['mesh_looptools','mesh.looptools_circle',{custom_radius:true,radius:2}],
  ['add_mesh_extra_objects','mesh.primitive_star_add',{points:7}],
  ['magic_uv','uv.muv_uvw_box_map',{size:2,assign_uvmap:true}],
  ['object_boolean_tools','object.booltool_auto_difference'],
  ['rigify','object.armature_human_metarig_add'],
  ['node_wrangler','node.nw_align_nodes',{margin:90}],
  ['node_arrange','node.na_align_nodes'],
  ['mesh_tiny_cad','tinycad.circlecenter',{}, {scene:'ring',vertices:[0,2,4]}],
  ['mesh_f2'],
  ['mesh_auto_mirror','object.automirror'],
  ['mesh_tools','mesh.vertex_chamfer'],
  ['mesh_inset','mesh.insetstraightskeleton',{inset_amount:0.1},{scene:'ring'}],
  ['object_print3d_utils','mesh.print3d_info_volume'],
  ['add_mesh_boltfactory','mesh.bolt_add'],
  ['add_mesh_geodesic_domes','mesh.generate_geodesic_dome'],
  ['ant_landscape','mesh.landscape_add',{subdivision_x:32,subdivision_y:32}],
  ['archimesh','mesh.archimesh_stairs'],
  ['add_curve_extra_objects','curve.spirals'],
  ['add_curve_sapling','curve.tree_add'],
  ['add_camera_rigs','object.build_camera_rig'],
  ['mesh_tissue','object.dual_mesh'],
  ['object_fracture_cell','object.add_fracture_cell_objects'],
  ['add_mesh_discombobulator','discombobulate.ops'],
  ['io_scene_fbx','export_scene.fbx']
];

function checkSample(row){
  if(['mesh_f2','mesh_auto_mirror','object_skinify'].includes(row.module)){
    assert.equal(row.status,'ui-only',row.module);
    assert.equal(row.available,0,row.module);
    return;
  }
  assert.ok(row.finished&&!row.error,row.module+' '+(row.error||row.message||''));
  assert.ok(row.files.includes('result.blend'),row.module);
  if(row.module==='object_print3d_utils'){
    assert.equal(row.changed,false);
    assert.match(row.report[0],/8\.0/);
  }else if(row.module==='io_scene_fbx')assert.ok(row.files.includes('result.fbx'));
  else assert.equal(row.changed,true,row.module);
  const field={
    animation_animall:'keyframes',animation_add_corrective_shape_key:'shapeKeys',
    bone_selection_sets:'selectionSets',btrace:'curves',camera_turnaround:'keyframes',
    curve_assign_shapekey:'shapeKeys',curve_tools:'faces',cycles:'nodes',
    lighting_dynamic_sky:'worldNodes',lighting_tri_lights:'lights',materials_utils:'materialSlots',
    measureit:'measurements',mesh_bsurfaces:'modifiers',object_collection_manager:'collections',
    object_color_rules:'colorRules',pose_library:'poseAssets',precision_drawing_tools:'vertices',
    space_view3d_spacebar_menu:'wireframeObjects',space_view3d_stored_views:'markers'
  }[row.module];
  if(field)assert.ok(row.after[field]>row.before[field],row.module+' '+field);
}

const executable=process.env.ARACHNE_BLENDER_TEST_BIN;
if(!executable)throw Error('Set ARACHNE_BLENDER_TEST_BIN to a trusted Blender 3.2 binary before running the survey.');
const root=process.env.ARACHNE_BLENDER_TEST_TMP||os.tmpdir();
const dir=await fs.mkdtemp(path.join(root,'native-survey-'));
const data=path.join(dir,'data');
const adapter=createBlenderAdapter({executable,data,timeoutMs:45000});
const catalog=await adapter.discover(),rows=[];
console.log('survey',dir,'catalog',catalog.length);
try{
  for(const [module,operator,params,context] of examples){
    const plugin=catalog.find(item=>item.id==='blender.'+module);
    const row={module,operator};
    rows.push(row);
    if(!plugin){
      row.status='missing';
      continue;
    }
    try{
      const {id,hash}=plugin;
      const info=await adapter.describe(id,{hash});
      row.version=info.blenderVersion;
      row.status=info.status;
      row.operators=info.operators.length;
      row.available=info.operators.filter(item=>item.supported).length;
      const item=info.operators.find(item=>item.id===operator);
      if(item?.supported){
        const output=path.join(dir,module);
        await fs.mkdir(output);
        const result=await adapter.run({id,hash,operator,params,context,output});
        Object.assign(row,{finished:true,changed:result.changed,files:result.files,
          before:result.before,after:result.after,report:result.report});
        for(const file of result.files){
          const contents=await fs.readFile(path.join(output,file));
          const prefix=file.endsWith('.glb')?'glTF':file.endsWith('.fbx')?'Kaydara FBX Binary':'BLENDER';
          if(!contents.toString('ascii',0,prefix.length).startsWith(prefix))
            throw Error('Incorrect artifact header');
        }
      }else row.message=item?.reason||info.message;
    }catch(error){
      row.error=error.message;
    }
    console.log(JSON.stringify(row));
  }
  console.log(JSON.stringify({
    sample:rows.length,registered:rows.filter(r=>['ready','ui-only','restricted'].includes(r.status)).length,
    withOperators:rows.filter(r=>r.operators>0).length,ready:rows.filter(r=>r.available>0).length,
    finished:rows.filter(r=>r.finished&&!r.error).length,changed:rows.filter(r=>r.changed&&!r.error).length
  }));
  await fs.writeFile(path.join(dir,'survey.json'),JSON.stringify(rows,null,2));
  if(process.argv.includes('--check'))rows.forEach(checkSample);
}finally{
  if(process.env.ARACHNE_KEEP_TEST_DATA!=='1')await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
}
