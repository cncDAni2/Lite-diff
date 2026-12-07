import base64
from pathlib import Path

from conftest import git

from litediff import images

OLD = b"\x89PNG old"
NEW = b"\x89PNG new"


def _url(data):
    return "data:image/png;base64," + base64.b64encode(data).decode()


def _commit_image(repo):
    Path(repo, "img").mkdir()
    Path(repo, "img", "pic.png").write_bytes(OLD)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "kép")


def test_modified_image_returns_both_versions(repo):
    _commit_image(repo)
    Path(repo, "img", "pic.png").write_bytes(NEW)

    res = images.image_view(repo, "img/pic.png", None, "modified", "HEAD", None)

    assert res["ok"]
    assert res["original"]["url"] == _url(OLD)
    assert res["modified"]["url"] == _url(NEW)
    assert res["modified"]["size"] == len(NEW)


def test_new_image_has_no_original(repo):
    Path(repo, "new.png").write_bytes(NEW)

    res = images.image_view(repo, "new.png", None, "new", "HEAD", None)

    assert res["original"] is None
    assert res["modified"]["url"] == _url(NEW)


def test_deleted_image_has_only_original(repo):
    _commit_image(repo)
    Path(repo, "img", "pic.png").unlink()

    res = images.image_view(repo, "img/pic.png", None, "deleted", "HEAD", None)

    assert res["original"]["url"] == _url(OLD)
    assert res["modified"] is None


def test_commit_image_versions(repo):
    _commit_image(repo)
    parent = git(repo, "rev-parse", "HEAD").strip()
    Path(repo, "img", "pic.png").write_bytes(NEW)
    git(repo, "commit", "-q", "-am", "új kép")
    sha = git(repo, "rev-parse", "HEAD").strip()
    Path(repo, "img", "pic.png").write_bytes(b"\x89PNG work")

    res = images.image_view(repo, "img/pic.png", None, "modified", parent, sha)

    assert res["original"]["url"] == _url(OLD)
    assert res["modified"]["url"] == _url(NEW)


def test_non_image_is_rejected(repo):
    assert not images.image_view(repo, "a.txt", None, "modified", "HEAD", None)["ok"]


def test_open_external_rejects_path_outside_repo(repo, tmp_path):
    Path(tmp_path, "outside.png").write_bytes(NEW)

    assert not images.open_external(repo, "../outside.png")["ok"]
