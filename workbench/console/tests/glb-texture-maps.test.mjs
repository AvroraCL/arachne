import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {test} from 'node:test';
import {paintToolsPath} from '../paint-tools.mjs';
import {pythonExecutable} from './python-runtime.mjs';

test('embedded GLB textures seed editable maps with the right channels, alpha and source formats',{
  skip:existsSync(paintToolsPath())?false:'build the Rust workbench tools to verify GLB maps'
},()=>{
  execFileSync(pythonExecutable(),['-B','-c',String.raw`
import hashlib,io,json,struct,subprocess,sys,tempfile
from pathlib import Path
from PIL import Image
from tests.glb_fixtures import append_texture,png_bytes,read_glb,write_glb

name='材质 "原色"'
points=struct.pack('<9f',0,0,0,1,0,0,0,1,0)
uv=struct.pack('<6f',0,0,1,0,0,1)

def model(path,encoding,mode='RGBA',**options):
    image=Image.new('RGBA',(5,3),(117,197,55,173)).convert(mode)
    dst=io.BytesIO()
    image.save(dst,format=encoding,**options)
    binary=points+uv+dst.getvalue()
    scene=dict(asset={'version':'2.0'},scenes=[{'nodes':[0]}],nodes=[{'mesh':0}],
        meshes=[{'primitives':[{'attributes':{'POSITION':0,'TEXCOORD_0':1},'material':0}]}],
        buffers=[{'byteLength':len(binary)}],bufferViews=[
            {'buffer':0,'byteLength':len(points)},
            {'buffer':0,'byteOffset':len(points),'byteLength':len(uv)},
            {'buffer':0,'byteOffset':len(points)+len(uv),'byteLength':len(dst.getvalue())}],
        accessors=[{'bufferView':0,'componentType':5126,'type':'VEC3','count':3},
                   {'bufferView':1,'componentType':5126,'type':'VEC2','count':3}],
        images=[{'bufferView':2}],textures=[
            {'extensions':{'EXT_texture_webp':{'source':0}}} if encoding=='WEBP' else {'source':0}],
        materials=[dict(name=name,alphaMode='BLEND',pbrMetallicRoughness=dict(
            baseColorTexture={'index':0},metallicRoughnessTexture={'index':0},roughnessFactor=.5),
            normalTexture={'index':0,'texCoord':1},occlusionTexture={'index':0,'strength':.5},
            emissiveFactor=[.5,.5,.5],emissiveTexture={'index':0})])
    write_glb(path,scene,binary)
    return scene,binary,Image.open(io.BytesIO(dst.getvalue())).convert('RGBA').getpixel((2,1))

with tempfile.TemporaryDirectory() as temp:
    root=Path(temp)
    config=root/'选择的材质.json'
    out=root/'PNG 输出'
    def run(file,**options):
        config.write_text(json.dumps(dict(input=str(file),out=str(out),name=name,**options)),encoding='utf8')
        return subprocess.run([sys.argv[1],'glb-maps',config],capture_output=True,encoding='utf8')
    def sample(channel):
        with Image.open(out/(channel+'.png')) as im:
            assert im.size==(5,3)
            return im.getpixel((2,1))
    # Identity PNGs stream in scanline order, with paletted input expanded first.
    formats=[(mode,'PNG',{}) for mode in ('RGBA','RGB','L','LA','P')]
    formats.extend([('RGBA','WEBP',{'lossless':True}),('RGB','JPEG',{'progressive':True}),('L','JPEG',{}),('CMYK','JPEG',{})])
    for mode,fmt,options in formats:
        file=root/(mode+' '+fmt+'.glb')
        scene,data,expected=model(file,fmt,mode,**options)
        result=run(file)
        assert result.returncode==0,result.stderr
        assert json.loads(result.stdout)==['color','alpha','metallic','roughness']
        assert sample('color')==expected[:3],(mode,fmt,sample('color'),expected)
        assert sample('alpha')==expected[3]
        assert sample('metallic')==expected[2]
        assert sample('roughness')==round(expected[1]*.5)
        result=run(file,overrides={'roughness':1,'metallic':0,'color':'#000000'})
        assert result.returncode==0,result.stderr
        assert sample('color')==(0,0,0) and sample('metallic')==0 and sample('roughness')==expected[1]
        rejected=run(file,allChannels=True)
        assert rejected.returncode and 'TEXCOORD_0' in rejected.stderr

    # A WebP-capable importer and the GLB channel merge must use the same source.
    file=root/'WebP 与备用图.glb'
    scene,data,expected=model(root/'原图.glb','WEBP',lossless=True)
    scene['extensionsUsed']=['EXT_texture_webp']
    scene['images'][0]['mimeType']='image/webp'
    scene['materials'][0].pop('normalTexture')
    data=bytearray(data)
    append_texture(scene,data,png_bytes(Image.new('RGBA',(5,3),(20,30,40,50))),'备用图')
    scene['textures'][0]['source']=scene['textures'].pop()['source']
    write_glb(file,scene,data)
    result=run(file)
    assert result.returncode==0,result.stderr
    assert sample('color')==expected[:3],sample('color')
    assert sample('alpha')==expected[3]
    assert sample('metallic')==expected[2]

    scene['textures'][0].pop('source')
    scene['extensionsRequired']=scene['extensionsUsed']
    file=root/'仅WebP.glb'
    write_glb(file,scene,data)
    rough=root/'rough.png'
    Image.new('L',(4096,4096),64).save(rough)
    def checked(path):
        return dict(file=str(path),sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    delivered=root/'保留金属度.glb'
    config.write_text(json.dumps(dict(model=dict(**checked(file),uvSha256=''),revision=1,
        material=name,maps=dict(roughness=checked(rough)),activeChannels=['roughness'],out=str(delivered))))
    result=subprocess.run([sys.argv[1],'paint-glb',config],capture_output=True,encoding='utf8')
    assert result.returncode==0,result.stderr
    exported,_=read_glb(delivered.read_bytes())
    pbr=exported['materials'][0]['pbrMetallicRoughness']
    assert abs(pbr['roughnessFactor']-64/255)<1e-6
    assert abs(pbr['metallicFactor']-expected[2]/255)<1e-6

    # Only the effective UV0 sampler authorizes painting across tile boundaries.
    scene,data,_=model(root/'双UV原图.glb','PNG')
    scene['images'][0]['mimeType']='image/png'
    scene['extensionsUsed']=['KHR_texture_transform']
    scene['meshes'][0]['primitives'][0]['attributes']['TEXCOORD_1']=2
    scene['bufferViews'].append(dict(buffer=0,byteOffset=len(points)+len(uv),byteLength=len(uv)))
    scene['accessors'].append(dict(scene['accessors'][1],bufferView=3))
    scene['bufferViews'][2]['byteOffset']+=len(uv)
    data=points+struct.pack('<6f',0,0,2,0,0,1)+data[len(points):]
    pbr=scene['materials'][0]['pbrMetallicRoughness']
    pbr.pop('metallicRoughnessTexture')
    for effective in (1,0):
        pbr['baseColorTexture'].update(texCoord=1-effective,
            extensions={'KHR_texture_transform':{'texCoord':effective}})
        file=root/f'双UV{effective}.glb'
        folder=root/f'双UV{effective}'
        folder.mkdir()
        write_glb(file,scene,data)
        config.write_text(json.dumps(dict(input=str(file),out=str(folder))),encoding='utf8')
        result=subprocess.run([sys.argv[1],'glb-register',config],capture_output=True,encoding='utf8')
        if effective==0:
            assert result.returncode==0,result.stderr
        else:
            assert result.returncode and 'UV 超出' in result.stderr

    file=root/'全部通道.glb'
    scene,data,_=model(root/'全通道数据.glb','PNG')
    scene['materials'][0]['normalTexture']['texCoord']=0
    write_glb(file,scene,data)
    result=run(file,allChannels=True)
    assert result.returncode==0,result.stderr
    channels=['color','alpha','metallic','roughness','normal','ao','emission']
    assert json.loads(result.stdout)==channels
    assert sample('ao')==186 and sample('normal')[1]>210 and sample('emission')[1]<197

    registered=root/'登记',root/'素材'
    registered[0].mkdir()
    config.write_text(json.dumps(dict(input=str(file),out=str(registered[0]),
        textureImport={'out':str(registered[1]),'layerId':'source-maps'})),encoding='utf8')
    result=subprocess.run([sys.argv[1],'glb-register',config],capture_output=True,encoding='utf8')
    assert result.returncode==0,result.stderr
    paint=json.loads(result.stdout)
    assert paint['layer']['id']=='source-maps'
    assert paint['layer']['name']=='源材质贴图'
    assert set(paint['layer']['maps'])==set(channels)
    assert set(paint['layer']['channels'])==set(channels)
    for channel in channels:
        asset=paint['assets'][paint['layer']['maps'][channel]]
        expected=(out/(channel+'.png')).read_bytes()
        assert asset['id']==asset['sha256']==hashlib.sha256(expected).hexdigest()
        assert (asset['width'],asset['height'])==(5,3)
        assert (registered[1]/asset['file']).read_bytes()==expected
    metadata=json.loads((registered[0]/'metadata.json').read_bytes())
    assert metadata['importedMaps']==channels
    assert metadata['uv_before']==metadata['uv_after']

    slot_maps=root/'纹理集'
    config.write_text(json.dumps(dict(input=str(registered[0]/'model.glb'),out=str(slot_maps),
        slots=[{'name':name,'layerId':'slot-source-maps'}])),encoding='utf8')
    result=subprocess.run([sys.argv[1],'glb-slot-maps',config],capture_output=True,encoding='utf8')
    assert result.returncode==0,result.stderr
    slot=json.loads(result.stdout)[name]
    layer=slot['paint']['layer']
    assert set(layer['maps'])==set(channels)
    assert set(layer['channels'])==set(channels)
    assert layer['id']=='slot-source-maps'
    for channel,id in layer['maps'].items():
        expected=(out/(channel+'.png')).read_bytes()
        asset=slot['paint']['assets'][id]
        assert id==hashlib.sha256(expected).hexdigest()
        assert (slot_maps/str(slot['directory'])/asset['file']).read_bytes()==expected

    scene['bufferViews'][2]['byteLength']=len(data)+100
    bad=root/'越界贴图.glb'
    write_glb(bad,scene,data)
    rejected=run(bad)
    assert rejected.returncode and '内嵌贴图数据越界' in rejected.stderr
`,paintToolsPath()],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
});
