# tools/female: female skeleton assembly

Builds the female skeleton's source meshes in the same frame and naming as the male ones (design spec §9.8).
These are Python tools. The TypeScript pipeline in `tools/pipeline` then treats their output like any other
source.

All three sources come from one woman, the Visible Human Female (age 59):

| Source | What we take | Licence |
|---|---|---|
| HuBMAP HRA, united female v1.10 | Vertebrae C1–L6, discs, sacrum, coccyx, hip bones, sternum and manubrium | CC BY 4.0 |
| Denver (Andreassen et al. 2023) | Leg and foot bones (and, later, leg muscles) | CC BY 4.0 |
| NLM Visible Human Female CT | Ribs, costal cartilage, clavicles, scapulae, humeri, skull, forearms, hands | NLM Terms and Conditions: credit "Courtesy of the U.S. National Library of Medicine" |

TotalSegmentator (Apache-2.0) is used as a build tool, with the free `total` task only.

## Setup

```bash
cd tools/female
uv venv .venv --python 3.12 && uv pip install --python .venv/bin/python -r requirements.txt -e .
```

Downloads and intermediate files live in `tools/female/.cache/` (git-ignored, about 2 GB):

- `nlm-vhf-ct/`: the 1,734 CT slices (`normalCT/c_vf1001.fre.Z` … `c_vf2734.fre.Z`) and their text headers
  (`headers/`), from `https://data.lhncbc.nlm.nih.gov/public/Visible-Human/Female-Images/radiological/`.
- `hubmap-vh-f/`: `3d-vh-f-united.glb` and `crosswalk.csv` from
  `https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/`.
- `denver-vhf/`: the Denver "Final 3D STL Models" and "Aligned CT DICOM" zips. The site is behind Cloudflare,
  so download these in a browser from https://digitalcommons.du.edu/visiblehuman/1/.

## Steps

Run each script with `.venv/bin/python -I` (the flag ignores `PYTHONPATH`; the `female` package is installed
editable). Tests: `.venv/bin/python -I -m pytest -q`.

1. `.venv/bin/python -I -m female ct .cache/nlm-vhf-ct .cache/derived/ct` writes one NIfTI volume per CT series.
2. `TotalSegmentator -i .cache/derived/ct/vhf-ct-370.nii.gz -o .cache/derived/totalseg-370.nii.gz --ml -ta total -d mps`
3. `.venv/bin/python -I -m female hubmap .cache/hubmap-vh-f .cache/derived/totalseg-370.nii.gz .cache/derived/hubmap-placed`
   fits each region of HuBMAP's bones (pelvis + lumbar, thoracic, cervical, sternum, each femur) onto the CT, fails
   if a region's own-fit RMS exceeds its gate, and writes one RAS-mm PLY per bone plus `placement.json` (each
   region's RMS, gate and transform, and which region placed each bone). The tibiae, fibulae and patellae take
   their femur's fit until the Denver bones replace them.
4. `.venv/bin/python -I -m female skull .cache/derived/totalseg-370.nii.gz ../pipeline/.cache/bp3d-isa-obj/isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99 .cache/derived/skull --ct .cache/derived/ct/vhf-ct-370.nii.gz`
   warps the male BodyParts3D head bones (22 skull bones, 28 teeth, the hyoid) onto the CT's `skull` label: a
   similarity fit, then coherent point drift (two passes, beta 40 mm, lambda 3), with the jaw (mandible and lower
   teeth) fitted and warped on its own and then shut until the teeth meet. Only the 22 skull bones drive the fit;
   the teeth and the hyoid ride along. It fails if the female's outer skull surface is more than 2.5 mm (p95) from
   the warped bones, or if the warp's Jacobian determinant leaves [0.5, 2]. Writes one RAS-mm PLY per bone
   (`<BodyParts3D file ID>.ply`), `skull.json` and front and side QC pictures (`--ct` draws the CT behind them).

## Bone table

`bones.csv` lists every female bone the plan produces: a permanent `file_id` (`VF0001`..., never renumbered; new bones
go at the end), the male FMA `part_id` (or a `variant:` ID), the `source` (`hubmap`, `ct`, `template`, `denver`) with
its `source_key` (HuBMAP node without `VH_F_`, TotalSegmentator class, BodyParts3D file ID, or Denver file stem), and
the `method`, `dataset` and `licence` strings the package model uses.

## What the CT holds (checked 2026-12-05)

- **Two series.** Series 370 was scanned head first, from the top of the head to mid-thigh (files 1001–1985).
  Series 371 was scanned feet first, from the thighs to the feet (files 1986–2734). Series 371's table origin was
  reset, so its S coordinates restart. Each series is kept in its own frame.
- **Field of view.** It changes within each series: 250, 370, 440 and 480 mm. Every slice is resampled onto a
  480 mm, 0.9375 mm grid.
- **Arms.** The patient's right humerus is cut off at the edge of the field of view along about 20 cm of its
  shaft (files ≈1350–1550). The left arm, both forearms and both hands are fully in view.
- **Head.** The upper jaw has no teeth; the lower jaw keeps only its front teeth (incisors and canines). The mouth
  hangs open by about the height of the missing upper teeth. TotalSegmentator's `skull` label is the whole skull:
  cranium, face, mandible and the teeth there are. The hyoid is in the CT but has no `total` label.
