//! An owned worker has one direct child. Measure that executable, not
//! the lightweight supervisor. Missing samples (including exit) stay unknown.
#[cfg(target_os = "macos")]
pub(super) fn worker_rss(owner: u32) -> Option<u64> {
    let owner = i32::try_from(owner).ok()?;
    let mut pids = [0i32; 4];
    let mut task = std::mem::MaybeUninit::<libc::proc_taskinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_taskinfo>() as i32;
    // SAFETY: both buffers are sized in bytes. Only read the first returned
    // PID and a fully populated task record.
    unsafe {
        if libc::proc_listchildpids(
            owner,
            pids.as_mut_ptr().cast(),
            std::mem::size_of_val(&pids) as i32,
        ) <= 0
            || pids[0] <= 0
            || libc::proc_pidinfo(
                pids[0],
                libc::PROC_PIDTASKINFO,
                0,
                task.as_mut_ptr().cast(),
                size,
            ) != size
        {
            return None;
        }
        Some(task.assume_init().pti_resident_size)
    }
}

#[cfg(target_os = "linux")]
pub(super) fn worker_rss(owner: u32) -> Option<u64> {
    let children = std::fs::read_to_string(format!("/proc/{owner}/task/{owner}/children")).ok()?;
    let child: u32 = children.split_whitespace().next()?.parse().ok()?;
    let status = std::fs::read_to_string(format!("/proc/{child}/status")).ok()?;
    let value = status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))?;
    value
        .split_whitespace()
        .next()?
        .parse::<u64>()
        .ok()?
        .checked_mul(1024)
}

#[cfg(windows)]
pub(super) fn worker_rss(owner: u32) -> Option<u64> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };
    // SAFETY: pass initialized size fields, release each acquired handle
    // exactly once, and only use counters after a successful query.
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if list == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut item = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut ok = Process32FirstW(list, &mut item);
        while ok != 0 && item.th32ParentProcessID != owner {
            ok = Process32NextW(list, &mut item);
        }
        CloseHandle(list);
        if ok == 0 {
            return None;
        }
        let child = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, item.th32ProcessID);
        if child.is_null() {
            return None;
        }
        let size = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let mut info = PROCESS_MEMORY_COUNTERS {
            cb: size,
            ..Default::default()
        };
        let valid = K32GetProcessMemoryInfo(child, &mut info, size);
        CloseHandle(child);
        (valid != 0).then_some(info.WorkingSetSize as u64)
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub(super) fn worker_rss(_: u32) -> Option<u64> {
    None
}
