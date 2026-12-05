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
   the teeth and the hyoid ride along, and with `--ct` the hyoid is then fitted rigidly to its own bone in the CT
   (it has no label). The gate is on the female's outer skull surface to the nearest warped bone, p95: at most
   2.5 mm over the vault (from 10 mm above the nasion up) and 3.5 mm over the face, skull base and mandible; the
   warp's Jacobian determinant must stay in [0.5, 2]. `skull.json` (fits, regional and per-bone distances, the
   gate, the hyoid fit, the bite) and front and side QC pictures are always written; the RAS-mm PLYs, one per bone
   (`<BodyParts3D file ID>.ply`), only when every gate passes (old ones are removed first). `--ct` also draws the
   CT behind the QC pictures. The code: `warp.py` (generic registration, reused for the limbs) and `skull.py`.
5. `.venv/bin/python -I -m female limbs .cache/derived/ct/vhf-ct-370.nii.gz .cache/derived/totalseg-370.nii.gz ../pipeline/.cache/bp3d-isa-obj/isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99 .cache/derived/limbs --ctbones .cache/derived/ctbones`
   builds her forearms and hands from the male BodyParts3D ones (per side: radius, ulna, 8 carpals, 5 metacarpals
   and 14 phalanges). The code is `limbs.py` (the arms) and `chain.py` (the generic articulated fit).
   - **Shipped: one rigid copy per arm** (`fit_rigid_group`). The whole male group is kept in his own arrangement
     (straight fingers; Task 6 re-poses the limbs to the male stance anyway). It is scaled by her left humerus's
     length over his (0.953; her right humerus is cut off by the scan), and placed by its radius and ulna.
     - The left pair is fitted rigidly to her left forearm, starting from her two forearm shafts. Gate: the pair's
       surface to her bone, p95 at most 5 mm.
     - The left arm is then seated at its elbow (`seat_elbow`): the whole group is translated, at most 15 mm, so
       that its radius's and ulna's gaps to `humerus_left.ply` match the male template's gaps times the scale
       (`elbow_targets`, measured on the BodyParts3D humerus, radius and ulna). The fit of the pair alone does not
       fix how far along her forearm it sits.
       - Elbow gate: each gap within 2 mm of its target, and no radius or ulna point more than 1 mm inside the
         humerus. "Inside" is a signed distance: the distance to the nearest dense surface sample, negative behind
         that sample's outward face.
     - The right is the shipped (seated) left arm mirrored through the CT frame's x = 0, then moved by the rigid
       transform that `ctbones.mirror_fit` found for the right humerus. The transform is recovered exactly from
       `humerus_left.ply` and `humerus_right.ply` (`--ctbones`, default `<out>/../ctbones`), so both elbows keep one
       humerus-to-forearm relation. The scan cuts her right forearm off, and Task 6 re-poses each forearm about its
       elbow anyway, so her CT forearm's angle never reaches the product.
     - The right's check is on the elbow: the shipped `humerus_right.ply`, which carries the right arm's elbow, must
       end within 15 mm of her TotalSegmentator `humerus_right`. "End" is the middle of each humerus's surface over
       its last 20 mm along its long axis, at the lower end. The right forearm's angle to her visible right forearm
       is recorded, not gated. The right's own elbow gaps pass the same elbow gate. The right ships only if the left
       does.
   - `arm_bone_mask`: one arm's forearm and hand bone, HU > 200 below the elbow (the lowest point of the
     TotalSegmentator humerus, plus 30 mm for the olecranon).
     - Labelled bone (hips, femurs, sacrum...) is left out, but only its label's largest piece. TotalSegmentator has
       no hand classes and calls some hand bones sacrum, L2, L3 or humerus.
     - Streaks and wires are opened away.
     - What is left is kept only if it joins her forearm by gaps of at most 6 mm (her hands rest on her thighs).
   - `scan_view`: in a slice where her body reaches the scan's edge (at her elbows), truncation streaks run 20 mm in
     from it. That band is neither fitted nor judged.
   - QC only, not shipped, run after the shipped PLYs are written: each bone is also fitted on its own with
     `chain.fit_chain`, a generic articulated fit that the feet reuse. The per-bone gates are p95 at most 2.5 mm, 3.5 mm for the carpals; results go to `per_bone_qc` in
     `limbs.json`.
     - Bones fall into groups, each placed as a whole and then fitted bone by bone with rigid ICP, starting from
       the parent turned about their joint.
     - For an arm the groups are the forearm (on her shafts) and the hand (hung from the radius, placed by its
       palm).
   - Outputs:
     - `limbs.json`: the scale, each arm's fit and gate, and the per-bone QC.
     - Front and side pictures of each shipped arm over the CT of that arm's bone.
     - A PLY (`<BodyParts3D file ID>.ply`, RAS mm) for each bone of an arm that passes its gate or check. The
       command fails, after writing the rest, if an arm does not.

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
  shaft (files ≈1350–1550). Both elbows touch the scan's edge, and the slices there carry truncation streaks
  (HU 200–700) up to about 20 mm in from it; the right forearm runs along the edge down to about S = −680 mm. Both
  hands are fully in view. She lies with her hands on the front of her thighs, fingers curled; some hand and wrist
  bones carry stray TotalSegmentator labels (sacrum, L2, L3 on the right; humerus on the left).
- **Head.** The upper jaw has no teeth; the lower jaw keeps only its front teeth (incisors and canines). The mouth
  hangs open by about the height of the missing upper teeth. TotalSegmentator's `skull` label is the whole skull:
  cranium, face, mandible and the teeth there are. The hyoid is in the CT but has no `total` label.
