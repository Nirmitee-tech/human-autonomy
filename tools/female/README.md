# tools/female: female skeleton assembly

Builds the female skeleton's source meshes in the same frame and naming as the male ones (design spec §9.8).
These are Python tools. The TypeScript pipeline in `tools/pipeline` then treats their output like any other
source.

The skeleton is assembled from the Visible Human Female's own bones (age 59), from two sources, plus male template
bones from BodyParts3D fitted to her CT where her own are missing, unusable or too rough to ship as traced:

| Source | What we take | Licence |
|---|---|---|
| HuBMAP HRA, 3D Reference Organ Set for United, Female v1.10 (made from her data) | Vertebrae C1–L6, discs, sacrum, coccyx, sternum and manubrium, femurs, patellae, tibiae, fibulae; the skin; the lungs, reproductive organs, mammary glands and uterine vessels | CC BY 4.0 |
| NLM Visible Human Female CT | Both hip bones, the six gluteal muscles, and the body the templates are fitted to: among it her segmented ribs, costal cartilages, clavicles, scapulae and humeri (the right humerus her left, mirrored: the scan cuts it off), onto which the male ones are warped | NLM Terms and Conditions: credit "Courtesy of the U.S. National Library of Medicine" |
| BodyParts3D 4.0 (the male model's bones) | Templates fitted to her CT: skull bones, teeth, hyoid, ribs, costal cartilages, clavicles, scapulae, humeri, forearms and hands, feet; the skin of the feet; and carried onto her: muscles but the gluteals, organs and vessels | CC BY 4.0 |
| Denver (Andreassen et al. 2023) | Nothing yet: their files were not available, so loading their leg and foot bones (and, later, leg muscles) is a follow-up | CC BY 4.0 |

TotalSegmentator (Apache-2.0) is used as a build tool, with the free `total` task only.

## The source zip is a build artefact

The skeleton exporter writes `out/vhf-skeleton-v3.zip`: the bones the pipeline builds `assets/female/young/skeleton.glb` from.
It is git-ignored and not committed. `tools/pipeline/sources.json` pins it by sha256 (`vhf-skeleton`, a `localPath`
for now).

- **Not byte-reproducible elsewhere.** The steps are deterministic on one machine, but another machine is not expected
  to make the same bytes: TotalSegmentator's result depends on its device (`mps`, `gpu` or `cpu`) and on the library
  versions (pinned in `requirements.txt`), and a small difference in the segmentation moves every fit after it. A zip
  built elsewhere gets a new sha256; check its gates and pictures before pinning it.
- **Hosting.** Once the zip is hosted, `sources.json` gets its `url` in place of the `localPath`, and every machine's
  skeleton build uses that one file (`pnpm pipeline:fetch` downloads and checks it like any other source). Where to
  host it is still to be decided.
- **Until then** only a machine that has the zip can rebuild the skeleton. Without it, `pnpm pipeline:fetch` skips
  it with a notice, `pnpm pipeline:build` stops and says how to make it, and the pipeline tests that run a full build
  (the freshness check, the end-to-end build and the budget gates) are skipped; the tests of the committed models and
  catalogs still run.

## Setup

You need Python 3.12 with [uv](https://docs.astral.sh/uv/), `gzip` (it decompresses the CT's Unix-compress `.Z`
files, on macOS and Linux alike), and the repository set up as `CONTRIBUTING.md` describes.

1. **BodyParts3D first.** The template steps read the male bones from `tools/pipeline/.cache/bp3d-isa-obj/`. At the
   repository root, run `pnpm install` and then `pnpm pipeline:fetch`. On a fresh clone it downloads every source but
   this zip, which it skips with a notice (`[vhf-skeleton] skipped: ... is not built yet`). That is expected: the
   steps below make it.
2. **The Python tools:**

   ```bash
   cd tools/female
   uv venv .venv --python 3.12 && uv pip install --python .venv/bin/python -r requirements.txt -e .
   ```

Downloads and intermediate files live in `tools/female/.cache/` (git-ignored, about 2 GB). Step 1 fills the first two:

- `nlm-vhf-ct/`: the 1,734 CT slices (`normalCT/c_vf1001.fre.Z` … `c_vf2734.fre.Z`) and their text headers
  (`headers/c_vf1001.txt` …), from `https://data.lhncbc.nlm.nih.gov/public/Visible-Human/Female-Images/radiological/`
  (its `normalCT/` and `normalCTHeaders/`).
- `hubmap-vh-f/`: `3d-vh-f-united.glb` and the crosswalk (`crosswalk.csv` upstream, saved as `crosswalk-united.csv`,
  the name the `hubmap` step opens) from
  `https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/`, both pinned by sha256 in
  `fetch.py`.
- `denver-vhf/` (not used yet; the follow-up): the Denver "Final 3D STL Models" and "Aligned CT DICOM" zips. The
  site is behind Cloudflare, so download these in a browser from https://digitalcommons.du.edu/visiblehuman/1/.

## Steps

Run each step from `tools/female` with `.venv/bin/python -I` (the flag ignores `PYTHONPATH`; the `female` package is
installed editable). Tests: `.venv/bin/python -I -m pytest -q`. The steps run in this order; each reads what the ones
before it wrote under `.cache/derived/`.

1. `.venv/bin/python -I -m female fetch .cache` downloads the CT slices and headers and HuBMAP's two files (above). A
   file already there is skipped (a HuBMAP file only if its sha256 matches; one that does not is fetched again), so a
   run that stops can simply be run again. A HuBMAP download that does not match its pin is not kept, and the command
   fails, naming it.
2. `.venv/bin/python -I -m female ct .cache/nlm-vhf-ct .cache/derived/ct` writes one NIfTI volume per CT series.
3. Segment series 370 with TotalSegmentator's `total` task:

   ```bash
   .venv/bin/TotalSegmentator -i .cache/derived/ct/vhf-ct-370.nii.gz -o .cache/derived/totalseg-370.nii.gz --ml -ta total -d mps
   ```

   `-d` picks the device: `mps` on Apple silicon, `gpu` on an NVIDIA GPU, `cpu` otherwise (much slower). The shipped
   zip was made with `mps`; another device may segment a little differently (see above). The first run downloads the
   model weights into `TOTALSEG_HOME_DIR` (default `~/.totalsegmentator`); the `config.json` there has a
   `send_usage_stats` setting, on by default.
4. `.venv/bin/python -I -m female ctbones .cache/derived/totalseg-370.nii.gz .cache/derived/ctbones` meshes her CT
   bones (`ctbones.py`): each rib's stray pieces go to the rib they touch (or are dropped); TotalSegmentator's one
   costal-cartilage class is split by the nearest rib into cartilages 1–7 of each side; the clavicles, scapulae and
   left humerus keep their largest piece; and the right humerus, cut off by the scan, is her left one mirrored and
   fitted onto what the scan holds of it (`mirror_fit`). It writes one RAS-mm PLY per bone, named by its `bones.csv`
   `source_key`, and `ctbones.json`. The two CT hip bones ship as traced. The atlas ilia stop above the lower pelvic ring. For the other bones, step 9 warps the male bones onto them, step 10
   reads the cartilage pieces, and the `limbs` step the humeri.
5. `.venv/bin/python -I -m female hubmap .cache/hubmap-vh-f .cache/derived/totalseg-370.nii.gz .cache/derived/hubmap-placed`
   fits each region of HuBMAP's bones (pelvis + lumbar, thoracic, cervical, sternum, each femur) onto the CT, fails
   if a region's own-fit RMS exceeds its gate, and writes one RAS-mm PLY per bone plus `placement.json` (each
   region's RMS, gate and transform, and which region placed each bone). The tibiae, fibulae and patellae take
   their femur's fit here; step 8 refits all eight leg bones on her stitched CT. HuBMAP's femur is open at the knee:
   its condyles' articular surfaces are patches of their own (each condyle's front, back and distal face), which
   `extract` merges into the femur, and it has a flat hole at each epicondyle (where the collateral ligaments attach),
   which `extract` caps (`cap_flat_holes`: a fan from the rim's middle). The seams between the patches and the femur
   stay open by a millimetre or two.
6. `.venv/bin/python -I -m female skull .cache/derived/totalseg-370.nii.gz ../pipeline/.cache/bp3d-isa-obj/isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99 .cache/derived/skull --ct .cache/derived/ct/vhf-ct-370.nii.gz`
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
7. `.venv/bin/python -I -m female limbs .cache/derived/ct/vhf-ct-370.nii.gz .cache/derived/totalseg-370.nii.gz ../pipeline/.cache/bp3d-isa-obj/isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99 .cache/derived/limbs --ctbones .cache/derived/ctbones`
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
         that sample's outward face (and behind every sample about as near: where a blade such as the scapula's
         thins to nothing, the samples of its two faces are equally near a point beside it).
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
8. `.venv/bin/python -I -m female legs .cache/derived/ct/vhf-ct-370.nii.gz .cache/derived/totalseg-370.nii.gz .cache/derived/ct/vhf-ct-371.nii.gz ../pipeline/.cache/bp3d-isa-obj/isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99 .cache/derived/legs --hubmap .cache/derived/hubmap-placed`
   builds her legs and feet (`legs.py`; the stitch in `stitch.py`). The Denver meshes are not used (their files were
   not available); loading them is a follow-up.
   - **The stitch** (`stitch.stitch_371`) moves series 371 into the 370 frame. The series barely overlap (see below), so
     her femur bridges them: HuBMAP's femur (as step 5 placed it) is fitted to her femur in both series at once
     (her TotalSegmentator femur in 370, her leg's bone in 371), and her shaft must run on across the cut.
     - Her leg's bone in 371 (`leg_bone_mask`): HU > 200 on its side of the midline, kept by `limbs.joined_bone`
       (as the arm's), each axial slice's holes filled. Her left big toe crosses the midline by up to 10 mm, 3-6 mm
       from her right foot, so a sliver of it goes with the right leg (seen in the right leg's pictures). Nothing is
       fitted to it.
     - Starts: 371's cut onto 370's, overlapping by 0 to 200 mm in steps of 25; the best ICP fit of the femur's
       part below the cut onto her 371 bone wins.
     - Then rounds of: each femur refitted on her femur in both series; the stitch refitted on two terms weighted
       alike, the femur on her 371 bone and her shaft across the cut. For the second, each series' femur surface
       within 10 mm of the cut (less the 3 mm at the cut, which the meshing rounds off) is slid along the shaft into
       the heights the other series holds, and only the miss across the shaft counts.
     - Both legs are stitched together, then each alone; a leg goes alone only if the joint stitch fits it more than
       10% worse (RMS) than its own (her legs moved between the scans). How far the two stitches place each leg apart
       (at its knee, in mm, and in turn) is recorded.
     - Gates, per leg: her shaft across the cut, RMS at most 1.5 mm; the bridging femur to her bone in 371, RMS at
       most 2.0 mm; and the gap the stitch leaves between 370's last slice and 371's first at her femur, at most
       3 mm either way (1 mm is the next slice; negative, the series overlap). Along her shaft a femur fits about as
       well a few mm up or down; the series were scanned one after the other, so they meet, and a gap or an overlap
       gives such a slide away.
   - **Leg bones**: HuBMAP's femur, patella, tibia and fibula (as step 5 placed them) are each refitted rigidly on
     their own onto her bone in the stitched CT, the way step 5 fits (`hubmap._fit`). Gates, own-fit RMS: femur,
     tibia and fibula at most 2.0 mm, patella 2.5 mm.
   - **Feet: one rigid copy per foot** of the male BodyParts3D foot (7 tarsals, 5 metatarsals, 14 phalanges and
     the sesamoids: 27 parts, 28 meshes), in his arrangement, like the arms:
     - scaled by her tibias' length over his (`limbs._length` of surface samples for both: hers of her CT bone
       surface that is her fitted tibia's, his of the BodyParts3D tibia), averaged over the sides whose tibia passes;
     - placed by its talus and calcaneus on her rear foot (`fit_foot`): her leg's bone up to 40 mm above her
       tibia's lowest point, less what lies within 1.5 mm of her fitted tibia and fibula.
       - Starts (`foot_starts`): the male tibia and fibula fitted onto hers at the scale carry his foot, turned about
         her ankle by -80..40 degrees and tilted by ±15.
       - The pose: from each start a two-way similarity fit of the pair (free size); the nearest gives the turn and
         place, and her rear foot's own size (`free_scale`, recorded). Then that pose at the scale is refined by a
         rigid fit of the pair (`limbs.fit_rigid_group`). A rigid fit at a size that is not hers, started from the
         turns alone, settles lopsided (snug on one side, loose on the other).
       - Gate: the pair's surface to her bone, p95 at most 6 mm, before seating (controller ruling R25: her rear
         foot is larger than the scale makes his, which alone costs about 1.5 mm; the gate is for a foot placed
         astray). The pair's distances at her own size are recorded too (`free_scale_bone_to_ct`).
       - Her feet are larger than this scale makes them: her talus and calcaneus fit the male pair at about 1.08
         times his size (`free_scale`), the tibia ratio is 0.91, so the shipped feet are about 15% smaller than
         hers.
     - seated at the ankle (`joints.seat_joint`, shared with the elbow): the whole foot translated, at most 15 mm,
       so that its talus's gaps to her fitted tibia and fibula match the male's talus-tibia and talus-fibula gaps
       times the scale. Gate: each gap within 2 mm of its target, and no point of any foot bone more than 1 mm
       inside the tibia or fibula.
   - What ships: each leg bone that passes, if its leg's stitch passes; a foot if its tibia and fibula ship and it
     passes its own gates. A foot that cannot be placed at all (no foot bone below her tibia, no talus...) fails on
     its own, its error recorded; the legs still ship.
   - Outputs (`.cache/derived/legs/`): `legs.json` (the stitch and its residuals, each bone's fit and gate, the
     scale, each foot's fit, seat and gates); front and side pictures of each leg over the stitched CT of its bone
     (`legs-<side>-<view>.png`); one `<source_key>.ply` (RAS mm, 370 frame) per bone that ships. A foot part of two
     male meshes (the sesamoids, `FJ3372 FJ3376`) is one PLY of both, named by the whole key, as skull and limbs
     would. These leg PLYs supersede step 5's for the eight leg bones. Everything an earlier run wrote is removed
     first, so a run that stops on an error leaves neither PLYs nor `legs.json`. The command fails, after writing
     the rest, if a bone does not ship.
9. `.venv/bin/python -I -m female ctwarp .cache/derived/ctbones ../pipeline/.cache/bp3d-isa-obj/isa_BP3D_4.0_obj_99/isa_BP3D_4.0_obj_99 .cache/derived/ctwarp`
   makes her ribs, clavicles, scapulae and humeri smooth (`ctwarp.py`). Step 4's meshes are her shape, but marching
   cubes on 0.94 mm voxels leaves them rough: the median angle between a vertex's normal and the mean of its
   neighbours' (`ctwarp.roughness`) is about 9 degrees as the export would ship them, against 1.5-4 for the male
   bones. Each is replaced by the male BodyParts3D bone warped onto it, as step 6 warps the skull: a two-way
   similarity fit, then coherent point drift (`warp.warp_group`). The bone keeps his mesh and takes her shape; the
   right humerus is warped onto her left mirrored (step 4's `humerus_right.ply`).
   - How stiff: `ctwarp.SETTINGS` (kernel width 30-60 mm, smoothness weight 0.5-10, two or three passes) are tried
     from the least stiff, and the first whose result passes every gate is kept, so each bone follows her shape as
     closely as the gates allow.
   - Gates: her surface to the warped bone's and back (it must cover all of hers, so it keeps her length and
     curvature), outer surfaces, p95 at most 2.5 mm (a scapula 3.0: its blade is thin); roughness median at most 5
     degrees; the warp's Jacobian determinant in [0.3, 2.5] (`ctwarp.JACOBIAN_RANGE`, wider than the skull's [0.5, 2]:
     her lower ribs are shorter than his and are shortened along their length, her first ribs are broader).
   - Two named exceptions (`ctwarp.P95_EXCEPTIONS`, each with its accepted value, the value measured and the reason)
     excuse the warped bone's p95 to her surface, for that bone only and up to that value; its coverage of her
     surface keeps the common limit:
     - the left scapula (`VF0004`), 4.4 mm (measured 4.393): her TotalSegmentator label misses part of the thin
       supraspinous plate and the superior angle, which the CT shows as bone, so the template lies on bone that her
       surface leaves out;
     - the left first rib (`VF0015`), 2.6 mm (measured 2.596): the male rib head reaches about 3 mm beyond hers.
   - Outputs (`.cache/derived/ctwarp/`): one `<BodyParts3D file ID>.ply` (RAS mm) per bone that passes;
     `ctwarp.json` (per bone: the similarity, every setting tried with its numbers, the kept one's distances both
     ways, roughness, Jacobian and gate, and her CT mesh's roughness as it would have shipped); `ctwarp-front.png`
     (front and back, her CT bones beside the warped ones, a failing bone red). A bone that no setting passes is
     written to `failed/` (the closest fit, for inspection; the export does not read it) and the command fails after
     writing the rest.
10. `.venv/bin/python -I -m female thorax` fits the male costal cartilages 1-7 of each side between her ribs (step 9's)
    and sternum (`thorax.py`). Her segmented cartilages are rough CT traces, and 6 and 7 stop 17-70 mm short of her
    (HuBMAP) sternum, so all 14 rows of `bones.csv` are templates. The fit follows her own cartilages 1-5 loosely (her
    piece's distance to the template: p50 about 1-4 mm, p95 up to 14 mm), and her first cartilages come out short (the
    template at about 0.4 of his size): her rib-1 label runs almost to the manubrium, so little of her first
    cartilage is left as cartilage. `thorax.json` records each fit's scale, turn and her piece's p50 and p95.
    - His ends: where his cartilage meets his rib, and where it meets his sternum. Hers: where her rib meets her own
      (segmented) cartilage piece; and the point where a ray leaves her sternum, from the middle of her sternum at the
      same share of its length as his end has along his, in the direction his end lies from the middle of his.
    - The similarity taking his ends onto hers (scale: her ends' distance over his), turning his cartilage the least
      way; then the turn about the line between her ends (the one rigid motion that keeps both) that lays it closest
      to her piece (trimmed mean of her piece's distances to it).
    - Two choices differ from the simplest reading:
      - The sternal end follows his attachment direction (the ray), not the sternum point nearest her rib end. The
        nearest point lands on the sternum's back corner, about 8 mm off in the synthetic test.
      - The refinement is that one-degree-of-freedom turn, not a free rigid fit. A free fit slides the ends, and the
        junction gate judges the ends.
    - Outputs (`.cache/derived/thorax/`): one `<BodyParts3D file ID>.ply` (RAS mm) per cartilage, `thorax.json` (each
      fit's ends, scale, turn, her piece's distances, its gaps to her rib and sternum) and `thorax-front.png`. They are
      gated by the export's junction gate.
11. `.venv/bin/python -I -m female export` re-poses every bone to the male stance and writes the source zip,
    `out/vhf-skeleton-v3.zip` (git-ignored: a build artefact). The code is `repose.py`, `thorax.py` (the ribs) and
    `export.py`; the options (`--derived`, `--bp3d`, `--out`, `--qc`) default to the paths above.
    - **Inputs**: one PLY per row of `bones.csv` (`export.source_path`): the ribs, clavicles, scapulae and humeri
      from `ctwarp/`, the complete hip bones from `ctbones/`, every lower-limb bone from `legs/` (superseding step 5's eight leg bones), HuBMAP's other bones
      from `hubmap-placed/`, the head's templates from `skull/`, the forearms' and hands' from `limbs/`, the 14 costal
      cartilages from `thorax/`. Every row must find its file.
    - **Triangles**: each bone is simplified (quadric decimation, `fast-simplification`, its coincident corners welded
      first) to at most its male counterpart's triangle count, and no fewer than 2,000. Her sixth lumbar vertebra and
      its disc take his fifth's; her coccyx, which he has not, 2,000. The pipeline simplifies by a ratio, so a bone
      larger than his would weigh more in the GLB.
    - **Ribs** (`thorax.seat_ribs`): each rib's gap to its thoracic vertebra is brought to his rib's.
      - Ribs 1-10 are turned, at most 3 degrees, about where they meet their costal cartilage (ribs 1-7) or about
        their far end (ribs 8-10, whose cartilage is not their own). This is `joints.seat_turn`, the rotating form of
        the joint seat.
      - The floating ribs 11 and 12 have no anterior attachment to keep, so they are moved instead, at most 15 mm
        (`joints.seat_joint`). A turn about their far end moves the head across the rib, and their vertebra may lie
        along it.
    - **Re-pose** (`repose.repose`, in RAS mm, against the male BodyParts3D bones):
      - The root: one rigid transform (no scale) for every bone, her hip bones and sacrum fitted onto his (centroids
        paired, then ICP of their surfaces). Her coccyx rides with them.
      - The thorax: the rotation of the rigid fit of her T1-T12, sternum and manubrium onto his, spread equally over
        her six lumbar levels. Each lumbar vertebra and the disc under it, with everything above, is turned about that
        disc's centroid by its share, bottom to top. The thorax carries T1-T12 and their discs, the ribs, cartilages,
        sternum, manubrium, clavicles and scapulae, and the neck, the head and the arms.
      - The head: likewise, its skull bones fitted onto his, spread over her seven cervical levels. The atlas, which
        has no disc, turns about where it meets the axis. The head carries the skull bones, teeth and hyoid.
      - A level's share over 6 degrees is applied in full but recorded (`capped`) and printed as a warning.
      - Then, per side, from the trunk outwards, each segment is turned as one rigid body about its proximal joint:
        the femur (with the patella, which rides on its trochlea) about the hip; the tibia and fibula about the knee;
        the foot (all its bones, a scaled copy of his) about the ankle; the shoulder girdle (the clavicle and scapula)
        about the sternoclavicular joint; the humerus about the shoulder; the forearm and hand (a scaled copy of his)
        about the elbow. Its children carry its turn before getting their own.
      - The shoulder girdle: in the CT her shoulders are shrugged (the clavicles rise about 27 degrees, his about 11),
        and the thorax's bend alone keeps that. The girdle's axes are the clavicle's, so the turn lays her clavicle
        along his and the scapula and arm follow it. A clavicle is too round to say how far it is rolled, so the roll is
        the one that brings her scapula nearest the way his lies. The turn lays the scapula over her ribcage where his lies over
        his, so it may end inside a rib: lowering a rigid girdle about the sternoclavicular joint swings the scapula's
        inferior angle toward the spine, into the ribs (her right one by up to 4 mm). And her left scapula sits
        about 8 mm off her clavicle's acromial end (his 2.3 mm). So, in turn, each only if still needed
        (`repose.Clear`, `joints.seat_clear`):
        - The seat: if the acromioclavicular junction is out of its gate (below), the scapula, with the arm hanging
          from it, is translated, at most 10 mm, toward his gap there, keeping it at most 1 mm inside every rib. The
          clavicle stays.
        - The turn: if the scapula reaches more than 1 mm inside a rib of its side, it is turned, with the arm, about
          the acromioclavicular joint (where the clavicle's acromial end meets the scapula, `joints.contact_centre`):
          the least turn, at most 10 degrees (`joints.CLEAR_TURN_MAX_DEG`, about a third of that joint's range), that
          leaves it at most 1 mm inside every rib, with the acromioclavicular junction within its gate.
        - The move: if the scapula is still in a rib, or the clavicle's junction with the manubrium is out of its gate,
          the girdle and the arm are moved: the shortest translation, at most 10 mm, that brings each within.
        - Each aims 0.2 mm inside its limit (the search samples the surfaces more sparsely than the gate measures
          them). Where not every limit can hold, the ribs hold in the seat and the junctions in the turn and the
          move, and the gate of what is left out fails.
      - The forearm and hand are then seated again at the elbow (`joints.seat_joint`, at most 15 mm). The targets are
        his radius's and ulna's gaps to his humerus, times the arms' scale. Turned to his direction, the forearm
        meets her own humerus at a slightly different angle than at his elbow.
      - Likewise the tibia and fibula, with the foot, are seated again at the knee. The target is his tibia's gap to
        his femur (her own bones, so unscaled).
      - The femur, with all below it, is seated again at the hip, first in the chain. Its gaps are measured both ways
        (`joints.joint_gaps(both=True)`). The target is
        his femur-to-hip-bone gap, but no deeper than 0.9 mm: his femoral head sits 1.2 mm into his hip bone, and the
        gate allows hers 1 mm.
      - A joint's centre is the sphere fitted to the "ball" bone's surface within 10 mm of its nearest approach to the
        other (the femoral and humeral heads, the clavicle's sternal end, the humerus's condyles, the femur's condyles,
        the talus's dome).
      - A turn lays the segment's principal axis (of its surface's second moments; the forearm's of its radius and
        ulna, the foot's of the whole foot) along his, pointing away from the joint, then turns it about that axis so
        that its secondary axis lies along his. The secondary axes' signs come from the surface's skew along the
        second and third axes. A scaled copy of his group gets his axes exactly, so it ends in his arrangement.
    - **Gates**, on the re-posed bones in BodyParts3D's frame; the zip is written only if all three pass:
      - Sides: every left bone's centroid at X > 0, every right one's at X < 0. A sided bone whose male counterpart's
        centroid lies within 10 mm of the midline (a nasal bone, an incisor) may also cross it by up to 2 mm. (In the
        CT pose her left big toe and sesamoids cross the midline.)
      - Junctions (72 pairs): each rib with its thoracic vertebra and (1-7) its costal cartilage; each cartilage
        (1-7) with the sternum or manubrium; the femur's head with the hip bone; the humerus's head with the scapula;
        the clavicle with the manubrium (sternoclavicular) and with the scapula (acromioclavicular); the radius and
        the ulna with the humerus; the tibia and the patella with the femur; the talus with the tibia and with the
        fibula.
        - The acromioclavicular gap is measured from the clavicle's acromial end: its lateral 15 mm along its own
          principal axis, the end nearer the scapula (`joints.bone_end`). The clavicle's nearest approach to the
          scapula is elsewhere, at the coracoid, some 35 mm medial of the joint; measured there, her left AC joint
          would pass with 8 mm open. His gap, for the limit, is measured the same way.
        - The gap (the least signed distance, `joints.joint_gaps`; negative where the bones overlap) must be at most
          the male template's own gap for that pair (measured on the BodyParts3D bones), times her scale for a scaled
          template (the arms' 0.953 at the elbow, the feet's 0.914 at the ankle; 1 otherwise), plus 2 mm, and never
          less than 3 mm.
        - At the hips, shoulders, the clavicle's two joints, elbows, knees and ankles, no point may reach more than
          1 mm inside the other bone, measured both ways (the deeper counts). His own clavicle sits about 3 mm into
          his manubrium; hers may sit at most 1 mm into hers, as at the hip.
      - Scapulae (`export.scapula_rib_gate`): no point of a scapula (its vertices and dense surface samples) more
        than 1 mm inside any rib of its side.
    - **Lateral origin.** After posing, the mean lateral coordinate of the atlas and sacrum defines the donor's
      midline for side checks and OBJ coordinates. The muscle export uses the same recorded frame.
    - **Zip**: one `<file_id>.obj` per row in BodyParts3D mm (`frames.RAS_TO_BP3D` after the re-pose), with the
      header lines the pipeline reads (`# File ID : VF0001`, `# Concept ID : <part_id>`, `# English name : <the male
      part's name>`, the two variants "Sixth lumbar vertebra" and "Intervertebral disk of sixth lumbar vertebra"),
      the row's source, source IDs, method, dataset and licence, then `v`, `vn` (a unit normal per vertex: an
      adjacent face's where its faces' normals cancel) and `f` lines; and `manifest.json`:
      `{file_id: {part_id, source, source_ids, method, dataset, licence, triangles, sha256}}`. The entries are sorted
      and stamped 1980-01-01, so the same bones give the same bytes.
    - A run first removes the zip of an earlier run, so a run that fails leaves none.
    - **Outputs** besides the zip (`.cache/derived/export/`), written whether or not the gates pass:
      - `export.json`: each input; its triangles in, its cap and out (and the totals, hers and his); each rib's seat;
        the root fit and the final transform of each bone; each bend's angles; each segment's turn, axes and seat, and the girdle's move off the ribs; each
        joint's centre in the CT, re-posed and in the male; the male junction gaps; every gate's numbers; the zip's
        sha256.
      - Its `shoulders` section, per side, hers and his (`export.shoulder_numbers`, in BodyParts3D's frame): the
        clavicle's elevation and backward sweep (its vertices' principal axis, laterally); the heights over the
        sternal notch (the manubrium's top) of the humeral head's centre (the mean of the humerus's vertices from its
        88th height percentile up) and of the scapula's top and bottom; the scapula's deepest reach into a rib; the
        acromioclavicular gap and depth from the clavicle's acromial end; her girdle's turn, whether a limit was past
        after it, her scapula's seat on the clavicle and turn about the acromioclavicular joint, the girdle's move; and
        how far her elbow's seat moved the forearm, against its limit.
      - Front, side and back pictures of her re-posed skeleton beside his (`export-<view>.png`).

## Bone table

`bones.csv` lists every female bone the plan produces: a permanent `file_id` (`VF0001`..., never renumbered; new bones
go at the end), the male FMA `part_id` (or a `variant:` ID), the `source` (`hubmap`, `ct`, `template`) with its
`source_key` (HuBMAP node without `VH_F_`, TotalSegmentator class, or the BodyParts3D file IDs of the male part,
space separated), and the `method`, `dataset` and `licence` strings the package model uses. The rows planned for the
Denver meshes (VF0045–VF0106) are now HuBMAP's leg bones and the male template's feet, at the same `file_id`s; the
Denver follow-up would switch them back.

A row's `dataset` and `licence` are those of the data its geometry comes from (ruling R43), and `export.source_ids`
gives its IDs there (the manifest's `source_ids`, the package's `sourceIds`):

| `source` | `method` | `dataset` / `licence` | Source IDs |
|---|---|---|---|
| `hubmap` | `registered-mesh` | `HuBMAP VH_F v1.10` / `CC BY 4.0` | the united GLB's node names: `VH_F_femur_L`, then a femur's six condyle patches merged into it |
| `ct` | `ct-segmentation` | `VHF CT` / `NLM Terms and Conditions` | `TotalSegmentator:hip_left` and `TotalSegmentator:hip_right` |
| `template` | `template-fit` | `BodyParts3D 4.0` / `CC BY 4.0` | the male part's BodyParts3D file IDs: `FJ3372`, `FJ3376` |

There is no exception: her right humerus (`VF0005`) is the male
right humerus warped onto that mirrored bone, a template like the rest.

## Female gluteal muscles

After the skeleton export, run `.venv/bin/python -I -m female muscles` here. This writes
`out/vhf-gluteals-v1.zip`. The left and right gluteus maximus, medius and minimus each have a separate
label in the same series 370 segmentation. The exporter meshes the largest connected component of each label,
smooths it, and blends the pelvis and femur pose transforms using each vertex's distance to the two bone surfaces.
This estimates the standing pose from a supine scan.

The archive records the skeleton source hash. The pipeline checks that hash before placing the muscles
with the skeleton's floor offset. The small reviewed archive lives in `sources/vhf-gluteals-v1.zip`,
pinned in `../pipeline/sources.json`. After updating that source and pin, run `pnpm pipeline:build` at the
repository root to regenerate the packaged model and per-part provenance.

## Female skin

After the skeleton export, run `.venv/bin/python -I -m female skin --out sources/vhf-skin-v1.zip` here (about 25
seconds; the same inputs give the same bytes). HuBMAP's skin is in the pose of her cryosections; the skeleton stands.

1. **Carrying.** Each vertex follows its nearest bone from one pose to the other, and the maps are blended along the
   surface. HuBMAP has no arm bones, so the arms' are laid along the skin's own centre lines, from the fingertips up.
   The shoulder blades and collarbones slide under the skin: they do not carry it.
2. **Head.** Fitted to the skin of her head in the CT, from the neck's place.
3. **Feet.** HuBMAP's toes are one block, so below a level cut 22 mm above the ankle the skin is the male's (FJ2810),
   scaled with her foot bones, and joined to her leg.
4. **Clearing.** The skin moves out where a bone has less than 2.5 mm over it, and the thighs in beside the hands.

The step stops unless the surface is closed, every bone is at least 1 mm under it, its volume is within 6% of
HuBMAP's and no hand is in the thigh. `.cache/derived/skin/skin.json` holds the numbers. The pipeline
(`src/female-skin.ts`) cuts the skin into regions and makes the neutral groin.

## Her muscles, organs and vessels

After the skin, run `.venv/bin/python -I -m female body` here (about 2 minutes; the same inputs give the same bytes).
Her own data has no muscles but the gluteals, few vessels, and organs that do not fit together: HuBMAP's colon would run
64 ml into its stomach. His parts do fit together, so they are carried onto her, and the parts only she has are added.
It writes two zips to `out/`; copy them to `sources/` and pin them in `../pipeline/sources.json`.

- **`vhf-body-map-v1.zip`: the map from his body to hers** (`body.py`, `inside.py`).
  1. **Bones and skin.** His bones are fitted to hers, one by one, and his skin to her skin. Points spread over both are
     the first map's control points: the smoothest map through them (biharmonic, held to 0.4 mm). Where two points would
     crush or tear what lies between them, one is left out. The bones leave the skin of his slim belly far under hers, so
     there the match starts on her skin, as far round from the middle of her front as it is from his: his midline meets
     hers.
  2. **Inside the trunk.** The skin's points give way to those of the muscle wall, found in her CT from the skin in: on
     the belly straight towards the spine, elsewhere square to the skin. Bowel behind a thin stretch of wall and breast
     tissue before the ribs are told from it, and no muscle is pressed onto a bone. Without enough of these points the
     organs' moves drag the belly muscles apart and to one side.
     His abdominal organs and heart are drawn onto TotalSegmentator's outlines of hers, his rectum onto HuBMAP's, and the
     lobes of his lungs onto hers. His bowel and bladder are pushed off her uterus, cervix and vagina. These moves are
     large, so they are made in twelve small steps, with the bones, discs and skin held still: made at once they would
     fold the tissue between.
  3. `.cache/derived/body/body.json` holds how closely each lands.
- **`vhf-parts-v1.zip`: her own parts** (`own.py`), from HuBMAP: the five lobes of her lungs, uterus, cervix, ovaries,
  uterine tubes, vagina, mammary glands, and the uterine arteries and veins, moved to the standing pose with the bones
  beside them.

The pipeline (`src/female-layers.ts`, `src/female-map.ts`) carries his simplified layers with the map, puts her own parts
in place of his, leaves out what only he has, and draws in what would lie outside her skin. It stops if a part starts
more than 20 mm outside. Each part's `models.female` says whether it is hers or his, fitted. **She has no urethra, ovarian
vessels or thyroid gland**: HuBMAP has none, and TotalSegmentator's thyroid is too rough.

## What the CT holds (checked 2026-12-05)

- **Two series.** Series 370 was scanned head first, from the top of the head to mid-thigh (files 1001–1985).
  Series 371 was scanned feet first, from the thighs to the feet (files 1986–2734). Series 371's table origin was
  reset, so its S coordinates restart. Each series is kept in its own frame.
  - They barely overlap: they meet at mid-thigh, 371's first slice (S = −82 mm in its frame) on 370's last
    (S = −1022 mm). Her femurs are cut there, with about 16 cm of each in 370 (head to mid-shaft) and 26 cm in 371.
  - The stitch (step 8) moves 371 by about (5.1, −1.5, −940.6) mm and turns it 1.4°; her legs kept their places
    relative to each other (one stitch fits both).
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
