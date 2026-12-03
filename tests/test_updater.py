from litediff import updater


def test_parse_version():
    assert updater.parse_version("v0.4") == (0, 4)
    assert updater.parse_version("LiteDiff 0.4.1") == (0, 4, 1)
    assert updater.parse_version("v1.0.0") == (1,)
    assert updater.parse_version("nincs") == ()


def test_is_newer():
    assert updater.is_newer("v0.5", "0.4")
    assert updater.is_newer("v0.10", "0.9")
    assert updater.is_newer("v0.4.1", "0.4")
    assert not updater.is_newer("v0.4", "0.4")
    assert not updater.is_newer("v0.4.0", "0.4")
    assert not updater.is_newer("v0.3", "0.4")
    assert not updater.is_newer("latest", "0.4")


def test_wait_for_pid_without_flag_returns():
    updater.wait_for_pid(["LiteDiff.exe"])
    updater.wait_for_pid(["LiteDiff.exe", "--wait-pid", "x"])
