import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {test} from 'node:test';
import {paintToolsPath} from '../paint-tools.mjs';
import {pythonExecutable} from '../python-runtime.mjs';

test('embedded GLB textures seed editable maps with the right channels, alpha and source formats',{
  skip:existsSync(paintToolsPath())?false:'build the Rust workbench tools to verify GLB maps'
},()=>{
  execFileSync(pythonExecutable(),['-B','-c',String.raw`
import io,json,struct,subprocess,sys,tempfile
from pathlib import Path
from PIL import Image
from tests.glb_fixtures import write_glb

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
    for mode,fmt,options in [('RGBA','PNG',{}),('RGBA','WEBP',{'lossless':True}),('RGB','JPEG',{'progressive':True}),('CMYK','JPEG',{})]:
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

    file=root/'全部通道.glb'
    scene,data,_=model(root/'全通道数据.glb','PNG')
    scene['materials'][0]['normalTexture']['texCoord']=0
    write_glb(file,scene,data)
    result=run(file,allChannels=True)
    assert result.returncode==0,result.stderr
    assert json.loads(result.stdout)==['color','alpha','metallic','roughness','normal','ao','emission']
    assert sample('ao')==186 and sample('normal')[1]>210 and sample('emission')[1]<197

    scene['bufferViews'][2]['byteLength']=len(data)+100
    bad=root/'越界贴图.glb'
    write_glb(bad,scene,data)
    rejected=run(bad)
    assert rejected.returncode and '内嵌贴图数据越界' in rejected.stderr
`,paintToolsPath()],{cwd:new URL('..',import.meta.url),stdio:'pipe'});
});
