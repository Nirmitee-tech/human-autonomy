"""Command line: python -I -m female <command> ..."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from female import body, ct, ctbones, ctwarp, export, fetch, hubmap, legs, limbs, muscles, skin, skull, thorax


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="female")
    sub = ap.add_subparsers(dest="command", required=True)
    p = sub.add_parser(
        "fetch", help="download the NLM VHF CT slices and headers and HuBMAP's united female GLB and crosswalk"
    )
    p.add_argument("cache", type=Path, help="the cache dir (.cache): nlm-vhf-ct/ and hubmap-vh-f/ go under it")
    p.add_argument("--workers", type=int, default=8, help="parallel downloads (default 8)")
    p = sub.add_parser("ct", help="convert the NLM Visible Human Female CT slices into NIfTI volumes")
    p.add_argument("cache", type=Path, help="nlm-vhf-ct cache dir (normalCT/ and headers/)")
    p.add_argument("out", type=Path)
    p.add_argument("--spacing", type=float, default=0.9375, help="in-plane mm (default: the torso's own)")
    p = sub.add_parser("ctbones", help="clean TotalSegmentator ribs, split costal cartilage, mesh the CT bones")
    p.add_argument("seg", type=Path, help="TotalSegmentator multilabel NIfTI (total task)")
    p.add_argument("out", type=Path)
    p = sub.add_parser(
        "ctwarp", help="warp the male ribs, clavicles, scapulae and humeri onto her CT ones (smooth bones, her shape)"
    )
    p.add_argument("ctbones", type=Path, help="the ctbones step's output (her CT bones, RAS-mm PLYs)")
    p.add_argument("bp3d_dir", type=Path, help="BodyParts3D OBJ dir (.../isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99)")
    p.add_argument("out", type=Path)
    p = sub.add_parser("hubmap", help="place HuBMAP's female bones in the CT frame, one fit per region")
    p.add_argument("glb_dir", type=Path, help="hubmap-vh-f cache dir (3d-vh-f-united.glb and crosswalk-united.csv)")
    p.add_argument("seg", type=Path, help="TotalSegmentator multilabel NIfTI (total task)")
    p.add_argument("out", type=Path)
    p = sub.add_parser("skull", help="warp the male skull bones, teeth and hyoid onto the female CT skull")
    p.add_argument("seg", type=Path, help="TotalSegmentator multilabel NIfTI (total task)")
    p.add_argument("bp3d_dir", type=Path, help="BodyParts3D OBJ dir (.../isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99)")
    p.add_argument("out", type=Path)
    p.add_argument(
        "--ct", type=Path, help="CT volume (HU): fits the hyoid to its bone, and is drawn behind the QC pictures"
    )
    p = sub.add_parser(
        "limbs", help="her forearms and hands: one rigid scaled copy of the male's per arm, the right the left's mirror"
    )
    p.add_argument("ct", type=Path, help="CT volume (HU), series 370")
    p.add_argument("seg", type=Path, help="TotalSegmentator multilabel NIfTI (total task) of that CT")
    p.add_argument("bp3d_dir", type=Path, help="BodyParts3D OBJ dir (.../isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99)")
    p.add_argument("out", type=Path)
    p.add_argument(
        "--ctbones", type=Path, help="ctbones output dir, for humerus_left/right.ply (default: <out>/../ctbones)"
    )
    p = sub.add_parser(
        "legs",
        help="her legs and feet: HuBMAP's leg bones refitted on the stitched CT, one rigid scaled male foot per leg",
    )
    p.add_argument("ct370", type=Path, help="CT volume (HU), series 370 (head to mid-thigh)")
    p.add_argument("seg", type=Path, help="TotalSegmentator multilabel NIfTI (total task) of series 370")
    p.add_argument("ct371", type=Path, help="CT volume (HU), series 371 (mid-thigh to feet)")
    p.add_argument("bp3d_dir", type=Path, help="BodyParts3D OBJ dir (.../isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99)")
    p.add_argument("out", type=Path)
    p.add_argument(
        "--hubmap", type=Path, help="hubmap output dir, for the placed leg bones (default: <out>/../hubmap-placed)"
    )
    p = sub.add_parser(
        "thorax", help="fit the male costal cartilages 1-7 between her (warped) ribs and sternum (run ctwarp first)"
    )
    p.add_argument("--derived", type=Path, default=export.DERIVED_DIR, help="the steps' outputs (.cache/derived)")
    p.add_argument("--bp3d", type=Path, default=export.BP3D_DIR, help="BodyParts3D OBJ dir (the male bones)")
    p = sub.add_parser(
        "export", help="re-pose every bone to the male stance, gate the result and write the source zip (out/)"
    )
    p.add_argument("--derived", type=Path, default=export.DERIVED_DIR, help="the steps' outputs (.cache/derived)")
    p.add_argument("--bp3d", type=Path, default=export.BP3D_DIR, help="BodyParts3D OBJ dir (the male bones)")
    p.add_argument("--out", type=Path, default=export.OUT_DIR, help="where the zip goes (default: tools/female/out)")
    p.add_argument("--qc", type=Path, help="export.json and the pictures (default: <derived>/export)")
    p = sub.add_parser("muscles", help="build the CT gluteal muscles in the exported skeleton pose")
    p.add_argument("--derived", type=Path, default=export.DERIVED_DIR)
    p.add_argument("--report", type=Path, help="skeleton export.json (default: <derived>/export/export.json)")
    p.add_argument("--out", type=Path, default=export.OUT_DIR / "vhf-gluteals-v1.zip")
    p = sub.add_parser("skin", help="carry HuBMAP's female skin onto the exported skeleton (his feet below the ankles)")
    p.add_argument("--derived", type=Path, default=export.DERIVED_DIR)
    p.add_argument("--hubmap", type=Path, help="HuBMAP's united GLB (default: <derived>/../hubmap-vh-f/)")
    p.add_argument("--bp3d", type=Path, default=export.BP3D_DIR, help="BodyParts3D OBJ dir (his skin and foot bones)")
    p.add_argument("--report", type=Path, help="skeleton export.json (default: <derived>/export/export.json)")
    p.add_argument("--out", type=Path, default=export.OUT_DIR / "vhf-skin-v1.zip")
    p = sub.add_parser(
        "body", help="map his body onto hers for the parts she lacks, and pose HuBMAP's parts only she has (run skin first)"
    )
    p.add_argument("--derived", type=Path, default=export.DERIVED_DIR)
    p.add_argument("--hubmap", type=Path, help="HuBMAP's united GLB (default: <derived>/../hubmap-vh-f/)")
    p.add_argument("--bp3d", type=Path, default=export.BP3D_DIR, help="BodyParts3D OBJ dir (his body)")
    p.add_argument("--out", type=Path, default=export.OUT_DIR, help="where the two zips go (default: tools/female/out)")
    args = ap.parse_args(argv)
    if args.command == "fetch":
        done = fetch.run(args.cache, workers=args.workers)
        print(f"{len(done['fetched'])} file(s) downloaded, {len(done['skipped'])} already present -> {args.cache}")
    elif args.command == "ct":
        ct.convert(args.cache, args.out, args.spacing)
    elif args.command == "ctbones":
        ctbones.run(args.seg, args.out)
    elif args.command == "ctwarp":
        report = ctwarp.run(export.load_bones(), args.ctbones, args.bp3d_dir, args.out)
        print(f"{len(report) - 1} bones -> {args.out}")
    elif args.command == "hubmap":
        hubmap.run(args.glb_dir, args.seg, args.out)
    elif args.command == "skull":
        skull.run(args.seg, args.bp3d_dir, args.out, args.ct)
    elif args.command == "limbs":
        limbs.run(args.ct, args.seg, args.bp3d_dir, args.out, args.ctbones or args.out.parent / "ctbones")
    elif args.command == "legs":
        legs.run(
            args.ct370, args.seg, args.ct371, args.bp3d_dir, args.hubmap or args.out.parent / "hubmap-placed", args.out
        )
    elif args.command == "muscles":
        muscles.run(args.derived, args.report or args.derived / "export" / "export.json", args.out)
    elif args.command == "export":
        report = export.run(args.derived, args.bp3d, args.out, args.qc)
        for warning in report["warnings"]:
            print(f"warning: {warning}")
        print(f"{report['zip']}\nsha256 {report['sha256']}  ({report['zip_bytes']} bytes)")
    elif args.command == "skin":
        glb = args.hubmap or args.derived.parent / "hubmap-vh-f" / "3d-vh-f-united.glb"
        report = args.report or args.derived / "export" / "export.json"
        result = skin.run(args.derived, glb, args.bp3d, report, args.out)
        print(f"{args.out}\n{json.dumps(result, indent=2)}")
    elif args.command == "body":
        glb = args.hubmap or args.derived.parent / "hubmap-vh-f" / "3d-vh-f-united.glb"
        print(json.dumps(body.run(args.derived, args.bp3d, glb, args.out), indent=2))
    elif args.command == "thorax":
        rows = export.load_bones()
        d = args.derived
        for r in thorax.run(rows, d, args.bp3d, d / "thorax").values():
            gaps = {k: g["gap_mm"] for k, g in r["gaps"].items()}
            print(
                f"{r['name']}: scale {r['scale']}, turn {r['roll_deg']} deg, piece p95 {r['piece_p95_mm']} mm, gaps {gaps}"
            )
