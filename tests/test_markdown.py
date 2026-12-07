import base64

from litediff import markdown


def test_read_image_inside_repo(tmp_path):
    (tmp_path / "docs" / "assets").mkdir(parents=True)
    (tmp_path / "docs" / "assets" / "a b.png").write_bytes(b"\x89PNG")

    res = markdown.read_image(str(tmp_path), "docs/assets/a%20b.png")

    assert res["ok"]
    assert res["url"] == "data:image/png;base64," + base64.b64encode(b"\x89PNG").decode()


def test_read_image_rejects_path_outside_repo(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    (tmp_path / "secret.png").write_bytes(b"x")

    assert not markdown.read_image(str(repo), "../secret.png")["ok"]


def test_read_image_rejects_non_image(tmp_path):
    (tmp_path / "notes.txt").write_text("x")

    assert not markdown.read_image(str(tmp_path), "notes.txt")["ok"]


def test_read_image_missing_file(tmp_path):
    assert not markdown.read_image(str(tmp_path), "missing.png")["ok"]


def test_open_url_only_web_links(monkeypatch):
    opened = []
    monkeypatch.setattr(markdown.webbrowser, "open", opened.append)

    assert markdown.open_url("https://example.com")["ok"]
    assert not markdown.open_url("file:///C:/Windows/notepad.exe")["ok"]
    assert opened == ["https://example.com"]
