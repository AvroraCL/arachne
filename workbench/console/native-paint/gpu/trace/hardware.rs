//! Triangle order is identical to the shader material buffer. No unsafe
//! device addresses or instance buffers come from the model.
use super::*;

pub(super) fn build(gpu: &Worker, tris: &[scene::Triangle]) -> Result<wgpu::Tlas> {
    let device = &gpu.device;
    if tris.len() > device.limits().max_blas_primitive_count as usize {
        return Err("scene exceeds device ray query limits".into());
    }
    let mut points = Vec::<[f32; 3]>::with_capacity(tris.len() * 3);
    for tri in tris {
        for v in &tri[..3] {
            points.push([v[0], v[1], v[2]]);
        }
    }
    let vertices = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Preview positions"),
        contents: bytemuck::cast_slice(&points),
        usage: Usage::BLAS_INPUT,
    });
    let size = wgpu::BlasTriangleGeometrySizeDescriptor {
        vertex_format: wgpu::VertexFormat::Float32x3,
        vertex_count: points.len() as u32,
        index_count: None,
        index_format: None,
        flags: wgpu::AccelerationStructureGeometryFlags::OPAQUE,
    };
    let flags = wgpu::AccelerationStructureFlags::PREFER_FAST_TRACE;
    let update_mode = wgpu::AccelerationStructureUpdateMode::Build;
    let blas = device.create_blas(
        &wgpu::CreateBlasDescriptor {
            label: None,
            flags,
            update_mode,
        },
        wgpu::BlasGeometrySizeDescriptors::Triangles {
            descriptors: vec![size.clone()],
        },
    );
    let mut tlas = device.create_tlas(&wgpu::CreateTlasDescriptor {
        label: None,
        flags,
        update_mode,
        max_instances: 1,
    });
    tlas[0] = Some(wgpu::TlasInstance::new(
        &blas,
        [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0.],
        0,
        255,
    ));
    let entry = wgpu::BlasBuildEntry {
        blas: &blas,
        geometry: wgpu::BlasGeometries::TriangleGeometries(vec![wgpu::BlasTriangleGeometry {
            size: &size,
            vertex_buffer: &vertices,
            first_vertex: 0,
            vertex_stride: 12,
            index_buffer: None,
            first_index: None,
            transform_buffer: None,
            transform_buffer_offset: None,
        }]),
    };
    let mut encoder = device.create_command_encoder(&Default::default());
    encoder.build_acceleration_structures([&entry], [&tlas]);
    gpu.queue.submit([encoder.finish()]);
    Ok(tlas)
}
