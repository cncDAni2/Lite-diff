"""Képfájlok megjelenítése: a régi (git) és az új (munkafa vagy commit) változat data URL-ként."""
from __future__ import annotations

import base64
import os

from litediff import gitops
from litediff.markdown import IMAGE_TYPES, resolve_inside

MAX_VIEW_BYTES = 30 * 1024 * 1024


def is_image(path: str) -> bool:
    return os.path.splitext(path)[1].lower() in IMAGE_TYPES


def _data_url(path: str, data: bytes) -> dict | None:
    if not data:
        return None
    if len(data) > MAX_VIEW_BYTES:
        return {"error": "A kép túl nagy a megjelenítéshez.", "size": len(data)}
    mime = IMAGE_TYPES[os.path.splitext(path)[1].lower()]
    return {"url": f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}", "size": len(data)}


def _from_git(repo: str, rev: str, path: str) -> dict | None:
    return _data_url(path, gitops.run_git(repo, "show", f"{rev}:{path}", check=False))


def _from_disk(root: str, path: str) -> dict | None:
    full = resolve_inside(root, path)
    if not full or not os.path.isfile(full):
        return None
    if os.path.getsize(full) > MAX_VIEW_BYTES:
        return {"error": "A kép túl nagy a megjelenítéshez.", "size": os.path.getsize(full)}
    with open(full, "rb") as fh:
        return _data_url(path, fh.read())


def image_view(repo: str, path: str, orig_path: str | None, status: str,
               old_rev: str | None, new_rev: str | None) -> dict:
    """old_rev: az előző változat revíziója (None: nincs); new_rev: None = a lemezen lévő fájl."""
    if not is_image(path):
        return {"ok": False, "error": "Nem képfájl."}
    try:
        original = None
        if status not in ("new", "unchanged") and old_rev:
            original = _from_git(repo, old_rev, orig_path or path)
        modified = None
        if status != "deleted":
            modified = _from_disk(repo, path) if new_rev is None else _from_git(repo, new_rev, path)
    except (OSError, gitops.GitError) as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "original": original, "modified": modified}


def open_external(root: str, path: str) -> dict:
    """A lemezen lévő fájl megnyitása a hozzá rendelt Windows-programmal (képnél a képnézegetővel)."""
    full = resolve_inside(root, path)
    if not full or not os.path.isfile(full):
        return {"ok": False, "error": "A fájl nem található."}
    os.startfile(full)  # noqa: S606 - a felhasználó saját fájlja, a társított programmal
    return {"ok": True}
