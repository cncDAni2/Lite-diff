"""Módosító git műveletek a LiteDiffhez: visszaállítás, commit, push, statisztika."""
from __future__ import annotations

import os
import re
import subprocess
import time

from litediff.gitops import CREATE_NO_WINDOW, GitError, git_env, run_git, status_full


def _in_index(repo: str, path: str) -> bool:
    out = run_git(repo, "ls-files", "--", path, check=False)
    return bool(out.strip())


def _restore_from_head(repo: str, *paths: str) -> None:
    run_git(repo, "restore", "--source=HEAD", "--staged", "--worktree", "--", *paths)


def _remove(repo: str, path: str) -> None:
    if _in_index(repo, path):
        run_git(repo, "rm", "-f", "--quiet", "--", path)
    else:
        full = os.path.join(repo, path)
        if os.path.isfile(full):
            os.remove(full)


def revert(repo: str, path: str, status: str, orig_path: str | None) -> None:
    """A fájlt visszaállítja a HEAD állapotára (új fájlnál törli)."""
    if status == "new":
        _remove(repo, path)
    elif status == "renamed" and orig_path:
        _restore_from_head(repo, orig_path)
        _remove(repo, path)
    else:
        _restore_from_head(repo, path)


def rename(repo: str, path: str, new_name: str) -> str:
    """A munkakönyvtárban átnevezi a fájlt (ugyanabban a mappában, mint a fájlkezelő); az új relatív útvonal."""
    new_name = new_name.strip()
    if not new_name or new_name in (".", "..") or re.search(r'[\\/:*?"<>|]', new_name):
        raise GitError(f"Érvénytelen fájlnév: {new_name or '(üres)'}")
    folder = os.path.dirname(path)
    new_path = f"{folder}/{new_name}" if folder else new_name
    src, dst = os.path.join(repo, path), os.path.join(repo, new_path)
    if not os.path.isfile(src):
        raise GitError(f"A fájl nem létezik: {path}")
    # kis- és nagybetű cseréje Windowson ugyanaz a fájl, azt engedjük
    if os.path.exists(dst) and os.path.normcase(os.path.abspath(src)) != os.path.normcase(os.path.abspath(dst)):
        raise GitError(f"Már van ilyen nevű fájl: {new_name}")
    os.rename(src, dst)
    return new_path


def stats(repo: str) -> dict:
    """+/− sorok a HEAD-hez képest (a nem követett fájlok sorai is), és a pusholandó commitok száma."""
    added = deleted = 0
    out = run_git(repo, "diff", "HEAD", "--numstat", check=False).decode("utf-8", "replace")
    for line in out.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
            added += int(parts[0])
            deleted += int(parts[1])
    untracked = run_git(repo, "ls-files", "--others", "--exclude-standard", "-z", check=False).decode("utf-8", "replace")
    for rel in filter(None, untracked.split("\0")):
        try:
            with open(os.path.join(repo, rel), "rb") as f:
                data = f.read(2_000_000)
            if b"\0" not in data[:8000]:
                added += data.count(b"\n") + (0 if data.endswith(b"\n") or not data else 1)
        except OSError:
            pass
    upstream = run_git(repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}", check=False).decode().strip()
    ahead = behind = None
    if upstream:
        counts = run_git(repo, "rev-list", "--left-right", "--count", "@{u}...HEAD", check=False).decode().split()
        if len(counts) == 2:
            behind, ahead = int(counts[0]), int(counts[1])
    return {"added": added, "deleted": deleted, "upstream": upstream or None, "ahead": ahead, "behind": behind}


def commit(repo: str, message: str) -> str:
    if not message.strip():
        raise GitError("Üres a commit üzenet.")
    run_git(repo, "add", "-A")
    out = run_git(repo, "commit", "-m", message)
    first = out.decode("utf-8", "replace").splitlines()
    return first[0] if first else "Commit kész."


def push(repo: str) -> str:
    upstream = run_git(repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}", check=False).decode().strip()
    if upstream:
        proc_args = ["push"]
    else:
        proc_args = ["push", "-u", "origin", "HEAD"]
    proc = subprocess.run(["git", *proc_args], cwd=repo, capture_output=True, creationflags=CREATE_NO_WINDOW, env=git_env(repo))
    text = (proc.stdout + proc.stderr).decode("utf-8", "replace").strip()
    if proc.returncode != 0:
        raise GitError(text or "A push nem sikerült.")
    match = re.search(r"\S+\.\.\S+\s+\S+\s+->\s+\S+", text)
    return match.group(0) if match else "Push kész."


def fetch(repo: str) -> None:
    """Fetches the remote quietly, so the pull count is up to date; errors (offline, auth) are ignored."""
    subprocess.run(["git", "fetch", "--quiet", "--no-tags"], cwd=repo, capture_output=True,
                   creationflags=CREATE_NO_WINDOW, timeout=120, env=git_env(repo))


def _git_text(repo: str, *args: str) -> tuple[int, str]:
    proc = subprocess.run(["git", *args], cwd=repo, capture_output=True, creationflags=CREATE_NO_WINDOW, env=git_env(repo))
    return proc.returncode, (proc.stdout + proc.stderr).decode("utf-8", "replace").strip()


def sync(repo: str) -> str:
    """Pull, then push the current branch: fast-forward if only the remote moved, rebase if both did."""
    st = status_full(repo)
    if not st["upstream_name"]:
        raise GitError("Az ágnak nincs távoli párja, ezért nincs mit szinkronizálni.")
    ahead, behind = st["ahead"] or 0, st["behind"] or 0
    done = []
    if behind:
        if ahead:
            code, text = _git_text(repo, "pull", "--rebase", "--autostash")
            if code != 0:
                _git_text(repo, "rebase", "--abort")
                raise GitError("A pull (rebase) nem sikerült, minden maradt a régiben:\n\n" + text)
        else:
            code, text = _git_text(repo, "pull", "--ff-only")
            if code != 0:
                raise GitError("A pull nem sikerült:\n\n" + text)
        done.append(f"pull: {behind} commit")
    if ahead:
        push(repo)
        done.append(f"push: {ahead} commit")
    return ", ".join(done) or "Nem volt mit szinkronizálni."


def copy_to_clipboard(text: str) -> None:
    """Unicode szöveg a Windows vágólapra (ctypes, külső program nélkül)."""
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
    user32.SetClipboardData.restype = wintypes.HANDLE
    kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
    kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalLock.restype = wintypes.LPVOID
    kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]

    data = text.encode("utf-16-le") + b"\0\0"
    for _ in range(10):
        if user32.OpenClipboard(None):
            break
        time.sleep(0.05)
    else:
        raise OSError("A vágólap foglalt.")
    try:
        user32.EmptyClipboard()
        handle = kernel32.GlobalAlloc(0x0002, len(data))  # GMEM_MOVEABLE
        ptr = kernel32.GlobalLock(handle)
        ctypes.memmove(ptr, data, len(data))
        kernel32.GlobalUnlock(handle)
        user32.SetClipboardData(13, handle)  # CF_UNICODETEXT
    finally:
        user32.CloseClipboard()