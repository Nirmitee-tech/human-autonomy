"""`female fetch`: the download plan and the skip/pin logic, with a fake fetcher (no network in tests)."""

import hashlib

import pytest

from female import cli, fetch


def test_plan_lists_every_slice_header_and_pinned_hubmap_file(tmp_path):
    plan = fetch.plan(tmp_path)
    assert len(plan) == 2 * 1734 + 2
    by_dest = {d.dest.relative_to(tmp_path).as_posix(): d for d in plan}
    first = by_dest["nlm-vhf-ct/normalCT/c_vf1001.fre.Z"]
    assert first.url == (
        "https://data.lhncbc.nlm.nih.gov/public/Visible-Human/Female-Images/radiological/normalCT/c_vf1001.fre.Z"
    )
    assert first.sha256 is None
    assert by_dest["nlm-vhf-ct/headers/c_vf2734.txt"].url == (
        "https://data.lhncbc.nlm.nih.gov/public/Visible-Human/Female-Images/radiological/normalCTHeaders/c_vf2734.txt"
    )
    assert "nlm-vhf-ct/normalCT/c_vf1000.fre.Z" not in by_dest and "nlm-vhf-ct/normalCT/c_vf2735.fre.Z" not in by_dest
    glb = by_dest["hubmap-vh-f/3d-vh-f-united.glb"]
    assert glb.url == fetch.HUBMAP_BASE + "3d-vh-f-united.glb"
    assert fetch.HUBMAP_BASE == "https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/"
    assert glb.sha256 == "95f0c3d2f918582608692ca1139e8bdb18c147a16470e9ee9af8b276bd77c422"
    # the crosswalk is saved under the name female.hubmap.run opens
    cw = by_dest["hubmap-vh-f/crosswalk-united.csv"]
    assert cw.url == "https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/crosswalk.csv"
    assert cw.sha256 == "2a367d3ad8c1cf1b083c884aed7d99fb3b504d482e1e49570ecdb4f03c84d55f"


class FakeWeb:
    """Serves `body(url)` for every URL, recording the requests; pinned HuBMAP URLs serve `pinned[url]`."""

    def __init__(self, pinned=None, fail=()):
        self.pinned, self.fail, self.urls = pinned or {}, set(fail), []

    def __call__(self, url, dest):
        self.urls.append(url)
        if url in self.fail:
            raise OSError("connection reset")
        dest.write_bytes(self.pinned.get(url, url.encode()))


def _pin(monkeypatch, contents):
    """Pin HuBMAP's two files to the sha256 of small stand-in bodies; returns the fake web's pinned map."""
    files, pinned = {}, {}
    for name, (upstream, _) in fetch.HUBMAP_FILES.items():
        body = contents[name]
        files[name] = (upstream, hashlib.sha256(body).hexdigest())
        pinned[fetch.HUBMAP_BASE + upstream] = body
    monkeypatch.setattr(fetch, "HUBMAP_FILES", files)
    return pinned


def test_run_downloads_everything_then_skips_what_is_present(tmp_path, monkeypatch):
    monkeypatch.setattr(fetch, "CT_LAST", 1003)
    pinned = _pin(monkeypatch, {"3d-vh-f-united.glb": b"glb", "crosswalk-united.csv": b"node_name\n"})
    web = FakeWeb(pinned)
    done = fetch.run(tmp_path, fetcher=web, workers=2)
    assert len(done["fetched"]) == 3 * 2 + 2 and done["skipped"] == []
    assert (tmp_path / "nlm-vhf-ct" / "normalCT" / "c_vf1002.fre.Z").read_bytes().endswith(b"normalCT/c_vf1002.fre.Z")
    assert (tmp_path / "nlm-vhf-ct" / "headers" / "c_vf1003.txt").is_file()
    assert (tmp_path / "hubmap-vh-f" / "crosswalk-united.csv").read_bytes() == b"node_name\n"
    assert not list(tmp_path.rglob("*.part"))

    # a second run fetches nothing; a removed slice and a pinned file that no longer matches are fetched again
    (tmp_path / "nlm-vhf-ct" / "normalCT" / "c_vf1001.fre.Z").unlink()
    (tmp_path / "hubmap-vh-f" / "3d-vh-f-united.glb").write_bytes(b"stale")
    web.urls.clear()
    done = fetch.run(tmp_path, fetcher=web, workers=1)
    assert sorted(done["fetched"]) == ["hubmap-vh-f/3d-vh-f-united.glb", "nlm-vhf-ct/normalCT/c_vf1001.fre.Z"]
    assert len(done["skipped"]) == 3 * 2 + 2 - 2
    assert len(web.urls) == 2
    assert (tmp_path / "hubmap-vh-f" / "3d-vh-f-united.glb").read_bytes() == b"glb"


def test_a_pinned_file_that_does_not_match_is_not_kept(tmp_path, monkeypatch):
    monkeypatch.setattr(fetch, "CT_LAST", 1001)
    pinned = _pin(monkeypatch, {"3d-vh-f-united.glb": b"glb", "crosswalk-united.csv": b"csv"})
    web = FakeWeb({**pinned, fetch.HUBMAP_BASE + "crosswalk.csv": b"changed upstream"})
    with pytest.raises(fetch.FetchError, match=r"crosswalk\.csv: sha256 .* expected"):
        fetch.run(tmp_path, fetcher=web)
    assert not (tmp_path / "hubmap-vh-f" / "crosswalk-united.csv").exists()
    assert not list(tmp_path.rglob("*.part"))
    assert (tmp_path / "hubmap-vh-f" / "3d-vh-f-united.glb").read_bytes() == b"glb"  # the others still came


def test_a_failing_download_is_retried_then_named(tmp_path, monkeypatch):
    monkeypatch.setattr(fetch, "CT_LAST", 1001)
    pinned = _pin(monkeypatch, {"3d-vh-f-united.glb": b"glb", "crosswalk-united.csv": b"csv"})
    bad = fetch.CT_BASE + "normalCTHeaders/c_vf1001.txt"
    web = FakeWeb(pinned, fail={bad})
    with pytest.raises(fetch.FetchError, match=r"1 download\(s\) failed: .*c_vf1001\.txt: connection reset"):
        fetch.run(tmp_path, fetcher=web)
    assert web.urls.count(bad) == fetch.ATTEMPTS
    assert not (tmp_path / "nlm-vhf-ct" / "headers" / "c_vf1001.txt").exists()
    assert (tmp_path / "nlm-vhf-ct" / "normalCT" / "c_vf1001.fre.Z").is_file()


def test_cli_fetch(tmp_path, monkeypatch, capsys):
    seen = {}

    def fake_run(cache, workers):
        seen.update(cache=cache, workers=workers)
        return {"fetched": ["a"], "skipped": ["b", "c"]}

    monkeypatch.setattr(fetch, "run", fake_run)
    cli.main(["fetch", str(tmp_path), "--workers", "3"])
    assert seen == {"cache": tmp_path, "workers": 3}
    assert "1 file(s) downloaded, 2 already present" in capsys.readouterr().out
