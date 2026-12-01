"""NumPy reference for the working-space transfer curves."""
import numpy as np

# Inverse OETF coefficients (a, b) from the packaged BT.709/BT.2020 ICC rTRC tags.
VIDEO_TRC = {'rec709':(0.909912109375,0.090087890625),
             'rec2020':(0.90966796875,0.09033203125)}
POWER_TRC = {'adobe-rgb':563/256,'dci-p3':2.6,'rec2020-g24':2.4,'rec709-g24':2.4}
GRAY_SPACES = {'gray-g22', 'gray-linear'}
LINEAR_RGB = {'linear','linear-srgb','linear-p3','linear-rec2020','linear-adobe-rgb','linear-prophoto-rgb','acescg','aces2065-1'}


def neutral_light(c):
    if np.ndim(c) and c.shape[-1] == 3:
        gray = c[...,0]*.2126 + c[...,1]*.7152 + c[...,2]*.0722
        return np.broadcast_to(gray[...,None],c.shape)
    return c


def reference_decode(c, space):
    if space in GRAY_SPACES:
        return neutral_light(np.maximum(c,0)**2.2 if space=='gray-g22' else c)
    if space in LINEAR_RGB:
        return c
    if space in POWER_TRC:
        return np.maximum(c,0)**POWER_TRC[space]
    if space in VIDEO_TRC:
        a,b = VIDEO_TRC[space]
        return np.where(c < .081, c/4.5, np.maximum(a*c+b,0)**(1/.45))
    if space == 'eci-rgb-v2':
        return np.where(c <= .08, c*(2700/24389), ((c+.16)/1.16)**3)
    if space == 'prophoto-rgb':
        return np.where(c < 1/32, c/16, np.maximum(c,0)**1.8)
    return np.where(c<=.04045,c/12.92,((c+.055)/1.055)**2.4)


def reference_encode(c, space):
    if space in GRAY_SPACES:
        gray=neutral_light(c)
        return np.maximum(gray,0)**(1/2.2) if space=='gray-g22' else gray
    if space in LINEAR_RGB:
        return c
    if space in POWER_TRC:
        return np.maximum(c,0)**(1/POWER_TRC[space])
    if space in VIDEO_TRC:
        a,b = VIDEO_TRC[space]
        return np.where(c < .018, c*4.5, (np.maximum(c,0)**.45-b)/a)
    if space == 'eci-rgb-v2':
        return np.where(c <= (6/29)**3, c*(24389/2700), 1.16*np.cbrt(c)-.16)
    if space == 'prophoto-rgb':
        return np.where(c < 1/512, c*16, np.maximum(c,0)**(1/1.8))
    return np.where(c<=.0031308,c*12.92,1.055*np.maximum(c,0)**(1/2.4)-.055)


def srgb_quantization_reference():
    from tests.python_reference.image_color_spaces import encode

    def quantize(linear):
        return np.rint(np.clip(encode(linear,'srgb'),0,1)*255).astype(np.uint8)

    # Search the actual float32 conversion boundaries. A discretized gamma
    # curve alone would round colors differently at bin edges.
    codes = quantize(np.arange(4097,dtype=np.float32)/4096)
    low = np.zeros(255,dtype=np.uint32)
    high = np.full_like(low,np.float32(1).view(np.uint32))
    desired = np.arange(1,256,dtype=np.uint8)
    while np.any(low<high):
        mid = (low+high)//2
        below = quantize(mid.view(np.float32))<desired
        low = np.where(below,mid+1,low)
        high = np.where(below,high,mid)
    boundaries = np.concatenate((low.view(np.float32),np.array([np.inf],dtype=np.float32)))
    return codes,boundaries
