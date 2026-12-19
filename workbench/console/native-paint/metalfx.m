// Narrow ARC bridge. Buffers are shared on Apple silicon, except for the
// private MetalFX output, which is copied to a reusable readback buffer.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <MetalFX/MetalFX.h>

API_AVAILABLE(macos(13.0))
@interface ArachneFX : NSObject {
@public
    id<MTLCommandQueue> queue;
    id<MTLFXTemporalScaler> scaler;
    id<MTLTexture> color, depth, motion, output, mask;
    id<MTLBuffer> readback, staging;
    NSUInteger w,h,ow,oh,stride;
}
@end
@implementation ArachneFX
@end

static id<MTLTexture> texture(id<MTLDevice> device, NSUInteger width, NSUInteger height,
                              MTLPixelFormat format, MTLTextureUsage usage, BOOL shared) {
    MTLTextureDescriptor *d=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:format width:width height:height mipmapped:NO];
    d.usage=usage;
    d.storageMode=shared?MTLStorageModeShared:MTLStorageModePrivate;
    return [device newTextureWithDescriptor:d];
}

void *fx_create(uint32_t w,uint32_t h,uint32_t ow,uint32_t oh) {
    @autoreleasepool {
        if (@available(macOS 13.0,*)) {
            id<MTLDevice> device=MTLCreateSystemDefaultDevice();
            if (!device || !device.hasUnifiedMemory || ![MTLFXTemporalScalerDescriptor supportsDevice:device]) return NULL;
            MTLFXTemporalScalerDescriptor *d=[MTLFXTemporalScalerDescriptor new];
            d.inputWidth=w; d.inputHeight=h; d.outputWidth=ow; d.outputHeight=oh;
            d.colorTextureFormat=MTLPixelFormatRGBA16Float;
            d.outputTextureFormat=MTLPixelFormatRGBA16Float;
            d.motionTextureFormat=MTLPixelFormatRG16Float;
            d.depthTextureFormat=MTLPixelFormatR32Float;
            if (@available(macOS 14.4,*)) {
                d.reactiveMaskTextureEnabled=YES;
                d.reactiveMaskTextureFormat=MTLPixelFormatR8Unorm;
            }
            ArachneFX *f=[ArachneFX new];
            f->w=w; f->h=h; f->ow=ow; f->oh=oh; f->stride=(ow*8+255)&~255u;
            f->queue=[device newCommandQueue];
            id<MTLFXTemporalScaler> s=[d newTemporalScalerWithDevice:device];
            if (!s || !f->queue) return NULL;
            f->scaler=s;
            f->color=texture(device,w,h,d.colorTextureFormat,s.colorTextureUsage,YES);
            f->depth=texture(device,w,h,d.depthTextureFormat,s.depthTextureUsage,YES);
            f->motion=texture(device,w,h,d.motionTextureFormat,s.motionTextureUsage,YES);
            f->output=texture(device,ow,oh,d.outputTextureFormat,s.outputTextureUsage,NO);
            f->readback=[device newBufferWithLength:f->stride*oh options:MTLResourceStorageModeShared];
            f->staging=[device newBufferWithLength:(NSUInteger)w*h*17 options:MTLResourceStorageModeShared];
            if (!f->color || !f->depth || !f->motion || !f->output || !f->readback || !f->staging) return NULL;
            if (@available(macOS 14.4,*)) {
                f->mask=texture(device,w,h,d.reactiveMaskTextureFormat,MTLTextureUsageShaderRead,YES);
                if (!f->mask) return NULL;
            }
            return (__bridge_retained void *)f;
        }
        return NULL;
    }
}

bool fx_frame(void *handle,const float *rgba,const float *guide,float x,float y,bool reset,uint8_t *result) {
    @autoreleasepool {
        if (@available(macOS 13.0,*)) {
            ArachneFX *f=(__bridge ArachneFX *)handle;
            NSUInteger n=f->w*f->h;
            __fp16 *rgb=f->staging.contents,*mv=rgb+4*n;
            float *z=(float *)(mv+2*n);
            uint8_t *mask=(uint8_t *)(z+n);
            for (NSUInteger i=0;i<n;i++) {
                for (int c=0;c<3;c++) rgb[4*i+c]=fminf(65504,fmaxf(0,rgba[4*i+c]));
                rgb[4*i+3]=1;
                mv[i*2]=guide[i*4]; mv[i*2+1]=guide[i*4+1];
                z[i]=guide[i*4+2]; mask[i]=guide[i*4+3]*255;
            }
            MTLRegion region=MTLRegionMake2D(0,0,f->w,f->h);
            [f->color replaceRegion:region mipmapLevel:0 withBytes:rgb bytesPerRow:f->w*8];
            [f->motion replaceRegion:region mipmapLevel:0 withBytes:mv bytesPerRow:f->w*4];
            [f->depth replaceRegion:region mipmapLevel:0 withBytes:z bytesPerRow:f->w*4];
            id<MTLFXTemporalScaler> s=f->scaler;
            s.colorTexture=f->color; s.depthTexture=f->depth; s.motionTexture=f->motion; s.outputTexture=f->output;
            if (@available(macOS 14.4,*)) {
                [f->mask replaceRegion:region mipmapLevel:0 withBytes:mask bytesPerRow:f->w];
                s.reactiveMaskTexture=f->mask;
            }
            s.motionVectorScaleX=1; s.motionVectorScaleY=1; s.depthReversed=YES;
            s.reset=reset; s.jitterOffsetX=x; s.jitterOffsetY=y; s.preExposure=1;
            id<MTLCommandBuffer> cb=[f->queue commandBuffer];
            [s encodeToCommandBuffer:cb];
            id<MTLBlitCommandEncoder> blit=[cb blitCommandEncoder];
            [blit copyFromTexture:f->output sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
                sourceSize:MTLSizeMake(f->ow,f->oh,1) toBuffer:f->readback destinationOffset:0
                destinationBytesPerRow:f->stride destinationBytesPerImage:f->stride*f->oh];
            [blit endEncoding]; [cb commit]; [cb waitUntilCompleted];
            if (cb.status!=MTLCommandBufferStatusCompleted) return false;
            for (NSUInteger row=0;row<f->oh;row++)
                memcpy(result+row*f->ow*8,(uint8_t *)f->readback.contents+row*f->stride,f->ow*8);
            return true;
        }
        return false;
    }
}
void fx_close(void *handle) {
    if (handle) CFRelease(handle);
}
