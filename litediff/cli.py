"""Parancssor: a megnyitandó fájl és sor (`LiteDiff.exe "<fájl>" [--sor N]` vagy `<fájl>:<sor>`)."""
from __future__ import annotations

import os
import re

# a saját kapcsolók, amelyeknek értéke is van (a következő argumentum)
VALUE_FLAGS = {"--wait-pid"}
LINE_FLAGS = {"--sor", "--line"}

# fájl:sor, fájl:sor:oszlop, fájl:sor-sor (a Windows meghajtóbetűje után álló kettőspont nem sorszám)
_LINE_SUFFIX = re.compile(r"^(?P<path>.+?):(?P<line>\d+)(?:-(?P<end>\d+)|:\d+)?:?$")


def split_line(arg: str, cwd: str | None = None) -> tuple[str, int | None, int | None]:
    """„C:\\a\\b.py:42” → („C:\\a\\b.py”, 42, None); „b.py:10-20” → („b.py”, 10, 20); sor nélkül → (arg, None, None)."""
    arg = arg.strip().strip('"').strip()
    if os.path.isfile(os.path.join(cwd or os.getcwd(), arg)):  # a teljes argumentum egy létező fájl neve
        return arg, None, None
    m = _LINE_SUFFIX.match(arg)
    # egyetlen betű a kettőspont előtt: meghajtó („C:42” a C: meghajtó 42 nevű fájlja), nem sorszám
    if not m or re.fullmatch(r"[A-Za-z]", m.group("path")):
        return arg, None, None
    line = int(m.group("line"))
    end = int(m.group("end")) if m.group("end") else None
    if line < 1:
        return m.group("path"), None, None
    if end is not None and end < line:
        end = None
    return m.group("path"), line, end


def _positive(text: str) -> int | None:
    try:
        value = int(text.strip())
    except (ValueError, AttributeError):
        return None
    return value if value >= 1 else None


def parse_args(argv: list[str], cwd: str | None = None) -> dict | None:
    """A megnyitási kérés: {"file": abszolút útvonal, "line": int|None, "end": int|None}, vagy None, ha nincs fájl.

    Az ismeretlen kapcsolók (pl. --debug) kimaradnak; a --sor értéke felülírja a fájl:sor alakból vett sort.
    """
    file = None
    line = end = None
    flag_line = None
    i = 0
    while i < len(argv):
        arg = argv[i]
        i += 1
        name, eq, value = arg.partition("=")
        if name in LINE_FLAGS:
            if not eq:
                value = argv[i] if i < len(argv) else ""
                i += 1
            flag_line = _positive(value)
            continue
        if arg in VALUE_FLAGS:
            i += 1
            continue
        if arg.startswith("--") or not arg.strip():
            continue
        if file is None:
            file, line, end = split_line(arg, cwd)
    if file is None:
        return None
    if flag_line is not None:
        line, end = flag_line, None
    path = os.path.normpath(os.path.join(cwd or os.getcwd(), os.path.expanduser(file)))
    return {"file": path, "line": line, "end": end}
