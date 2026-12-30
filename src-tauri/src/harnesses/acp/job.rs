//! A private job owns the launcher and its descendants. Spawn suspended so even
//! a launcher that immediately forks cannot pass a pipe outside the job.
use anyhow::{anyhow, ensure, Result};
use std::{
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        process::{ChildExt, CommandExt},
    },
    process::{Child, Command},
    thread::JoinHandle,
    time::Duration,
};
use wait_timeout::ChildExt as _;

// Only the desktop host uses these kernel32 APIs. The job handle is unnamed
// and non-inheritable. Closing it terminates every process still in the job.
const CREATE_SUSPENDED: u32 = 0x00000004;
const CREATE_NO_WINDOW: u32 = 0x08000000;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x00002000;
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
const FAILED: &str = "Could not isolate the ACP process tree.";

#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    process_time: i64,
    job_time: i64,
    flags: u32,
    minimum_working_set: usize,
    maximum_working_set: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
#[derive(Default)]
struct ExtendedLimits {
    basic: BasicLimits,
    io_counters: [u64; 6],
    memory_limits_and_peaks: [usize; 4],
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateJobObjectW(attributes: *const (), name: *const u16) -> RawHandle;
    fn SetInformationJobObject(
        job: RawHandle,
        class: i32,
        info: *const ExtendedLimits,
        size: u32,
    ) -> i32;
    fn AssignProcessToJobObject(job: RawHandle, process: RawHandle) -> i32;
    fn ResumeThread(thread: RawHandle) -> u32;
    fn CancelSynchronousIo(thread: RawHandle) -> i32;
}

pub(super) fn spawn(command: &mut Command) -> Result<(Child, OwnedHandle)> {
    // SAFETY: null attributes and name create a new private job. Only a
    // successful call transfers a handle, which OwnedHandle closes once.
    let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    ensure!(!raw.is_null(), FAILED);
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut limits = ExtendedLimits::default();
    limits.basic.flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: limits matches JOBOBJECT_EXTENDED_LIMIT_INFORMATION and lives
    // through this synchronous call. The job owns raw throughout setup.
    let configured = unsafe {
        SetInformationJobObject(
            raw,
            JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
            &limits,
            size_of::<ExtendedLimits>() as u32,
        )
    };
    ensure!(configured != 0, FAILED);
    let mut child = command
        .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
        .spawn()
        .map_err(|_| anyhow!("Cannot start the trusted ACP executable."))?;
    // SAFETY: child owns both borrowed handles. Never resume on assignment
    // failure, including when a parent job prevents nested jobs.
    let started = unsafe {
        AssignProcessToJobObject(raw, child.as_raw_handle()) != 0
            && ResumeThread(child.main_thread_handle().as_raw_handle()) == 1
    };
    if !started {
        drop(job);
        let _ = child.kill();
        reap(&mut child)?;
        return Err(anyhow!(FAILED));
    }
    Ok((child, job))
}

pub(super) fn reap(child: &mut Child) -> Result<()> {
    ensure!(
        child
            .wait_timeout(Duration::from_secs(1))
            .is_ok_and(|status| status.is_some()),
        "ACP launcher did not stop."
    );
    Ok(())
}

pub(super) fn cancel_io(worker: &JoinHandle<()>) {
    // SAFETY: the live JoinHandle owns this thread handle. No pending I/O
    // is normal when the peer already closed its pipes.
    unsafe {
        CancelSynchronousIo(worker.as_raw_handle());
    }
}
