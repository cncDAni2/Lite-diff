"""Egyetlen példány: a második indítás egy named pipe-on átadja a kérést a futó LiteDiffnek, és kilép.

Az elsődleges példány a pipe első példányát hozza létre (FILE_FLAG_FIRST_PIPE_INSTANCE), így két egyszerre
induló folyamat közül pontosan az egyik lesz elsődleges; a másik a pipe-on keresztül csatlakozik hozzá.
A kérés JSON (nem pickle), hogy a pipe-on ne futhasson kód.
"""
from __future__ import annotations

import ctypes
import getpass
import json
import os
import re
import sys
import threading
import time
from multiprocessing.connection import Client, Listener

MAX_MESSAGE = 64 * 1024
REPLY_TIMEOUT = 15  # mp; ennyit vár a futó példány válaszára
RETRY_SECONDS = 2   # ha a pipe foglalt (pl. frissítés után még él a régi példány), ennyi időnként próbálja újra


def pipe_name() -> str:
    """Felhasználónként és bejelentkezésenként (session) külön pipe."""
    try:
        user = getpass.getuser()
    except Exception:
        user = os.environ.get("USERNAME", "user")
    user = re.sub(r"[^\w.-]", "_", user) or "user"
    session = 0
    try:
        sid = ctypes.c_ulong()
        if ctypes.windll.kernel32.ProcessIdToSessionId(os.getpid(), ctypes.byref(sid)):
            session = sid.value
    except Exception:
        pass
    return rf"\\.\pipe\LiteDiff-{user}-{session}"


def claim(name: str | None = None) -> Listener | None:
    """Létrehozza a pipe-ot; None, ha már egy másik példány birtokolja."""
    try:
        return Listener(name or pipe_name(), family="AF_PIPE")
    except OSError:
        return None


def send(request: dict | None, name: str | None = None, timeout: float = REPLY_TIMEOUT) -> bool:
    """Átadja a kérést a futó példánynak. True, ha az átvette (ilyenkor ez a folyamat kiléphet)."""
    try:
        # a futó példány hozhassa előtérbe az ablakát (az előtér joga az épp elindított folyamaté)
        ctypes.windll.user32.AllowSetForegroundWindow(-1)  # ASFW_ANY
    except Exception:
        pass
    try:
        conn = Client(name or pipe_name(), family="AF_PIPE")
    except OSError:
        return False
    try:
        conn.send_bytes(json.dumps({"open": request}).encode("utf-8"))
        if not conn.poll(timeout):
            return False
        return json.loads(conn.recv_bytes(MAX_MESSAGE).decode("utf-8")).get("ok") is True
    except (OSError, EOFError, ValueError):
        return False
    finally:
        conn.close()


def serve(listener: Listener | None, handler, name: str | None = None) -> threading.Thread:
    """Háttérszál: fogadja a kéréseket, és a handler(request) hívással továbbadja őket.

    Ha a pipe még foglalt (listener None), időnként újra megpróbálja létrehozni.
    """
    def loop() -> None:
        nonlocal listener
        while listener is None:
            time.sleep(RETRY_SECONDS)
            listener = claim(name)
        while True:
            try:
                conn = listener.accept()
            except OSError as exc:
                print("pipe hiba:", exc, file=sys.stderr)
                time.sleep(0.5)
                continue
            try:
                data = json.loads(conn.recv_bytes(MAX_MESSAGE).decode("utf-8"))
                request = data.get("open") if isinstance(data, dict) else None
                conn.send_bytes(json.dumps({"ok": True}).encode("utf-8"))
            except (OSError, EOFError, ValueError) as exc:
                print("pipe üzenet hiba:", exc, file=sys.stderr)
                continue
            finally:
                conn.close()
            try:
                handler(request if isinstance(request, dict) else None)
            except Exception as exc:  # a fogadó szál soha ne álljon le
                print("megnyitási kérés hiba:", exc, file=sys.stderr)

    thread = threading.Thread(target=loop, daemon=True, name="instance")
    thread.start()
    return thread


def bring_to_front(hwnd: int) -> None:
    """Előtérbe hozza az ablakot (lekicsinyítve visszaállítja); ha a Windows nem engedi, villog a tálcán."""
    try:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        user32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        user32.IsIconic.argtypes = [ctypes.c_void_p]
        user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
        user32.SetForegroundWindow.argtypes = [ctypes.c_void_p]
        user32.BringWindowToTop.argtypes = [ctypes.c_void_p]
        user32.GetForegroundWindow.restype = ctypes.c_void_p
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        if user32.SetForegroundWindow(hwnd) and user32.GetForegroundWindow() == hwnd:
            return
        # az előtérben lévő ablak szálához kapcsolódva a Windows általában engedi az előtérbe hozást
        fg = user32.GetForegroundWindow()
        fg_thread = user32.GetWindowThreadProcessId(fg, None) if fg else 0
        me = kernel32.GetCurrentThreadId()
        attached = bool(fg_thread and fg_thread != me and user32.AttachThreadInput(me, fg_thread, True))
        try:
            user32.BringWindowToTop(hwnd)
            user32.SetForegroundWindow(hwnd)
        finally:
            if attached:
                user32.AttachThreadInput(me, fg_thread, False)
        if user32.GetForegroundWindow() != hwnd:
            _flash(hwnd)
    except Exception as exc:
        print("előtérbe hozás hiba:", exc, file=sys.stderr)


class _FlashInfo(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.c_uint), ("hwnd", ctypes.c_void_p), ("dwFlags", ctypes.c_uint),
                ("uCount", ctypes.c_uint), ("dwTimeout", ctypes.c_uint)]


def _flash(hwnd: int) -> None:
    info = _FlashInfo(ctypes.sizeof(_FlashInfo), hwnd, 0x3 | 0xC, 0, 0)  # FLASHW_ALL | FLASHW_TIMERNOFG
    ctypes.windll.user32.FlashWindowEx(ctypes.byref(info))
