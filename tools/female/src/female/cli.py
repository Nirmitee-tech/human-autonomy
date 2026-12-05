"""Command line: python -I -m female <command> ..."""

from __future__ import annotations

import argparse
from pathlib import Path

from female import ct, ctbones


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="female")
    sub = ap.add_subparsers(dest="command", required=True)
    p = sub.add_parser("ct", help="convert the NLM Visible Human Female CT slices into NIfTI volumes")
    p.add_argument("cache", type=Path, help="nlm-vhf-ct cache dir (normalCT/ and headers/)")
    p.add_argument("out", type=Path)
    p.add_argument("--spacing", type=float, default=0.9375, help="in-plane mm (default: the torso's own)")
    p = sub.add_parser("ctbones", help="clean TotalSegmentator ribs, split costal cartilage, mesh the CT bones")
    p.add_argument("seg", type=Path, help="TotalSegmentator multilabel NIfTI (total task)")
    p.add_argument("out", type=Path)
    args = ap.parse_args(argv)
    if args.command == "ct":
        ct.convert(args.cache, args.out, args.spacing)
    elif args.command == "ctbones":
        ctbones.run(args.seg, args.out)
