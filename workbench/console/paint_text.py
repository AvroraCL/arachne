"""Rasterize an editable UV text layer to an immutable transparent PNG."""
import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from paint_kernel import font_layout_kernel, text_effects_kernel, text_flow_kernel


def render_legacy_text(style, font_path, output):
    size = style['fontSize']
    font = ImageFont.truetype(str(font_path), size)
    font.set_variation_by_axes([style['weight']])
    options = dict(font=font, spacing=max(2, round(size*.18)), align=style['align'])
    text = style['content']
    measure = ImageDraw.Draw(Image.new('L', (1, 1)))
    left, top, right, bottom = measure.multiline_textbbox((0, 0), text, **options)
    left, top = math.floor(left), math.floor(top)
    right, bottom = math.ceil(right), math.ceil(bottom)
    padding = max(2, round(size*.025))
    width, height = right-left+2*padding, bottom-top+2*padding
    extra_x, extra_y = 0, 0
    if max(width,height)<41:
        extra_x, extra_y = (41-width)//2, (41-height)//2
        width, height = 41, 41
    if width>8192 or height>8192 or width*height>16_777_216:
        raise ValueError('文字超出贴图尺寸，请缩小字号或减少字符')
    image = Image.new('RGBA', (width, height))
    ImageDraw.Draw(image).multiline_text((extra_x+padding-left,extra_y+padding-top), text, fill=style['color'], **options)
    if image.getbbox() is None:
        raise ValueError('文字没有可用字形')
    image.save(output, 'PNG')
    return (extra_x+padding,extra_y+padding)


def text_layout(style, fallback_path, primary_path):
    size = style['fontSize']
    fallback = ImageFont.truetype(str(fallback_path), size)
    fallback.set_variation_by_axes([min(900, max(250, style['weight']))])
    if primary_path == fallback_path:
        primary, supported = fallback, None
    else:
        primary = ImageFont.truetype(str(primary_path), size)
        layout = font_layout_kernel()
        if layout is None:
            raise ValueError('读取工程字体需要重新构建 Rust 内核或更新桌面版')
        supported, axes = layout(primary_path, style['content'], style['weight'])
        if axes:
            primary.set_variation_by_axes(axes)

    private_font = primary_path.name.startswith('font-')
    ascent, descent = primary.getmetrics()
    if not private_font:
        fallback_ascent, fallback_descent = fallback.getmetrics()
        ascent, descent = max(ascent,fallback_ascent),max(descent,fallback_descent)
    leading = style.get('leading') or round(size*1.25)
    align = {'left':0, 'center':.5, 'right':1}[style['align']]
    flow = text_flow_kernel()
    if flow is None:
        raise ValueError('文字排版需要重新构建 Rust 内核或更新桌面版')
    return flow(style['content'],(primary,fallback),supported,style.get('box',{}),
                (ascent,descent),leading,style.get('tracking',0),private_font,align)


def render_text(style, fallback_path, output, primary_path=None):
    if not any(key in style for key in ('font','tracking','leading','box','effects')):
        return render_legacy_text(style, fallback_path, output)
    width,height,runs = text_layout(style, fallback_path, primary_path or fallback_path)
    effects = style.get('effects', {})
    outline,shadow = effects.get('outline'),effects.get('shadow')
    stroke = outline['width'] if outline else 0
    margin = stroke+2
    left,top,right,bottom = -margin,-margin,width+margin,height+margin
    for x,y,line,font in ([] if 'box' in style else runs):
        l,t,r,b = font.getbbox(line, anchor='ls', stroke_width=stroke)
        left,top,right,bottom = min(left, x+l-2),min(top, y+t-2),max(right, x+r+2),max(bottom, y+b+2)
    box = (0,0,width,height) if 'box' in style else None
    if shadow:
        blur = shadow['blur']*3
        left += min(0, shadow['x']-blur)
        right += max(0, shadow['x']+blur)
        top += min(0, shadow['y']-blur)
        bottom += max(0, shadow['y']+blur)
    left,top = math.floor(left),math.floor(top)
    width,height = max(41,math.ceil(right)-left),max(41,math.ceil(bottom)-top)
    if width>8192 or height>8192 or width*height>16_777_216:
        raise ValueError('文字超出贴图尺寸，请缩小字号、段落框或样式范围')
    size = (width,height)
    def draw_mask(stroke_width=0):
        bounds = (-stroke_width,-stroke_width,box[2]+stroke_width,box[3]+stroke_width) if box else (left,top,right,bottom)
        x0,y0,x1,y1 = map(math.ceil,bounds)
        tile = Image.new('L',(x1-x0,y1-y0))
        draw = ImageDraw.Draw(tile)
        for x,y,line,font in runs:
            if y-font.getmetrics()[0] >= y1:
                break
            draw.text((x-x0,y-y0),line,font=font,anchor='ls',fill=255,stroke_width=stroke_width,stroke_fill=255)
        mask = Image.new('L',size)
        mask.paste(tile,(x0-left,y0-top))
        return mask

    ink = draw_mask()
    bounds = ink.getbbox()
    if bounds is None:
        raise ValueError('文字没有可用字形')
    render = text_effects_kernel()
    if render is None:
        raise ValueError('生成文字样式需要重新构建 Rust 内核或更新桌面版')
    outline_mask = draw_mask(stroke).tobytes() if outline else None
    pixels = render(ink.tobytes(),outline_mask,size,bounds,style['color'],effects)
    # Use the existing PNG encoder so identical text keeps its asset digest.
    Image.frombuffer('RGBA',size,pixels,'raw','RGBA',0,1).save(output,'PNG')
    return (-left,-top)


if __name__=='__main__':
    try:
        style = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
        origin = render_text(style, Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]) if len(sys.argv)>4 else None)
        print(json.dumps(origin))
    except ValueError as error:
        print(str(error),file=sys.stderr)
        sys.exit(1)
