"""A Markdown-előnézet segédei: helyi képek beolvasása és külső hivatkozások megnyitása."""
from __future__ import annotations

import base64
import os
import webbrowser
from urllib.parse import unquote, urlparse

MAX_IMAGE_BYTES = 10 * 1024 * 1024
IMAGE_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}


def resolve_inside(root: str, path: str) -> str | None:
    """A gyökérhez képest megadott útvonal abszolút alakja, ha a gyökér alatt marad; különben None."""
    root_abs = os.path.realpath(root)
    full = os.path.realpath(os.path.join(root_abs, unquote(path).replace("/", os.sep)))
    try:
        if os.path.commonpath([root_abs, full]) != root_abs:
            return None
    except ValueError:  # más meghajtó
        return None
    return full


def read_image(root: str, path: str) -> dict:
    full = resolve_inside(root, path)
    if not full:
        return {"ok": False, "error": "A kép a repón kívül van."}
    mime = IMAGE_TYPES.get(os.path.splitext(full)[1].lower())
    if not mime:
        return {"ok": False, "error": "Nem képfájl."}
    try:
        if os.path.getsize(full) > MAX_IMAGE_BYTES:
            return {"ok": False, "error": "A kép túl nagy."}
        with open(full, "rb") as fh:
            data = fh.read()
    except OSError as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "url": f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"}


def open_url(url: str) -> dict:
    if urlparse(url).scheme.lower() not in ("http", "https", "mailto"):
        return {"ok": False, "error": "Csak webes hivatkozás nyitható meg."}
    webbrowser.open(url)
    return {"ok": True}
