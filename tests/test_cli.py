"""Parancssor: fájl, --sor, fájl:sor (Windows meghajtóbetűvel is)."""
import os

from litediff import cli

CWD = r"C:\munka"


def parse(*argv):
    return cli.parse_args(list(argv), cwd=CWD)


def test_no_file():
    assert parse() is None
    assert parse("--debug") is None
    assert parse("--wait-pid", "1234") is None
    assert parse("--sor", "5") is None


def test_plain_file():
    assert parse(r"C:\a\b.py") == {"file": r"C:\a\b.py", "line": None, "end": None}


def test_relative_file_resolved_against_cwd():
    assert parse(r"src\b.py")["file"] == os.path.join(CWD, "src", "b.py")
    assert parse("src/b.py:3") == {"file": os.path.join(CWD, "src", "b.py"), "line": 3, "end": None}


def test_sor_flag():
    assert parse(r"C:\a\b.py", "--sor", "42")["line"] == 42
    assert parse("--sor", "42", r"C:\a\b.py")["line"] == 42
    assert parse(r"C:\a\b.py", "--sor=7")["line"] == 7
    assert parse(r"C:\a\b.py", "--line", "8")["line"] == 8
    assert parse(r"C:\a\b.py", "--sor", "x")["line"] is None
    assert parse(r"C:\a\b.py", "--sor", "0")["line"] is None
    # a --sor felülírja a fájl:sor alakot
    assert parse(r"C:\a\b.py:3", "--sor", "9") == {"file": r"C:\a\b.py", "line": 9, "end": None}


def test_file_colon_line_with_drive_letter():
    assert parse(r"C:\a\b.py:42") == {"file": r"C:\a\b.py", "line": 42, "end": None}
    assert parse("C:/a/b.py:42")["file"] == r"C:\a\b.py"
    assert parse(r"D:\x y\é.txt:1") == {"file": r"D:\x y\é.txt", "line": 1, "end": None}


def test_file_colon_line_column_and_range():
    assert parse(r"C:\a\b.py:42:7") == {"file": r"C:\a\b.py", "line": 42, "end": None}
    assert parse(r"C:\a\b.py:10-20") == {"file": r"C:\a\b.py", "line": 10, "end": 20}
    assert parse(r"C:\a\b.py:20-10") == {"file": r"C:\a\b.py", "line": 20, "end": None}
    assert parse(r"C:\a\b.py:42:") == {"file": r"C:\a\b.py", "line": 42, "end": None}


def test_drive_only_is_not_a_line():
    # „C:42” a C: meghajtó 42 nevű fájlja, nem a „C” fájl 42. sora
    assert cli.split_line("C:42") == ("C:42", None, None)
    assert cli.split_line(r"C:\a\b.py") == (r"C:\a\b.py", None, None)
    assert cli.split_line(r"C:\a\b.py:0") == (r"C:\a\b.py", None, None)


def test_quotes_and_unknown_flags():
    assert parse("--debug", '"C:\\a\\b.py:5"') == {"file": r"C:\a\b.py", "line": 5, "end": None}
    assert parse("--wait-pid", "99", r"C:\a\b.py")["file"] == r"C:\a\b.py"


def test_existing_file_name_is_not_split(tmp_path):
    # ha a teljes argumentum egy létező fájl, nem vágunk le belőle sort
    f = tmp_path / "a.txt"
    f.write_text("x")
    assert cli.parse_args([str(f)]) == {"file": str(f), "line": None, "end": None}
    assert cli.parse_args([f"{f}:2"]) == {"file": str(f), "line": 2, "end": None}
