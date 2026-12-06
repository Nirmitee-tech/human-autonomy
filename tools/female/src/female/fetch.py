"""Download the female track's inputs into the cache (`python -I -m female fetch <cache>`).

- The NLM Visible Human Female normal CT: the 1,734 slices (`nlm-vhf-ct/normalCT/c_vfNNNN.fre.Z`, N = 1001...2734)
  and their text headers (`nlm-vhf-ct/headers/c_vfNNNN.txt`), the layout `female.ct.convert` reads.
- HuBMAP's united female v1.10: `hubmap-vh-f/3d-vh-f-united.glb` and the crosswalk, saved as
  `hubmap-vh-f/crosswalk-united.csv` (the name `female.hubmap.run` opens). Both are pinned by sha256.

A file already present is skipped (a pinned one only if its sha256 matches; one that does not is fetched afresh).
Each download goes to `<name>.part` and is renamed into place only once complete (and, if pinned, checked), so an
interrupted run leaves no half file under the final name.
"""

from __future__ import annotations

import hashlib
import shutil
import urllib.request
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

CT_BASE = "https://data.lhncbc.nlm.nih.gov/public/Visible-Human/Female-Images/radiological/"
CT_FIRST, CT_LAST = 1001, 2734  # 1,734 slices: series 370 (1001-1985) and 371 (1986-2734)
HUBMAP_BASE = "https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/"
# cache name -> (upstream name, sha256)
HUBMAP_FILES = {
    "3d-vh-f-united.glb": ("3d-vh-f-united.glb", "95f0c3d2f918582608692ca1139e8bdb18c147a16470e9ee9af8b276bd77c422"),
    "crosswalk-united.csv": ("crosswalk.csv", "2a367d3ad8c1cf1b083c884aed7d99fb3b504d482e1e49570ecdb4f03c84d55f"),
}
USER_AGENT = "female-skeleton-build/1.0"
ATTEMPTS = 3


class FetchError(RuntimeError):
    """A download failed, or a pinned file does not match its sha256."""


@dataclass(frozen=True)
class Download:
    url: str
    dest: Path
    sha256: str | None = None  # pinned files only


def plan(cache: Path) -> list[Download]:
    """Every file the female track downloads, in order: the CT slices and headers, then HuBMAP's two files."""
    cache = Path(cache)
    ct = cache / "nlm-vhf-ct"
    out = []
    for n in range(CT_FIRST, CT_LAST + 1):
        out.append(Download(f"{CT_BASE}normalCT/c_vf{n}.fre.Z", ct / "normalCT" / f"c_vf{n}.fre.Z"))
        out.append(Download(f"{CT_BASE}normalCTHeaders/c_vf{n}.txt", ct / "headers" / f"c_vf{n}.txt"))
    for name, (upstream, sha) in HUBMAP_FILES.items():
        out.append(Download(HUBMAP_BASE + upstream, cache / "hubmap-vh-f" / name, sha))
    return out


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def urllib_fetcher(url: str, dest: Path) -> None:
    """Write `url`'s body to `dest` (a generic User-Agent, nothing else sent)."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as res, open(dest, "wb") as f:
        shutil.copyfileobj(res, f)


def _present(d: Download) -> bool:
    if not d.dest.is_file() or d.dest.stat().st_size == 0:
        return False
    return d.sha256 is None or sha256_of(d.dest) == d.sha256


def _get(d: Download, fetcher: Callable[[str, Path], None]) -> None:
    part = d.dest.with_name(d.dest.name + ".part")
    for attempt in range(1, ATTEMPTS + 1):
        try:
            fetcher(d.url, part)
            break
        except Exception as e:  # noqa: BLE001 - any transport error is retried, then reported
            part.unlink(missing_ok=True)
            if attempt == ATTEMPTS:
                raise FetchError(f"{d.url}: {e}") from e
    if not part.is_file() or part.stat().st_size == 0:
        part.unlink(missing_ok=True)
        raise FetchError(f"{d.url}: empty download")
    if d.sha256 is not None:
        actual = sha256_of(part)
        if actual != d.sha256:
            part.unlink()
            raise FetchError(f"{d.url}: sha256 {actual}, expected {d.sha256} (the upstream file changed?)")
    part.replace(d.dest)


def run(
    cache: Path, fetcher: Callable[[str, Path], None] = urllib_fetcher, workers: int = 8
) -> dict[str, list[str]]:
    """Download every file of `plan(cache)` not already present. Returns the files fetched and skipped (paths
    relative to `cache`). Raises FetchError, after the other downloads, naming every file that failed."""
    cache = Path(cache)
    todo, skipped = [], []
    for d in plan(cache):
        (skipped if _present(d) else todo).append(d)
    for d in todo:
        d.dest.parent.mkdir(parents=True, exist_ok=True)
    errors = []

    def one(d: Download) -> None:
        try:
            _get(d, fetcher)
        except FetchError as e:
            errors.append(str(e))

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        list(pool.map(one, todo))
    if errors:
        raise FetchError(f"{len(errors)} download(s) failed: " + "; ".join(sorted(errors)))
    return {
        "fetched": [str(d.dest.relative_to(cache)) for d in todo],
        "skipped": [str(d.dest.relative_to(cache)) for d in skipped],
    }
