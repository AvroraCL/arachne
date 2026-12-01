//! Own the private interactive Blender process for a single workbench session.

use super::{worker_command, OWNER_GONE, POLL};
use std::{
    ffi::OsString,
    fs,
    io::{self, BufRead, BufReader, BufWriter},
    path::{Path, PathBuf},
    process::{Child, ExitCode, Stdio},
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread,
};

struct SessionFolder(PathBuf);

impl Drop for SessionFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn publish_command(folder: &Path, command: &[u8]) -> io::Result<()> {
    let staged = folder.join("command.tmp");
    fs::write(&staged, command)?;
    fs::rename(staged, folder.join("command.json"))
}

fn read_command(input: &mut impl BufRead, command: &mut Vec<u8>) -> io::Result<bool> {
    // A partial line at pipe closure belongs to an abandoned request.
    input.read_until(b'\n', command)?;
    Ok(command.ends_with(b"\n"))
}

fn wait_session(
    folder: &Path,
    child: &mut Child,
    commands: &Receiver<io::Result<Option<Vec<u8>>>>,
) -> io::Result<ExitCode> {
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status
                .code()
                .and_then(|code| u8::try_from(code).ok())
                .map_or(ExitCode::FAILURE, ExitCode::from));
        }
        match commands.recv_timeout(POLL) {
            Ok(command) => {
                let Some(command) = command? else {
                    return Ok(ExitCode::from(OWNER_GONE));
                };
                publish_command(folder, &command)?;
            }
            Err(RecvTimeoutError::Disconnected) => return Ok(ExitCode::from(OWNER_GONE)),
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

pub(crate) fn run(
    executable: &OsString,
    arguments: &[OsString],
) -> Result<ExitCode, Box<dyn std::error::Error>> {
    let mut initial = Vec::new();
    if !read_command(&mut io::stdin().lock(), &mut initial)? {
        return Ok(ExitCode::from(OWNER_GONE));
    }
    let folder =
        std::env::temp_dir().join(format!("arachne-cycles-session-{}", uuid::Uuid::new_v4()));
    let mut directory = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        directory.mode(0o700);
    }
    directory.create(&folder)?;
    let folder = SessionFolder(folder);
    let profile = folder.0.join("config");
    fs::create_dir(&profile)?;
    publish_command(&folder.0, &initial)?;

    let mut child = worker_command(executable, arguments)
        .arg(&folder.0)
        .env("BLENDER_USER_CONFIG", profile)
        .stdout(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take().expect("Blender stdout is piped");

    let (submit, commands) = mpsc::sync_channel(1);
    let report = submit.clone();
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut command = Vec::new();
            match read_command(&mut input, &mut command) {
                Ok(true) => {
                    if submit.send(Ok(Some(command))).is_err() {
                        break;
                    }
                }
                result => {
                    let _ = submit.send(result.map(|_| None));
                    break;
                }
            }
        }
    });
    let workdir = folder.0.clone();
    let relay = thread::spawn(move || {
        if let Err(error) = arachne_paint::relay_cycles_session_events(
            &workdir,
            BufReader::new(stdout),
            BufWriter::new(io::stdout().lock()),
            io::stderr(),
        ) {
            let _ = report.send(Err(error));
        }
    });

    let status = wait_session(&folder.0, &mut child, &commands);
    drop(commands);
    if child.try_wait()?.is_none() {
        let _ = child.kill();
        child.wait()?;
    }
    relay.join().map_err(|_| "Cycles 视口输出进程异常结束")?;
    Ok(status?)
}
