"""gitops_actions.sync: pull és push a távoli ággal, a számlálóval együtt."""
from pathlib import Path

import pytest

from conftest import git, write
from litediff import gitops, gitops_actions as actions
from litediff.gitops import GitError


@pytest.fixture
def other_clone(tmp_path, remote_repo):
    """Egy második klón ugyanarról a távoliról: ezzel lépteti előre a távoli ágat egy „kolléga”."""
    path = tmp_path / "masik"
    git(tmp_path, "clone", "-q", "-c", "core.autocrlf=false", "-b", "main", str(tmp_path / "origin.git"), str(path))
    git(path, "config", "user.email", "kolléga@example.com")
    git(path, "config", "user.name", "Kolléga")
    git(path, "config", "core.autocrlf", "false")
    return str(path)


def remote_commit(other, rel, text):
    write(other, rel, text)
    git(other, "add", "-A")
    git(other, "commit", "-q", "-m", "távoli " + rel)
    git(other, "push", "-q")


def local_commit(repo, rel, text):
    write(repo, rel, text)
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "helyi " + rel)


def counts(repo):
    st = gitops.status_full(repo)
    return st["ahead"], st["behind"]


def test_status_reports_upstream_and_counts(remote_repo, other_clone):
    repo = remote_repo
    assert gitops.status_full(repo)["upstream_name"] == "origin/main"
    assert counts(repo) == (0, 0)
    local_commit(repo, "helyi.txt", "h\n")
    remote_commit(other_clone, "tavoli.txt", "t\n")
    actions.fetch(repo)
    assert counts(repo) == (1, 1)


def test_status_without_upstream_has_no_counts(repo):
    st = gitops.status_full(repo)
    assert (st["upstream_name"], st["ahead"], st["behind"]) == ("", None, None)


def test_sync_pushes_local_commits(remote_repo, other_clone):
    repo = remote_repo
    local_commit(repo, "helyi.txt", "h\n")
    assert actions.sync(repo) == "push: 1 commit"
    assert counts(repo) == (0, 0)
    git(other_clone, "pull", "-q")
    assert (Path(other_clone) / "helyi.txt").exists()


def test_sync_fast_forwards_remote_commits(remote_repo, other_clone):
    repo = remote_repo
    remote_commit(other_clone, "tavoli.txt", "t\n")
    actions.fetch(repo)
    write(repo, "a.txt", "commitolatlan\n")  # a commitolatlan változás nem akadály, ha nem ütközik
    assert actions.sync(repo) == "pull: 1 commit"
    assert counts(repo) == (0, 0)
    assert (Path(repo) / "tavoli.txt").exists()
    assert (Path(repo) / "a.txt").read_text(encoding="utf-8") == "commitolatlan\n"


def test_sync_rebases_diverged_branch_and_pushes(remote_repo, other_clone):
    repo = remote_repo
    remote_commit(other_clone, "tavoli.txt", "t\n")
    local_commit(repo, "helyi.txt", "h\n")
    write(repo, "a.txt", "commitolatlan\n")
    actions.fetch(repo)
    assert actions.sync(repo) == "pull: 1 commit, push: 1 commit"
    assert counts(repo) == (0, 0)
    log = git(repo, "log", "--format=%s").splitlines()
    assert log[:2] == ["helyi helyi.txt", "távoli tavoli.txt"]
    assert (Path(repo) / "a.txt").read_text(encoding="utf-8") == "commitolatlan\n"


def test_sync_conflict_leaves_everything_as_it_was(remote_repo, other_clone):
    repo = remote_repo
    remote_commit(other_clone, "a.txt", "távoli\n")
    local_commit(repo, "a.txt", "helyi\n")
    actions.fetch(repo)
    head = gitops.head(repo)
    with pytest.raises(GitError, match="rebase"):
        actions.sync(repo)
    assert gitops.head(repo) == head
    assert not (Path(repo) / ".git" / "rebase-merge").exists()
    assert (Path(repo) / "a.txt").read_text(encoding="utf-8") == "helyi\n"


def test_sync_without_upstream_fails(repo):
    with pytest.raises(GitError):
        actions.sync(repo)
