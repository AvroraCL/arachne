//! Identity and change markers for an already-open file.

use std::fs::File;
use std::io;

#[cfg(unix)]
pub(crate) type FileStamp = (u64, u64, u64, i64, i64, i64, i64);

#[cfg(unix)]
pub(crate) fn file_stamp(file: &File) -> io::Result<FileStamp> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok((
        metadata.dev(),
        metadata.ino(),
        metadata.len(),
        metadata.mtime(),
        metadata.mtime_nsec(),
        metadata.ctime(),
        metadata.ctime_nsec(),
    ))
}

#[cfg(windows)]
#[derive(Eq, PartialEq)]
pub(crate) struct FileStamp {
    identity: HandleInfo,
    changed: i64,
}

#[cfg(windows)]
#[derive(Eq, PartialEq)]
#[repr(C)]
struct HandleInfo {
    attributes: u32,
    created: [u32; 2],
    accessed: [u32; 2],
    written: [u32; 2],
    volume: u32,
    size: [u32; 2],
    links: u32,
    index: [u32; 2],
}

#[cfg(windows)]
pub(crate) fn file_stamp(file: &File) -> io::Result<FileStamp> {
    use std::mem::MaybeUninit;
    use std::os::windows::io::{AsRawHandle, RawHandle};
    #[repr(C)]
    struct BasicInfo {
        created: i64,
        accessed: i64,
        written: i64,
        changed: i64,
        attributes: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandle(file: RawHandle, info: *mut HandleInfo) -> i32;
        fn GetFileInformationByHandleEx(
            file: RawHandle,
            class: i32,
            info: *mut std::ffi::c_void,
            size: u32,
        ) -> i32;
    }
    let mut info = MaybeUninit::uninit();
    // This is BY_HANDLE_FILE_INFORMATION. A successful call fills its 13
    // DWORDs, including volume and index to detect replacement at a path.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut identity = unsafe { info.assume_init() };
    identity.accessed = [0; 2];
    let mut basic = MaybeUninit::<BasicInfo>::uninit();
    const FILE_BASIC_INFO_CLASS: i32 = 0;
    // FILE_BASIC_INFO supplies the metadata change time even if a tool restores
    // the previous modification timestamp after rewriting the file.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FILE_BASIC_INFO_CLASS,
            basic.as_mut_ptr().cast(),
            std::mem::size_of::<BasicInfo>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(FileStamp {
        identity,
        changed: unsafe { basic.assume_init() }.changed,
    })
}
