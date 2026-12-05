# Female skeleton track (work in progress)

This folder builds the adult female skeleton described in
`docs/superpowers/specs/2026-12-03-skeleton-viewer-design.md` section 9.8.
It is a spike: the scripts below work on real data, but they have no tests yet
and nothing here feeds the package build.

## Status (5 Dec 2026)

| Step | State |
|---|---|
| HuBMAP female model v1.10 downloaded and its bones listed | done |
| Visible Human Female CT downloaded (1,734 slices, 1 mm) | done |
| CT stacked into two 3D scans (exam 370 head to mid-thigh, exam 371 legs) | done |
| Hands and arms in view (spec gate) | passed, checked by eye on a projection image |
| TotalSegmentator run on both scans | done |
| Bone masks turned into surfaces: 63 bones from exam 370 | done, 61 closed |
| CT aligned to HuBMAP (T1-T12 + sacrum, rigid) | done: 0.70-0.86 mm median per vertebra, sacrum 2.25 mm |
| Denver lower-body STL set | blocked: the site shows a Cloudflare check, download it by hand in a browser |
| Merge sources into one skeleton, render it | next |
| Skull bones, forearms, hands, toes (template fit of male bones) | not started |
| Tests for these scripts | not written |

Known points:
- She has six lumbar vertebrae. TotalSegmentator knows five, so its lumbar labels can be off by one. Take L1-L6 from HuBMAP.
- TotalSegmentator `total` has no tibia, fibula, patella or foot labels. Those come from HuBMAP (knee region) and Denver.
- Both femurs are cut where exam 370 ends and exam 371 begins, so the CT femurs are open shapes.
- The CT patient record carries only an anonymous research ID; no personal data is stored in this repo.

## Data (not in git, all under `tools/female/.cache/`)

| File | Where from | Terms |
|---|---|---|
| `3d-vh-f-united.glb` | https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb | CC BY 4.0 |
| `vhf-ct/normalCT/*.fre`, `vhf-ct/normalCTHeaders/*.txt` | https://data.lhncbc.nlm.nih.gov/public/Visible-Human/Female-Images/radiological/normalCT/index.html (and `normalCTHeaders/`) | NLM terms: free, credit "Courtesy of the U.S. National Library of Medicine" |
| Denver Final 3D STL Models | https://digitalcommons.du.edu/visiblehuman/1/ , "Download Final 3D STL Models" (87.8 MB) | CC BY 4.0 |

## Run

```bash
cd tools/female
uv venv --python 3.11 .cache/venv && . .cache/venv/bin/activate
uv pip install TotalSegmentator pydicom scikit-image trimesh
python scripts/ct_headers.py .cache/vhf-ct/normalCTHeaders > .cache/ct-headers.json
python scripts/ct_to_nifti.py .cache/vhf-ct/normalCT .cache/ct-headers.json .cache/nifti
TotalSegmentator -i .cache/nifti/vhf-ct-exam370.nii.gz -o .cache/seg370 --device mps   # about 90 s on an M-series Mac
TotalSegmentator -i .cache/nifti/vhf-ct-exam371.nii.gz -o .cache/seg371 --device mps
python scripts/masks_to_meshes.py .cache/seg370 .cache/meshes370
python scripts/masks_to_meshes.py .cache/seg371 .cache/meshes371
python scripts/align_ct_to_hubmap.py .cache/3d-vh-f-united.glb .cache/meshes370 .cache/align-370-to-hubmap.json
```

Use `--device cpu` (slow) or `gpu` off a Mac.
