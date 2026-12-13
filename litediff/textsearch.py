"""Szövegkeresés egy repó fájljaiban (git grep): a követett és az új fájlokban, a szemét mappák nélkül."""
from __future__ import annotations

import subprocess
import tempfile
from typing import Callable

from litediff.gitops import CREATE_NO_WINDOW, GitError, git_env

# A .gitignore szerint kihagyott fájlokban a git grep magától sem keres. Ezeket a mappákat akkor is kihagyjuk,
# ha a repó (még) nem zárja ki őket, vagy be vannak commitolva: csomagok, virtuális környezetek, gyorsítótárak.
JUNK_DIRS = ("node_modules", "bower_components", ".venv", "venv", "site-packages", "__pycache__",
             ".mypy_cache", ".pytest_cache", ".ruff_cache", ".tox", ".gradle", ".idea", ".vs")
MAX_MATCHES = 1000      # ennyi találat után megáll
MAX_PER_FILE = 100      # egy fájlból legfeljebb ennyi sor (egy generált fájl ne vigye el az egész keretet)
MAX_TEXT = 240          # a találati sor megjelenített hossza (a hosszú, pl. tömörített sorokból a találat környéke)
CONTEXT_BEFORE = 60     # hosszú sornál ennyi karakter marad a találat előtt


def _trim(text: str, query: str) -> str:
    """A sor a megjelenítéshez: behúzás nélkül; ha hosszú, a találat környéke, a levágott végeken … jellel."""
    text = text.rstrip("\r\n").strip()
    if len(text) <= MAX_TEXT:
        return text
    at = max(text.lower().find(query.lower()), 0)
    start = max(0, at - CONTEXT_BEFORE)
    end = min(len(text), start + MAX_TEXT)
    return ("…" if start else "") + text[start:end] + ("…" if end < len(text) else "")


def search(repo: str, query: str, case: bool = False, stale: Callable[[], bool] | None = None,
           started: Callable[[subprocess.Popen], None] | None = None) -> dict:
    """A `query` szó szerinti előfordulásai. Eredmény: fájlonként a találati sorok, a fájlok útvonala szerint.

    `stale`: ha igazat ad (közben újabb keresés indult), az eredmény eldobható, a keresés megszakad.
    `started`: megkapja a futó git folyamatot, hogy a hívó egy újabb keresésnél leállíthassa.
    """
    args = ["git", "-c", "core.quotepath=off", "grep", "-n", "-I", "-F", "-z", "--untracked"]
    if not case:
        args.append("-i")
    args += ["-e", query, "--", "."]
    args += [f":(exclude,glob,icase)**/{name}/**" for name in JUNK_DIRS]
    files: dict[str, list[dict]] = {}
    count, truncated = 0, False
    with tempfile.TemporaryFile() as errors:   # a hibakimenet fájlba megy, hogy egy teli cső ne akassza meg a gitet
        try:
            proc = subprocess.Popen(args, cwd=repo, stdout=subprocess.PIPE, stderr=errors,
                                    creationflags=CREATE_NO_WINDOW, env=git_env(repo))
        except OSError as exc:
            raise GitError(str(exc)) from exc
        if started:
            started(proc)
        done = False
        try:
            for raw in proc.stdout:
                if stale and stale():
                    break
                parts = raw.split(b"\0", 2)   # útvonal \0 sorszám \0 a sor szövege
                if len(parts) < 3 or not parts[1].isdigit():
                    continue
                matches = files.setdefault(parts[0].decode("utf-8", "replace"), [])
                if len(matches) >= MAX_PER_FILE:
                    truncated = True
                    continue
                if count >= MAX_MATCHES:
                    truncated = True
                    break
                matches.append({"line": int(parts[1]), "text": _trim(parts[2].decode("utf-8", "replace"), query)})
                count += 1
            else:
                done = True
        finally:
            if not done:   # megszakítva vagy betelt a keret: a git ne fusson tovább
                proc.kill()
            proc.stdout.close()
            code = proc.wait()
        if stale and stale():
            return {"files": [], "count": 0, "truncated": False, "cancelled": True}
        if code not in (0, 1) and not truncated:   # 1: nincs találat
            errors.seek(0)
            raise GitError(errors.read().decode("utf-8", "replace").strip() or "git grep hiba")
    ordered = sorted(((p, m) for p, m in files.items() if m), key=lambda kv: kv[0].lower())
    return {"files": [{"path": p, "matches": m} for p, m in ordered], "count": count, "truncated": truncated,
            "cancelled": False}
