// Opcodes are emitted by gpu_fields::pack only after Field::compile.
@group(0) @binding(0) var<storage,read> code:array<vec4u>;
@group(0) @binding(1) var<storage,read> rows:array<f32>;
@group(0) @binding(2) var<storage,read> constants:array<u32>;
@group(0) @binding(3) var<storage,read_write> result:array<f32>;

fn noise(p:vec3f,seed:u32)->f32{
    let cell=bitcast<vec3u>(vec3i(floor(p)));
    let v=fract(p);
    let s=v*v*(3.-2.*v);
    var sum=0.;
    for(var corner=0u;corner<8u;corner++){
        var h=seed^0xa37f216du;
        var w=1.;
        for(var i=0u;i<3u;i++){
            let bit=(corner>>i)&1u;
            w*=select(1.-s[i],s[i],bit==1u);
            h=(h^(cell[i]+bit))*0x85ebca6bu;
            h^=h>>13u;
        }
        h*=0xc2b2ae35u;
        sum+=w*f32(h^(h>>16u))/4294967295.;
    }
    return sum;
}
@compute @workgroup_size(128)
fn fields(@builtin(global_invocation_id) id:vec3u){
    if(id.x>=arrayLength(&result)){return;}
    var r:array<vec3f,32>;
    let row=id.x*9u;
    for(var i=0u;i<arrayLength(&code);i++){
        let op=code[i];
        let a=op.y;
        let b=op.z;
        var x=vec3f(0);
        switch op.x{
            case 0u:{x=vec3f(bitcast<f32>(a));}
            case 1u:{x=vec3f(rows[row+a]);}
            case 2u:{x=vec3f(r[a].x+r[b].x);}
            case 3u:{x=vec3f(r[a].x-r[b].x);}
            case 4u:{x=vec3f(r[a].x*r[b].x);}
            case 5u:{if(r[b].x!=0.){x=vec3f(r[a].x/r[b].x);}}
            case 6u:{x=vec3f(min(r[a].x,r[b].x));}
            case 7u:{x=vec3f(max(r[a].x,r[b].x));}
            case 8u:{
                let low=bitcast<f32>(constants[b]);
                let high=bitcast<f32>(constants[b+1u]);
                let start=bitcast<f32>(constants[b+2u]);
                let end=bitcast<f32>(constants[b+3u]);
                var f=(r[a].x-low)/(high-low);
                if(op.w!=0u){f=clamp(f,0.,1.);}
                x=vec3f(start+(end-start)*f);
            }
            case 9u:{x=bitcast<vec3f>(op.yzw);}
            case 10u:{x=vec3f(rows[row+a],rows[row+a+1u],rows[row+a+2u]);}
            case 11u:{x=vec3f(rows[row+6u],rows[row+7u],0);}
            case 12u:{x=r[a]+r[b];}
            case 13u:{x=r[a]-r[b];}
            case 14u:{x=r[a]*r[b];}
            case 15u:{x=cross(r[a],r[b]);}
            case 16u:{x=vec3f(dot(r[a],r[b]));}
            case 17u:{if(length(r[a])>0.){x=normalize(r[a]);}}
            case 18u:{if(b==3u){x=vec3f(length(r[a]));}else{x=vec3f(r[a][b]);}}
            case 19u:{x=vec3f(noise(r[a]*bitcast<f32>(b),op.w));}
            default:{return;}
        }
        if(any((bitcast<vec3u>(x)&vec3u(0x7f800000u))==vec3u(0x7f800000u))){
            result[id.x]=bitcast<f32>(0x7fc00000u);
            return;
        }
        r[i]=x;
    }
    result[id.x]=r[arrayLength(&code)-1u].x;
}
