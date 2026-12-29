//! File access beneath an owned directory. Look up children relative to a
//! directory FD without following links. Special files never reach a reader.
//! rustix borrows directory descriptors and returns owned file descriptors.
use rustix::fs::{self as rustix_fs, AtFlags, Mode, OFlags};
use std::ffi::{CString, OsStr};
use std::fs::{self, File};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};

pub(super) const SIDECARS: [&str; 3] = ["zelith.db-wal", "zelith.db-shm", "zelith.db-journal"];

#[cfg(test)]
thread_local! {
    pub(super) static FAIL_NEXT_PARENT_SYNC: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

fn sync_entry(fd: &File, parent: &File) -> io::Result<()> {
    fd.sync_all()?;
    #[cfg(test)]
    if FAIL_NEXT_PARENT_SYNC.replace(false) {
        return Err(io::Error::other("injected parent sync failure"));
    }
    parent.sync_all()
}

#[derive(Debug)]
pub(super) struct Dir {
    fd: File,
    path: PathBuf,
    repair_permissions: bool,
}

fn name(value: &OsStr) -> io::Result<CString> {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes == b"." || bytes == b".." || bytes.contains(&b'/') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid child name",
        ));
    }
    CString::new(bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid child name"))
}

fn owned(file: &File, directory: bool) -> io::Result<fs::Metadata> {
    let meta = file.metadata()?;
    // The same FD is used for checking and reading, including FIFO rejection.
    if meta.uid() != rustix::process::geteuid().as_raw()
        || (directory && !meta.is_dir())
        || (!directory && (!meta.is_file() || meta.nlink() != 1))
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "unsafe file ownership or type",
        ));
    }
    Ok(meta)
}

impl Dir {
    /// Open an existing root without creating or syncing directory entries.
    pub(super) fn existing_root(path: &Path) -> io::Result<Self> {
        Self::open_root(path, false, true)
    }

    pub(super) fn read_only_root(path: &Path) -> io::Result<Self> {
        Self::open_root(path, false, false)
    }

    pub(super) fn root(path: &Path) -> io::Result<Self> {
        Self::open_root(path, true, true)
    }

    fn open_root(path: &Path, create: bool, repair_permissions: bool) -> io::Result<Self> {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .ok_or(io::ErrorKind::InvalidInput)?;
        let base = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        // Existing ancestors may contain platform links (e.g. /var on macOS).
        // Make each missing ancestor durable before creating its child.
        let (fd, parent) = match parent.canonicalize() {
            Ok(path) => (File::open(&path)?, path),
            Err(e) if create && e.kind() == io::ErrorKind::NotFound => {
                let dir = Self::root(parent)?;
                (dir.fd, dir.path)
            }
            Err(e) => return Err(e),
        };
        Self::at(&fd, &parent, base, create, false, repair_permissions)
    }

    fn at(
        parent: &File,
        path: &Path,
        child: &OsStr,
        create: bool,
        exclusive: bool,
        repair_permissions: bool,
    ) -> io::Result<Self> {
        let name = name(child)?;
        if create
            && let Err(error) = rustix_fs::mkdirat(parent, &name, Mode::from_raw_mode(0o700))
            && (exclusive || error != rustix::io::Errno::EXIST)
        {
            return Err(error.into());
        }
        let fd = File::from(rustix_fs::openat(
            parent,
            &name,
            OFlags::RDONLY
                | OFlags::DIRECTORY
                | OFlags::NOFOLLOW
                | OFlags::CLOEXEC
                | OFlags::NONBLOCK,
            Mode::empty(),
        )?);
        let meta = owned(&fd, true)?;
        let needs_repair = meta.mode() & 0o7777 != 0o700;
        if needs_repair && !repair_permissions {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        if needs_repair {
            fd.set_permissions(fs::Permissions::from_mode(0o700))?;
        }
        if create {
            // Sync every link in the path before exposing a usable child. This
            // also covers an existing entry left by an earlier failed sync.
            sync_entry(&fd, parent)?;
        }
        Ok(Self {
            fd,
            path: path.join(child),
            repair_permissions,
        })
    }

    pub(super) fn child(&self, child: &str, create: bool) -> io::Result<Self> {
        Self::at(
            &self.fd,
            &self.path,
            OsStr::new(child),
            create,
            false,
            self.repair_permissions,
        )
    }
    pub(super) fn create_child(&self, child: &str) -> io::Result<Self> {
        Self::at(
            &self.fd,
            &self.path,
            OsStr::new(child),
            true,
            true,
            self.repair_permissions,
        )
    }
    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    /// SQLite opens by path. Refuse a replacement, even another private directory.
    pub(super) fn check_path(&self) -> io::Result<()> {
        let held = owned(&self.fd, true)?;
        let named = fs::symlink_metadata(&self.path)?;
        if (held.dev(), held.ino()) != (named.dev(), named.ino()) || held.mode() & 0o7777 != 0o700 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(())
    }

    pub(super) fn sync(&self) -> io::Result<()> {
        self.fd.sync_all()
    }

    pub(super) fn file(&self, child: &str, create: bool) -> io::Result<File> {
        self.open_file(child, create, true)
    }
    pub(super) fn artifact(&self, child: &str) -> io::Result<File> {
        self.open_file(child, false, false)
    }
    fn open_file(&self, child: &str, create: bool, private: bool) -> io::Result<File> {
        let child = name(OsStr::new(child))?;
        let flags = OFlags::NOFOLLOW
            | OFlags::CLOEXEC
            | OFlags::NONBLOCK
            | if create {
                OFlags::RDWR | OFlags::CREATE | OFlags::EXCL
            } else {
                OFlags::RDONLY
            };
        let file = File::from(rustix_fs::openat(
            &self.fd,
            &child,
            flags,
            Mode::from_raw_mode(0o600),
        )?);
        let meta = owned(&file, false)?;
        // Do not change permissions on existing artifacts. Refuse unsafe files.
        if private && meta.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "unsafe file permissions",
            ));
        }
        Ok(file)
    }

    fn stat(&self, child: &str) -> io::Result<Option<rustix_fs::Stat>> {
        let child = name(OsStr::new(child))?;
        match rustix_fs::statat(&self.fd, &child, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => Ok(Some(stat)),
            Err(rustix::io::Errno::NOENT) => Ok(None),
            Err(error) => Err(io::Error::from(error)),
        }
    }

    pub(super) fn exists(&self, child: &str) -> io::Result<bool> {
        Ok(self.stat(child)?.is_some())
    }

    /// Check the database or a sidecar without opening it. Closing a separate
    /// file descriptor can release another SQLite connection's POSIX locks.
    pub(super) fn database_file(&self, child: &str) -> io::Result<Option<u64>> {
        let stat = self.stat(child)?;
        self.check_database_file(child, stat)
    }

    fn check_database_file(
        &self,
        child: &str,
        stat: Option<rustix_fs::Stat>,
    ) -> io::Result<Option<u64>> {
        // SQLite can unlink a sidecar during statat. Check the name again
        // once, validating any replacement exactly like the original.
        let stat = match stat {
            Some(s) if s.st_nlink == 0 && SIDECARS.contains(&child) => self.stat(child)?,
            other => other,
        };
        let Some(stat) = stat else {
            return Ok(None);
        };
        if stat.st_uid != rustix::process::geteuid().as_raw()
            || !rustix_fs::FileType::from_raw_mode(stat.st_mode).is_file()
            || stat.st_nlink != 1
            || stat.st_mode & 0o400 == 0
            || stat.st_mode & 0o077 != 0
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let len = u64::try_from(stat.st_size).map_err(|_| io::ErrorKind::InvalidData)?;
        Ok(Some(len))
    }

    pub(super) fn rename(&self, from: &str, to: &str) -> io::Result<()> {
        rustix_fs::renameat(
            &self.fd,
            name(OsStr::new(from))?,
            &self.fd,
            name(OsStr::new(to))?,
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Fixture {
        root: PathBuf,
        dir: Dir,
    }

    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("zelith-securefs-{}", uuid::Uuid::new_v4()));
            let dir = Dir::root(&root).unwrap();
            Self { root, dir }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn only_writers_create_missing_ancestors() {
        let fixture = Fixture::new();
        let parent = fixture.root.join("missing");
        let root = parent.join("data");
        assert!(Dir::existing_root(&root).is_err());
        assert!(!parent.exists());
        let created = Dir::root(&root).unwrap();
        assert_eq!(Dir::existing_root(&root).unwrap().path(), created.path());
    }

    #[test]
    fn unlinked_sidecar_requires_a_fresh_check_of_its_name() -> io::Result<()> {
        let f = Fixture::new();
        let name = "zelith.db-shm";
        let file = f.dir.file(name, true)?;
        fs::remove_file(f.root.join(name))?;
        let stale = rustix_fs::fstat(&file)?;
        assert_eq!(stale.st_nlink, 0);
        assert_eq!(f.dir.check_database_file(name, Some(stale))?, None);
        symlink("missing", f.root.join(name))?;
        let error = f.dir.check_database_file(name, Some(stale)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        Ok(())
    }

    #[test]
    fn database_files_must_be_private_and_readable() -> io::Result<()> {
        let fixture = Fixture::new();
        assert_eq!(fixture.dir.database_file("db")?, None);
        let db = fixture.dir.file("db", true)?;
        db.set_len(42)?;
        assert_eq!(fixture.dir.database_file("db")?, Some(42));
        db.set_permissions(fs::Permissions::from_mode(0o640))?;
        assert!(fixture.dir.database_file("db").is_err());
        db.set_permissions(fs::Permissions::from_mode(0o200))?;
        assert!(fixture.dir.database_file("db").is_err());
        Ok(())
    }

    #[test]
    fn rejects_symlinked_directory_and_file_and_detects_dangling_link() {
        let fixture = Fixture::new();
        fs::create_dir(fixture.root.join("real-dir")).unwrap();
        fs::write(fixture.root.join("secret"), b"secret").unwrap();
        symlink("real-dir", fixture.root.join("linked-dir")).unwrap();
        symlink("secret", fixture.root.join("linked-file")).unwrap();
        symlink("missing", fixture.root.join("dangling")).unwrap();

        assert!(fixture.dir.child("linked-dir", false).is_err());
        assert!(Dir::existing_root(&fixture.root.join("linked-dir")).is_err());
        assert!(fixture.dir.artifact("linked-file").is_err());
        assert!(fixture.dir.exists("dangling").unwrap());
        assert!(fixture.dir.database_file("dangling").is_err());
        assert!(!fixture.dir.exists("missing").unwrap());
    }

    #[test]
    fn rejects_paths_where_a_single_child_name_is_required() {
        let fixture = Fixture::new();
        let nested = fixture.dir.child("nested", true).unwrap();
        fixture.dir.child("sibling", true).unwrap();
        nested.file("file", true).unwrap();

        assert_eq!(
            nested.child("../sibling", false).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        assert_eq!(
            fixture.dir.file("nested/file", false).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
    }

    #[test]
    fn rejects_hard_links() {
        let fixture = Fixture::new();
        drop(fixture.dir.file("artifact", true).unwrap());
        fs::hard_link(fixture.root.join("artifact"), fixture.root.join("alias")).unwrap();

        assert_eq!(
            fixture.dir.artifact("artifact").unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        assert_eq!(
            fixture.dir.artifact("alias").unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
        assert_eq!(
            fixture.dir.database_file("artifact").unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
    }

    #[test]
    fn rejects_fifo_files() {
        let fixture = Fixture::new();
        assert!(
            std::process::Command::new("mkfifo")
                .arg(fixture.root.join("pipe"))
                .status()
                .unwrap()
                .success()
        );
        assert!(fixture.dir.file("pipe", false).is_err());
        assert!(fixture.dir.database_file("pipe").is_err());
    }
}
