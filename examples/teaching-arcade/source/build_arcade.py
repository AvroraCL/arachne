#!/usr/bin/env python3
"""Actual native CLI construction of a retro mini arcade from empty design."""
import argparse,hashlib,json,shutil,struct,subprocess,time,zipfile,os
from pathlib import Path
parser=argparse.ArgumentParser()
parser.add_argument('--cli',type=Path,required=True)
parser.add_argument('--output',type=Path,required=True)
a=parser.parse_args(); cli=a.cli.resolve(); out=a.output.resolve();out.mkdir(exist_ok=True,parents=True)
src=out/'arcade.json'; rows=[]; ops=[]; start=time.monotonic()
mats={'Petrol':('#205B63',.1,.46),'Navy':('#132B3B',.12,.55),'Cream':('#E9D8AC',0,.55),'Glass':('#142D39',.1,.17),'Mint':('#66E4CC',.1,.35),'Coral':('#F56D4F',.08,.42),'Silver':('#B8C7CD',.75,.28)}
def part(name,shape,size,position,mat,rotation=None,bevel=None):
    color,metallic,roughness=mats[mat]
    d=dict(name=name,shape=shape,size=size,position=position,material=dict(name=mat,color=color,metallic=metallic,roughness=roughness))
    if rotation:d['rotation']=rotation
    if bevel:d['bevel']=bevel
    return d
def run(*argv,record=True):
    argv=['--json',*map(str,argv)]; t=time.monotonic(); p=subprocess.run([str(cli),*argv],cwd=out,text=True,capture_output=True)
    if p.returncode: raise RuntimeError(f'{argv}: {p.stderr} {p.stdout}')
    receipt=json.loads(p.stdout); r=dict(argv=argv,receipt=receipt,reply=receipt,wallSeconds=round(time.monotonic()-t,4))
    if record:ops.append(r)
    return r
def batch(label,parts):
    file=out/f'{label}.parts.json'; file.write_text(json.dumps(parts,indent=2)+'\n')
    run('part','add','--file',src.name,'--from',file.name)
def stage(title,kind,active=[],source=[],cue=''):
    idx=len(rows); base=f'{idx:02d}'; snapshot=out/f'{base}.json';shutil.copyfile(src,snapshot)
    doc=json.loads(snapshot.read_text()); rec=dict(index=idx,title=title,caption=title,kind=kind,active=active,source=source,commands=list(ops),partCount=len(doc['parts']),revision=doc['revision'],designFile=snapshot.name,archive=None,arcd=None,glb=None,cue=cue)
    ops.clear()
    if doc['parts']:
        arc=out/f'{base}.arcd'; rec['save']=run('project','save','--file',src.name,'--output',arc.name,record=False)
        with zipfile.ZipFile(arc) as z:
            members=[n for n in z.namelist() if n.endswith('/model.glb') or n=='model.glb']; model=next((n for n in members if n.startswith('registration/')),members[0]);glb=z.read(model)
        assert glb[:4]==b'glTF'
        l,k=struct.unpack_from('<II',glb,12); assert k==0x4e4f534a; g=json.loads(glb[20:20+l]); assert len(g['nodes'])==rec['partCount']
        f=out/f'{base}.glb';f.write_bytes(glb);h=hashlib.sha256(glb).hexdigest()
        rec.update(archive=arc.name,arcd=arc.name,glb=f.name,sha256=h,glbSha256=h,assetMember=model,triangles=sum(g['accessors'][p['indices']]['count']//3 for n in g['nodes'] if 'mesh' in n for p in g['meshes'][n['mesh']]['primitives']))
    rows.append(rec)
    temp=out/'trajectory.tmp';temp.write_text(json.dumps(dict(title='PIXEL ARCADE · 迷你街机',coordinateFrame='Y-up metres; front +Z; world XYZ rotations in degrees',stages=rows),ensure_ascii=False,indent=2)+'\n'); temp.replace(out/'trajectory.json')
    print(idx,rec['partCount'],title,flush=True)
    return rec
def add(label,title,parts,cue=''):
    batch(label,parts);stage(title,'add',[p['name'] for p in parts],cue=cue)
run('project','create','--file',src.name,'--name','PIXEL ARCADE')
stage('新建空白工程','empty')
add('shell-seed','添加机身立方体',[part('LowerShell','cube',[.5,.5,.5],[0,.25,0],'Petrol')],'立方体')
run('part','transform','--file',src.name,'--name','LowerShell','--size','.58,.64,.50','--position','0,.40,0')
stage('拉高并加宽机身','transform',['LowerShell'],['LowerShell'],'尺寸 580 × 640 × 500 mm')
add('base','底座与投币面板',[part('Plinth','cube',[.62,.08,.56],[0,.04,0],'Navy',bevel=.008),part('CoinPanel','cube',[.44,.38,.025],[0,.33,.259],'Cream',bevel=.003)])
add('upper-back','上半机身向后倾斜',[part('ScreenBack','cube',[.58,.62,.30],[0,1.018743,-.099508],'Petrol',[-9,0,0],.006)])
rot=[-9,0,0]; r=[12,0,0]
add('screen-frame','装配边框和内凹屏幕',[part('FrameL','cube',[.06,.62,.11],[-.26,1.047683,.083215],'Cream',rot,.003),part('FrameR','cube',[.06,.62,.11],[.26,1.047683,.083215],'Cream',rot,.003),part('FrameTop','cube',[.46,.072,.11],[0,1.318310,.040352],'Cream',rot,.003),part('FrameBottom','cube',[.46,.072,.11],[0,.777056,.126078],'Cream',rot,.003),part('Screen','cube',[.45,.47,.018],[0,1.042677,.051609],'Glass',rot)])
add('deck','添加操作台毛坯',[part('ControlDeck','cube',[.63,.075,.40],[0,.76,.22],'Cream',bevel=.006)])
run('part','transform','--file',src.name,'--name','ControlDeck','--rotation','12,0,0')
stage('操作台倾斜 12°','transform',['ControlDeck'],['ControlDeck'],'绕 X 轴 12°')
add('marquee','顶端灯箱',[part('Marquee','cube',[.63,.15,.36],[0,1.393037,-.133478],'Navy',rot,.006),part('MarqueeFace','cube',[.57,.11,.015],[0,1.422289856,.051219470],'Mint',rot,.002)])
add('joystick','组装摇杆',[part('JoyFoot','cylinder',[.11,.025,.11],[-.19,.796934,.296347],'Navy',r),part('JoyShaft','cylinder',[.028,.085,.028],[-.19,.844863,.306535],'Silver',r),part('JoyBall','sphere',[.072,.072,.072],[-.19,.897683,.317762],'Coral')])
add('button-seed','放置第一枚按键',[part('ButtonCoral1','cylinder',[.065,.023,.065],[.012,.804811,.244860],'Coral',r)])
# Native part source does not expose duplication; explicitly use independent adds for row.
add('button-row','按相同尺寸和 93 mm 间距添加其余按键',[part(f'ButtonCoral{i}','cylinder',[.065,.023,.065],[x,.804811,.244860],'Coral',r) for i,x in [(2,.105),(3,.198)]], '添加两个圆柱；X 方向等距 93 mm')
add('button-row2','第二排薄荷色按键',[part(f'ButtonMint{i}','cylinder',[.065,.023,.065],[x,.784643,.339740],'Mint',r) for i,x in [(1,.012),(2,.105),(3,.198)]])
pix=[([0,1.143088,.046336],[.035,.036,.002]),([0,1.104569,.052437],[.109,.036,.002]),([0,1.066049,.058538],[.183,.036,.002]),([0,1.027529,.064639],[.257,.036,.002]),([-.076,.989009,.070740],[.072,.036,.002]),([.076,.989009,.070740],[.072,.036,.002])]
add('pixels','屏幕像素图标',[part(f'Pixel{i}','cube',s,[p[0],p[1]-.000156434,p[2]-.000987688],'Mint',rot) for i,(p,s) in enumerate(pix,1)])
add('details','投币装饰与侧边色带',[part('TicketReceiver','cube',[.23,.065,.018],[0,.41,.275],'Navy',bevel=.002),part('TicketSlot','cube',[.13,.009,.004],[0,.41,.285],'Silver'),part('SideStripeL','cube',[.009,.024,.35],[-.292,.31,0],'Coral'),part('SideStripeR','cube',[.009,.024,.35],[.292,.31,0],'Coral')])
last=rows[-1]; reopen=run('part','list','--archive',last['archive'],record=False)
assert len(reopen['receipt']['parts'])==last['partCount']
(out/'verification.json').write_text(json.dumps(dict(reopened=reopen,elapsedSeconds=time.monotonic()-start,stages=len(rows)),ensure_ascii=False,indent=2)+'\n')
print('PASS',flush=True)

def logo_parts():
    import math
    glyphs=['10001 11011 10101 10101 10001 10001 10001','01110 10001 10001 01110 10001 10001 01110','10010 10010 10010 11111 00010 00010 00010']
    outparts=[]; pitch=.014; angle=math.radians(-9)
    def shape(name,x,y,w,h,mat='Navy'):
        dz=.0085
        return part(name,'cube',[w,h,.003],[x,1.422289856+y*math.cos(angle)-dz*math.sin(angle),.051219470+y*math.sin(angle)+dz*math.cos(angle)],mat,[-9,0,0])
    for g,bitmap in enumerate(glyphs):
        for iy,row in enumerate(bitmap.split()):
            x=0
            while x<5:
                if row[x]=='0':x+=1;continue
                j=x
                while j<5 and row[j]=='1':j+=1
                outparts.append(shape(f'Logo{g+1}_R{iy+1}_{x+1}',(g*6+(x+j-1)/2-8)*pitch,(3-iy)*pitch,(j-x)*pitch,.0134))
                x=j
    for side in (-1,1):
        for i,y in enumerate([-.017,.017]):
            outparts.append(shape(f'LogoAccent{side}_{i}',side*.203,y,.093,.008,'Navy'))
    return outparts
def append_logo():
    add('marquee-logo','灯箱像素字样 M84',logo_parts(),'M84：原生字形分段装配')
    last=rows[-1]; reopen=run('part','list','--archive',last['archive'],record=False)
    assert len(reopen['receipt']['parts'])==last['partCount']
    (out/'verification.json').write_text(json.dumps(dict(reopened=reopen,elapsedSeconds=time.monotonic()-start,stages=len(rows)),ensure_ascii=False,indent=2)+'\n')
append_logo()
