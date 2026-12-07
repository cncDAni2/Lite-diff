r"""THIRD_PARTY_NOTICES.md elkészítése: a LiteDiffbe (a web/vendor mappába és az EXE-be) csomagolt külső könyvtárak és licencük.

Futtatás:  .venv\Scripts\python.exe tools\third_party_notices.py
"""
from __future__ import annotations

import sys
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "litediff" / "web" / "vendor"
OUT = ROOT / "THIRD_PARTY_NOTICES.md"

# (név, verzió, licenc, honlap, a licencszöveg fájlja)
WEB = [
    ("Monaco Editor", "0.42.0", "MIT", "https://github.com/microsoft/monaco-editor", VENDOR / "MONACO_LICENSE"),
    ("marked", "15.0.12", "MIT", "https://github.com/markedjs/marked", VENDOR / "marked" / "LICENSE.md"),
    ("DOMPurify", "3.2.6", "Apache-2.0 (vagy MPL-2.0)", "https://github.com/cure53/DOMPurify", VENDOR / "dompurify" / "LICENSE"),
    ("fzf-for-js", "0.5.2", "BSD-3-Clause", "https://github.com/ajitid/fzf-for-js", VENDOR / "fzf" / "LICENSE"),
]
# az EXE-be csomagolt Python-csomagok (PyInstaller): (csomag, licenc, honlap)
PYTHON = [
    ("pywebview", "BSD-3-Clause", "https://github.com/r0x0r/pywebview"),
    ("pythonnet", "MIT", "https://github.com/pythonnet/pythonnet"),
    ("clr_loader", "MIT", "https://github.com/pythonnet/clr-loader"),
    ("cffi", "MIT", "https://github.com/python-cffi/cffi"),
    ("pycparser", "BSD-3-Clause", "https://github.com/eliben/pycparser"),
    ("bottle", "MIT", "https://bottlepy.org"),
    ("proxy_tools", "MIT", "https://github.com/jtushman/proxy_tools"),
    ("typing_extensions", "PSF-2.0", "https://github.com/python/typing_extensions"),
]
MIT_TEXT = """MIT License

Copyright (c) {who}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
"""


def dist_license(name: str) -> str:
    dist = metadata.distribution(name)
    for f in dist.files or []:
        if any(k in f.name.upper() for k in ("LICENSE", "LICENCE", "COPYING")):
            return Path(dist.locate_file(f)).read_text(encoding="utf-8", errors="replace")
    author = dist.metadata.get("Author") or name
    return MIT_TEXT.format(who=author)   # a proxy_tools csomag nem mellékel licencfájlt, a metaadata szerint MIT


def python_license() -> str:
    p = Path(sys.base_prefix) / "LICENSE.txt"
    return p.read_text(encoding="utf-8", errors="replace") if p.exists() else "PSF License Agreement: https://docs.python.org/3/license.html\n"


def block(title: str, text: str) -> str:
    return f"### {title}\n\n```text\n{text.strip()}\n```\n"


def main() -> None:
    py_ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    rows = [f"| {n} | {v} | {lic} | <{url}> |" for n, v, lic, url, _ in WEB]
    rows.append(f"| Python | {py_ver} | PSF-2.0 | <https://www.python.org> |")
    rows += [f"| {n} | {metadata.version(n)} | {lic} | <{url}> |" for n, lic, url in PYTHON]
    parts = [
        "# Külső könyvtárak (Third-party notices)\n",
        "A LiteDiff saját kódja MIT licencű (lásd `LICENSE`). A programmal együtt terjesztett külső könyvtárak a saját licencük alatt állnak, ezeket alább változtatás nélkül közöljük. A DOMPurifyt az Apache-2.0 licenc alatt használjuk.\n",
        "| Könyvtár | Verzió | Licenc | Honlap |",
        "|---|---|---|---|",
        *rows,
        "",
        "## Licencszövegek\n",
    ]
    for n, v, _, _, f in WEB:
        parts.append(block(f"{n} {v}", f.read_text(encoding="utf-8", errors="replace")))
    parts.append(block(f"Python {py_ver}", python_license()))
    for n, _, _ in PYTHON:
        parts.append(block(f"{n} {metadata.version(n)}", dist_license(n)))
    OUT.write_text("\n".join(parts), encoding="utf-8", newline="\n")
    print(OUT, OUT.stat().st_size, "bájt")


if __name__ == "__main__":
    main()