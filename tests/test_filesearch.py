"""A fájlkereső (web/filesearch.js + fzf) sorrendje és kiemelése, Node-dal futtatva."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parents[1] / "litediff" / "web"
NODE = shutil.which("node")
SCRIPT = """
const fzf = require(process.argv[1]);
const s = require(process.argv[2]);
const names = JSON.parse(process.argv[3]);
const find = s.createSearcher(names, x => x, fzf.Fzf);
console.log(JSON.stringify(find(process.argv[4]).map(h => [h.item, h.tier, [...h.positions].sort((a, b) => a - b)])));
"""

pytestmark = pytest.mark.skipif(not NODE, reason="nincs node")


def search(names, query):
    out = subprocess.run([NODE, "-e", SCRIPT, str(WEB / "vendor" / "fzf" / "fzf.umd.js"), str(WEB / "filesearch.js"),
                          json.dumps(names), query], capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(out.stdout)


def test_tiers_in_order():
    names = ["configurations.py", "image_transfer_settings.py", "its.py", "readme.md"]
    hits = search(names, "its")
    assert [(h[0], h[1]) for h in hits] == [
        ("its.py", 1), ("image_transfer_settings.py", 2), ("configurations.py", 3)]
    assert hits[0][2] == [0, 1, 2]
    assert hits[1][2] == [0, 6, 15]


def test_word_prefixes():
    hits = search(["image_transfer_settings.py", "imagetest.py"], "imtse")
    assert hits[0][:2] == ["image_transfer_settings.py", 2]
    assert hits[0][2] == [0, 1, 6, 15, 16]


def test_camel_case_and_digits():
    hits = search(["ImageTransferSettings.ts", "HTTPServer.ts", "v2Config.ts"], "its")
    assert hits[0][:2] == ["ImageTransferSettings.ts", 2]
    assert search(["HTTPServer.ts"], "hs")[0][1] == 2
    assert search(["v2Config.ts"], "v2c")[0][1] == 1   # egybefüggő
    assert search(["v2Config.ts"], "vc")[0][1] == 2


def test_contiguous_prefers_word_start():
    hits = search(["build_settings.py"], "set")
    assert hits[0][1] == 1 and hits[0][2] == [6, 7, 8]


def test_multiple_words_all_must_match():
    names = ["image_transfer_settings.py", "image_list.py", "settings.py"]
    hits = search(names, "img set")
    assert [h[0] for h in hits] == ["image_transfer_settings.py"]


def test_extension_match_ranks_after_name_match():
    hits = search(["profile-images.ts", "i18n.types.ts", "image_transfer_settings.py"], "its")
    assert hits[0][:2] == ["image_transfer_settings.py", 2]
    assert all(h[1] > 2 for h in hits[1:])


def test_no_match():
    assert search(["alpha.py"], "zzz") == []
