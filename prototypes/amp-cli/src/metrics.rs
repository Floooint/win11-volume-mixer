//! 本进程的 CPU 时间与内存，用于回答“空闲和播放时的占用”。

use windows::Win32::Foundation::FILETIME;
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};

/// 累计 CPU 时间（内核 + 用户），单位秒。
pub fn cpu_seconds() -> f64 {
    let (mut created, mut exited, mut kernel, mut user) = Default::default();
    let ok = unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    }
    .is_ok();
    if ok {
        seconds(&kernel) + seconds(&user)
    } else {
        0.0
    }
}

/// 工作集，单位 MB。
pub fn working_set_mb() -> f64 {
    let mut memory = PROCESS_MEMORY_COUNTERS::default();
    let ok = unsafe {
        GetProcessMemoryInfo(
            GetCurrentProcess(),
            &mut memory,
            size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
        )
    }
    .is_ok();
    if ok {
        memory.WorkingSetSize as f64 / 1024.0 / 1024.0
    } else {
        0.0
    }
}

/// FILETIME 以 100 纳秒为单位。
fn seconds(time: &FILETIME) -> f64 {
    let ticks = (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime);
    ticks as f64 / 10_000_000.0
}
