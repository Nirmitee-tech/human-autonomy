# Body Layers Plan B: decisions taken during execution

Plan B (`2026-12-04-body-layers-B-skin-and-muscles.md`) ran subagent-driven. Wherever the spec and the plan left a
question open, or a task met something the plan did not foresee, Claude decided it and recorded the decision. These
are those decisions, in the order they were taken, each with what it costs if it was wrong. The spec stays the
authority; rework any of these freely.

| # | Decision | Why | Cost if wrong |
|---|---|---|---|
| R1 | The package redeclares `NEUTRAL_SUFFIX = '~neutral'` rather than importing it from the pipeline. | The package must not import `tools/pipeline`. | None: one constant in two places, both tested. |
| R2 | The skin seam check counts only edges that were interior in the source skin FJ2810. | Otherwise it fails on the source's own openings (eyes, mouth). | None. |
| R3 | `--out-suffix` keeps working; `--ratio`/`--error` now also need `--layer`. | Task 2's CLI rule. | One extra flag for variant builds. |
| R4 | Commit trailers stay as each subagent wrote them; no history rewrite. | They name the model that made the commit. | Cosmetic inconsistency. |
| R5 | Generated layers use one order everywhere: the proposal is sorted (parts by id, mesh ids sorted). | A reorder-only rules change could pass the freshness check yet change outputs. | None: deterministic either way. |
| R6 | See-through drawing order is skeleton, organs, arteries, veins, nervous, lymphatic, muscles, skin: skin last. | Spec §9.7 says skin last; the plan's order would hide see-through nerves and lymph behind skin. | Renumbered render orders only. |
| R7 | The skin regions and neutral groin use methods other than the plan's (facing test plus joint cut planes; a minimum cut along the creases; a thin-plate fill). | The plan's methods rendered wrongly on the real mesh; the spec binds the outcome. | Rework of the region and patch code. |
| R8 | The genital zone includes a 4–8 mm band of thigh and pubic skin, hidden with it. | Avoids a visible ridge at the patch rim. | A tap on that band names genital skin. |
| R9 | The groin e2e test taps one sixth of the canvas above the centre. | The neutral patch is U-shaped; the centre lands on thigh skin. | Test fragility at other viewports. |
| R10 | A part's focus box includes the boxes of its `~neutral` variants, always. | A tap on the patch reports Skin of pelvis, so focusing it must frame the patch. | Pelvis focus frames a little more of the crotch when genitals are shown. |
| R11 | The native demo bundles `skin.glb` (and later `muscles.glb`). | Otherwise the skin toggle fails offline on the phone. | One asset entry each. |
| R12 | (Replaced by R12′.) Synonyms only from a part's own match or sided hops. | — | Removed valid synonyms from 60 parts; reverted. |
| R12′ | Part text keeps hopping up to 3 FMA is-a levels; a wrong broader concept is dropped by curation (`text-skip.csv` `node` rows), e.g. Uberon "skin of limb". | Ancestor synonyms such as "disc" and "permanent" are true category terms search relies on. | A few skin parts have no description. |
| R13 | (Replaced by R13′.) Concept-less right-side muscle meshes join a right-sided FMA concept. | — | FMA has none for them. |
| R13′ | Each of the 11 concept-less right-side muscle meshes joins the part of its left mirror's unsided concept (e.g. External intercostal muscle), through a new `add_mesh` override with a measured mirror check. | The unsided concept already covers both sides; no ids invented. | A tap on either side names the unsided muscle. |
| R14 | The tendon of the right levator palpebrae superioris sits beside its muscle, in the muscle's parent group. | An id cannot be both a part and a group (plan wording defect). | None. |
| R15 | Six ligaments and six coincident mirrored pelvic-floor copies are excluded; the levator ani portions sit in "Muscle of trunk". | Ligaments are not muscles; the copies are duplicates. | A few meshes absent, each with a stated reason. |
| R16 | Muscle regions follow FMA ancestry literally: trapezius, deltoid and pectoralis major are "Upper limb". | The spec says region comes from ancestry; anatomy texts group them so. | Region labels some users find surprising. |
| R17 | The muscle claim also covers meshes under Musculature (muscle sets: the hand's interossei and lumbricals, levatores costarum, four spinal sets). | Hands and back would otherwise have visible gaps. | 18 meshes under set-named parts. |
| R18 | A `move_mesh` override fixes two pairs whose side labels BodyParts3D swapped (flexor pollicis brevis, middle pharyngeal constrictor); a test checks every left/right muscle lies on its side. | Tapping the right thumb must not say "Left". | One more override kind. |
| R19 | The muscle claim also covers Segment of skeletal muscle, which adds the adductor minimus. | The spec gives skeletal muscles to the muscles layer; Plan C's gate would trip on it. | Two parts placed by hand. |
| R20 | The side test measures surface area (≤1% beyond 2 mm), not every vertex. | Eight meshes carry sub-millimetre specks across the midline but are not swapped. | A swap confined to <1% of area would go unseen (none exist). |
| R21 | The muscles build welds vertices by position before simplifying (later limited to a 60° crease angle). | Ratio and error alone could not get under 8 MB. | Smoothing across gentle creases on muscles. |
| R22 | The "selected muscle wins the tap" e2e test sets muscles to 0.3 and taps once as a control first. | At default opacity the test could not tell selection from none. | None. |
| R23 | The tarball size limit is 20 MB for Plan B. | Plan C raises it with its layers. | One number. |
| R24 | An effective layer opacity of 0 means its parts are neither drawn nor tappable, except selected or highlighted parts. | A slider at 0 that still catches taps surprises everyone. | A dev wanting an invisible-but-tappable layer must use a tiny opacity. |
| R25 | Several final-review items go to Plan C's carry-over instead of this fix wave (see `2026-12-04-body-layers-C-carryover.md`). | They are Plan C prerequisites or phone-check work. | Plan C starts with a longer first task. |
| R26 | Two minor findings of the last re-check are parked into Plan C's carry-over: the see-through shader now compiles on first use, and the README's `layerOpacities` signature differs from the export. | Neither breaks behaviour; there is no second fix wave. | A possible one-off hitch on the first see-through toggle on a phone; a doc mismatch until Plan C. |

## Renders of the neutral groin

Spec §9.5a asks for neutral-groin renders in the report. They are in `docs/superpowers/renders/body-layers-B/`:
the whole body front view, and close views of the neutral patch.
