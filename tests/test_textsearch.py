"""Szövegkeresés a repó fájljaiban (textsearch.py): mit talál meg, és mit hagy ki."""
from conftest import git, write

from litediff import textsearch


def found(res):
    return {f["path"]: [(m["line"], m["text"]) for m in f["matches"]] for f in res["files"]}


def test_tracked_and_untracked_files(repo):
    write(repo, "dir/d.txt", "dió\nalma a fán\n")
    write(repo, "uj mappa/új.txt", "  még egy Alma\n")
    res = textsearch.search(repo, "alma")
    assert found(res) == {"a.txt": [(1, "alma")], "dir/d.txt": [(2, "alma a fán")], "uj mappa/új.txt": [(1, "még egy Alma")]}
    assert res["count"] == 3 and not res["truncated"] and not res["cancelled"]


def test_accented_letters_ignore_case(repo):
    write(repo, "a.txt", "ÁRVÍZTŰRŐ tükörfúrógép\n")
    assert found(textsearch.search(repo, "árvíztűrő TÜKÖR")) == {"a.txt": [(1, "ÁRVÍZTŰRŐ tükörfúrógép")]}


def test_match_case(repo):
    write(repo, "a.txt", "Alma\nalma\n")
    assert found(textsearch.search(repo, "Alma", case=True)) == {"a.txt": [(1, "Alma")]}


def test_literal_not_regex(repo):
    write(repo, "a.txt", "a.b\naxb\n-e kapcsoló\n")
    assert found(textsearch.search(repo, "a.b")) == {"a.txt": [(1, "a.b")]}
    assert found(textsearch.search(repo, "-e k")) == {"a.txt": [(3, "-e kapcsoló")]}


def test_ignored_files_are_skipped(repo):
    write(repo, ".gitignore", "build/\n*.log\n")
    write(repo, "build/out.txt", "alma\n")
    write(repo, "napló.log", "alma\n")
    assert set(found(textsearch.search(repo, "alma"))) == {"a.txt"}


def test_junk_folders_are_skipped_even_if_not_ignored(repo):
    write(repo, "node_modules/pkg/index.js", "alma\n")
    write(repo, "web/node_modules/pkg/index.js", "alma\n")
    write(repo, ".venv/Lib/site.py", "alma\n")
    write(repo, "src/__pycache__/x.txt", "alma\n")
    write(repo, "src/node_modules.txt", "alma\n")   # csak a mappa számít, a hasonló nevű fájl nem
    git(repo, "add", "-A")                           # a commitolt szemét mappa is kimarad
    git(repo, "commit", "-q", "-m", "szemét")
    assert set(found(textsearch.search(repo, "alma"))) == {"a.txt", "src/node_modules.txt"}


def test_binary_files_are_skipped(repo):
    with open(f"{repo}/kep.bin", "wb") as f:
        f.write(b"alma\0\1\2")
    assert set(found(textsearch.search(repo, "alma"))) == {"a.txt"}


def test_long_line_is_trimmed_around_the_match(repo):
    write(repo, "min.js", "x" * 5000 + "ALMA" + "y" * 5000 + "\n")
    text = found(textsearch.search(repo, "alma"))["min.js"][0][1]
    assert len(text) <= textsearch.MAX_TEXT + 2
    assert text.startswith("…") and text.endswith("…") and "ALMA" in text


def test_limits(repo, monkeypatch):
    monkeypatch.setattr(textsearch, "MAX_PER_FILE", 3)
    write(repo, "sok.txt", "alma\n" * 10)
    res = textsearch.search(repo, "alma")
    assert [m[0] for m in found(res)["sok.txt"]] == [1, 2, 3]
    assert res["truncated"] and "a.txt" in found(res)
    monkeypatch.setattr(textsearch, "MAX_MATCHES", 2)
    res = textsearch.search(repo, "alma")
    assert res["count"] == 2 and res["truncated"]


def test_no_match(repo):
    assert textsearch.search(repo, "nincs ilyen szöveg") == {"files": [], "count": 0, "truncated": False, "cancelled": False}


def test_stale_search_is_cancelled(repo):
    started = []
    res = textsearch.search(repo, "alma", stale=lambda: True, started=started.append)
    assert res["cancelled"] and res["files"] == []
    assert len(started) == 1 and started[0].poll() is not None
