"""Automatikus frissítés: a GitHub legutóbbi kiadásának lekérése és az EXE cseréje."""
from __future__ import annotations

import ctypes
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

from litediff import __version__

REPO = "cncDAni2/Lite-diff"
LATEST_URL = f"https://api.github.com/repos/{REPO}/releases/latest"
ASSET_NAME = "LiteDiff.exe"
TIMEOUT = 8


def parse_version(text: str) -> tuple[int, ...]:
    """„v0.4”, „0.4.1”, „LiteDiff 0.5” → (0, 4), (0, 4, 1), (0, 5); felismerhetetlen → ()."""
    m = re.search(r"(\d+(?:\.\d+)*)", text or "")
    if not m:
        return ()
    parts = [int(p) for p in m.group(1).split(".")]
    while len(parts) > 1 and parts[-1] == 0:
        parts.pop()
    return tuple(parts)


def is_newer(remote: str, local: str = __version__) -> bool:
    r, l = parse_version(remote), parse_version(local)
    return bool(r) and bool(l) and r > l


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def exe_path() -> Path:
    return Path(sys.executable).resolve()


def _get(url: str, accept: str = "application/vnd.github+json"):
    req = urllib.request.Request(url, headers={"Accept": accept, "User-Agent": f"LiteDiff/{__version__}"})
    return urllib.request.urlopen(req, timeout=TIMEOUT)


def check() -> dict | None:
    """Ha van újabb kiadás EXE-vel, visszaadja az adatait, különben None (hálózati hibánál is)."""
    try:
        with _get(LATEST_URL) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print("frissítés-ellenőrzés hiba:", exc, file=sys.stderr)
        return None
    tag = data.get("tag_name") or ""
    if data.get("draft") or data.get("prerelease") or not is_newer(tag):
        return None
    asset = next((a for a in data.get("assets", []) if a.get("name", "").lower() == ASSET_NAME.lower()), None)
    if not asset:
        return None
    return {
        "version": ".".join(map(str, parse_version(tag))),
        "current": __version__,
        "name": data.get("name") or tag,
        "notes": data.get("body") or "",
        "url": asset["browser_download_url"],
        "size": asset.get("size", 0),
        "page": data.get("html_url", ""),
    }


def cleanup_old() -> None:
    """Az előző frissítésből megmaradt régi EXE törlése (indításkor)."""
    if not is_frozen():
        return
    old = exe_path().with_suffix(".exe.old")
    try:
        old.unlink(missing_ok=True)
    except OSError:
        pass


def apply(url: str, size: int = 0) -> None:
    """Letölti az új EXE-t, a futót átnevezi .old-ra, a helyére teszi az újat, és elindítja.

    A futó EXE Windowson átnevezhető, csak nem írható felül. Az új példány megvárja, hogy ez a folyamat
    kilépjen (--wait-pid), hogy a WebView2 adatmappája szabad legyen.
    """
    if not is_frozen():
        raise RuntimeError("A frissítés csak az EXE-változatban működik.")
    exe = exe_path()
    new = exe.with_suffix(".exe.new")
    old = exe.with_suffix(".exe.old")
    with _get(url, accept="application/octet-stream") as resp, open(new, "wb") as out:
        while chunk := resp.read(1 << 16):
            out.write(chunk)
    got = new.stat().st_size
    if got < 1_000_000 or (size and got != size):
        new.unlink(missing_ok=True)
        raise RuntimeError(f"Hiányos letöltés ({got} bájt).")
    old.unlink(missing_ok=True)
    os.replace(exe, old)
    try:
        os.replace(new, exe)
    except OSError:
        os.replace(old, exe)  # visszaállítás, hogy ne maradjon EXE nélkül
        raise
    env = dict(os.environ)
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"  # az új példány ne a régi kicsomagolt mappáját használja
    for key in ("_MEIPASS2", "_PYI_APPLICATION_HOME_DIR", "_PYI_ARCHIVE_FILE", "_PYI_PARENT_PROCESS_LEVEL"):
        env.pop(key, None)
    subprocess.Popen([str(exe), "--wait-pid", str(os.getpid())], env=env, close_fds=True,
                     creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP)


def wait_for_pid(argv: list[str], timeout_ms: int = 15000) -> None:
    """--wait-pid <pid>: megvárja, hogy az előző (frissítő) példány kilépjen."""
    if "--wait-pid" not in argv:
        return
    try:
        pid = int(argv[argv.index("--wait-pid") + 1])
    except (IndexError, ValueError):
        return
    try:
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if handle:
            kernel32.WaitForSingleObject(handle, timeout_ms)
            kernel32.CloseHandle(handle)
    except Exception:
        pass
