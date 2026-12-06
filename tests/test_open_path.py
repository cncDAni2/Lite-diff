"""Parancssorból megnyitott fájl: repófelderítés, ideiglenes repó, egy példány."""
import json
import os
import threading
import uuid
from pathlib import Path

import pytest

from conftest import git, write
from litediff import app, gitops, instance


@pytest.fixture
def api(tmp_path, monkeypatch, repo):
    """Api ideiglenes beállításfájllal; a 'repo' fixture a mentett listában van."""
    monkeypatch.setattr(app, "CONFIG_DIR", tmp_path / "cfg")
    monkeypatch.setattr(app, "CONFIG_FILE", tmp_path / "cfg" / "config.json")
    app.save_config({"repos": [repo]})
    return app.Api()


def saved_repos():
    return json.loads(app.CONFIG_FILE.read_text(encoding="utf-8"))["repos"]


def make_repo(path):
    path.mkdir()
    git(path, "init", "-q", "-b", "main")
    git(path, "config", "user.email", "teszt@example.com")
    git(path, "config", "user.name", "Teszt Elek")
    write(path, "src/x.py", "print(1)\n")
    git(path, "add", "-A")
    git(path, "commit", "-q", "-m", "kezdet")
    return str(path.resolve())


# --- gitops.locate ---
def test_locate_in_repo(repo):
    assert gitops.locate(os.path.join(repo, "dir", "d.txt")) == (str(Path(repo).resolve()), "dir/d.txt")
    assert gitops.locate(os.path.join(repo, "a.txt")) == (str(Path(repo).resolve()), "a.txt")


def test_locate_deleted_file_still_found(repo):
    os.remove(os.path.join(repo, "dir", "d.txt"))
    assert gitops.locate(os.path.join(repo, "dir", "d.txt"))[1] == "dir/d.txt"


def test_locate_outside_repo(tmp_path):
    plain = tmp_path / "plain"
    plain.mkdir()
    (plain / "f.txt").write_text("x")
    assert gitops.locate(str(plain / "f.txt")) is None
    assert gitops.locate(str(tmp_path / "nincs" / "f.txt")) is None


def test_locate_nested_repo(repo):
    inner = Path(repo) / "inner"
    root = make_repo(inner)
    assert gitops.locate(str(inner / "src" / "x.py")) == (root, "src/x.py")


# --- Api.locate: mentett és ideiglenes repó ---
def test_api_locate_changed_file_in_saved_repo(api, repo):
    write(repo, "a.txt", "alma\nkörte\n")
    res = api.locate(os.path.join(repo, "a.txt"))
    assert res["ok"] and res["repo"]["path"] == repo and not res["added"]
    assert res["path"] == "a.txt" and res["change"]["status"] == "modified"
    assert not res["repo"]["temp"]


def test_api_locate_case_insensitive_path(api, repo):
    write(repo, "a.txt", "alma\nkörte\n")
    res = api.locate(os.path.join(repo.upper(), "A.TXT"))
    assert res["repo"]["path"] == repo and res["path"] == "a.txt" and res["change"]["status"] == "modified"


def test_api_locate_unchanged_file(api, repo):
    res = api.locate(os.path.join(repo, "b b.txt"))
    assert res["ok"] and res["path"] == "b b.txt" and res["change"] is None


def test_api_locate_unknown_repo_is_temporary(api, repo, tmp_path):
    other = make_repo(tmp_path / "other")
    write(other, "src/x.py", "print(2)\n")
    res = api.locate(os.path.join(other, "src", "x.py"))
    assert res["ok"] and res["added"] and res["repo"]["temp"]
    assert res["repo"]["path"] == other and res["change"]["status"] == "modified"
    # a munkamenetben a listában van, a mentett listában nincs
    assert [r["path"] for r in api.repos()] == [repo, other]
    assert saved_repos() == [repo]
    # másodszorra már ismert, nem kerül be újra
    again = api.locate(os.path.join(other, "src", "x.py"))
    assert not again["added"] and [r["path"] for r in api.repos()] == [repo, other]
    # egy mentett repó módosítása sem menti el az ideiglenest
    api.reorder_repos([other, repo])
    assert saved_repos() == [repo]


def test_keep_and_remove_temporary_repo(api, repo, tmp_path):
    other = make_repo(tmp_path / "other")
    api.locate(os.path.join(other, "src", "x.py"))
    info = api.keep_repo(other)
    assert not info["temp"] and saved_repos() == [repo, other]
    third = make_repo(tmp_path / "third")
    api.locate(os.path.join(third, "src", "x.py"))
    api.remove_repo(third)
    assert [r["path"] for r in api.repos()] == [repo, other]


def test_api_locate_outside_repo_and_missing(api, tmp_path):
    f = tmp_path / "jegyzet.md"
    f.write_bytes("első\nmásodik\n".encode("utf-8"))
    res = api.locate(str(f))
    assert res == {"ok": True, "file": str(f), "repo": None}
    data = api.open_path(str(f))
    assert data["modified"] == "első\nmásodik\n" and data["original"] == data["modified"]
    assert data["folder"] == str(tmp_path) and data["name"] == "jegyzet.md"
    assert not api.locate(str(tmp_path / "nincs.txt"))["ok"]


def test_open_request_queued_until_ui_ready(api):
    req = {"file": r"C:\a\b.py", "line": 3, "end": None}
    api._pending = None
    api._on_request(req)                     # a felület még nem kész: sorba áll
    assert api.take_open_request() == req
    assert api.take_open_request() is None


# --- egy példány (named pipe) ---
def test_single_instance_forwarding():
    name = rf"\\.\pipe\LiteDiff-teszt-{uuid.uuid4().hex}"
    assert not instance.send({"file": "x"}, name=name, timeout=1)   # még nem fut senki
    listener = instance.claim(name)
    assert listener is not None
    assert instance.claim(name) is None      # a második példány nem lehet elsődleges
    got, done = [], threading.Event()
    instance.serve(listener, lambda req: (got.append(req), done.set()))
    req = {"file": r"C:\a\b.py", "line": 42, "end": None}
    assert instance.send(req, name=name)
    assert done.wait(5) and got == [req]
    done.clear()
    assert instance.send(None, name=name)   # fájl nélküli indítás: csak előtérbe hozás
    assert done.wait(5) and got[-1] is None
