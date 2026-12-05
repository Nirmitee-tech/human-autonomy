# Body Layers Plan C: decisions taken during execution

Plan C (`2026-12-04-body-layers-C-organs-and-vessels.md`) ran subagent-driven. Wherever the spec and the plan left a
question open, or a task met something the plan did not foresee, Claude decided it and recorded the decision. These
are those decisions, in the order they were taken, each with what it costs if it was wrong. The spec stays the
authority; rework any of these freely.

| # | Decision | Why | Cost if wrong |
|---|---|---|---|
| C1 | In the organ rules' real-data test, "non-vascular" means not matched by the vessel claim classes and name rule. | The organs task ran before the vessel rules existed. | One test redefinition. |
| C2 | The fail-gate test asserts `unassigned = 0` and `assigned + excluded = 2234`; byte-identical duplicates count inside `excluded`. | The plan's sum counted duplicates twice. | None. |
| C3 | A region test whose exact FMA label is absent uses the nearest real label of the same vessel or organ. | Labels in the plan were from memory. | A slightly different test case (none was needed). |
| C4 | Only segmental bronchi are paired for the lung fit; lobar and trunk nodes are not. | Pairs must name the same airway in both sources. | None. |
| C5 | Both epididymides are `sensitive`, beside the spec's list. | They sit in the scrotum with the testes and would show through the neutral groin. | Two parts hidden by default. |
| C6 | `report.json`'s assignment section may change when a layer gets rules before it is built. | It counts every rule set, built or not; the freshness test tracks it. | None. |
| C7 | The palette lookup checks the part's own id first, then its group path. | The spleen is a part directly under the root. | None. |
| C8 | The duodenum sits in Small intestine, not straight under Alimentary system. | FMA and anatomy agree; the plan's table was wrong. | One row. |
| C9 | `regionAt` gains a pelvis rule: a point nearest a thigh segment but medial to that hip joint and no lower than 0.10 m below the pubic symphysis is Pelvis. All 16 organ Pelvis overrides became redundant and were removed. | Genitals, low gut loops and pelvic vessels were called Lower limb. | Four upper-thigh veins needed overrides back to Lower limb. |
| C10 | Every Heart part has side `midline`. | "Right ventricle" names a chamber, not a body side. | A side filter shows heart parts as midline. |
| C11 | Mesh FJ1825 ("Stria terminalis", unsided concept) is filed as "Right stria terminalis" FMA72939, in code (`MESH_CONCEPT`). | Its mesh is 93% right of the midline; an override row cannot create a part that has no mesh. | One brain part with the wrong side. |
| — | Task 3 judgement calls: the urethra is `sensitive` (its mesh reaches 0.0675 m below the pubic symphysis); the external ear is an organs part (the skin mesh has no auricles); the eyebrow is excluded (facial hair); the optic chiasm and tracts stay in Brain; the epiglottis is Neck; two mislabelled colliculus brachia (FJ1735, FJ1736) swap sides. | Measured or rendered at the time; details in ATTRIBUTION.md and the README. | Small: one part each. |
| C12 | Both deferent ducts are `sensitive`. | With the testes hidden they dangled below the groin, visible through the skin. | The pelvic part of each duct is hidden by default too. |
| C13 | Vessels are `sensitive` when their FMA label names the penis, testis or testicular, scrotum, spermatic or pampiniform, or when they reach into the scrotum. | Vessels into the scrotum would dangle like the ducts. | See C25. |
| C14 | The lung fit is a rigid pose from airway landmarks, then a per-axis scale (each factor within 0.75–1.25), then a smooth RBF warp (at most 40 mm, support at least 80 mm, no flipped triangles). The gates are unchanged. | No similarity transform could fit: BodyParts3D's airways are taller (212 against 172 mm) while its chest is shallower, so the plain fit poked 12–32 mm through the ribs. The spec leaves the warp method to the builder. | The lungs' proportions differ from HuBMAP's by up to 16% on an axis; ATTRIBUTION.md records the change. |
| C15 | HuBMAP's lung-level `VH_M_hilum_R` and `VH_M_hilum_L` are dropped. | They exactly duplicate the per-lobe hilum pieces. | None. |
| C16 | 19 airway pairs, not 20. | HuBMAP has no separate left posterior bronchus. | None. |
| C17 | Penetration depth is measured to the outer surface of each lung, not to fissure faces between lobes. | Otherwise depths near fissures read too shallow and the gates would be lenient. | None. |
| C18 | The pose pairs each airway origin with a point 50 mm along its tree. | Origins alone gave an unstable rotation (24.6° leave-one-out swing, now 13.7°). | None known. |
| C19 | The fitted lungs are cached in `.cache`, keyed by content. | The fit takes about 58 s. | Cache-key logic to maintain (see C36). |
| C20 | The fit sorts its input points before sampling. | The fit depended on the order of the curation rows. | The lobes changed once; the gates were re-checked. |
| C21 | The lung gate inputs (ribs, heart walls, diaphragm, airway sides) live in `src/lungs/`, shared by the build and the tests. | One definition, no drift. | None. |
| C22 | Gaps up to 6 mm between lobes count as fissures (was 2 mm). | The stricter reading of C17. | The gates have less margin; they still pass. |
| C23 | The warp's flip check skips zero-area triangles. | A degenerate input triangle would stop the warp at once. | None. |
| C24 | ATTRIBUTION.md describes the lung placement as it was done (rigid pose, per-axis factors, warp), not as a "similarity fit". | The plan's wording was no longer true. | None. |
| C25 | The geometric arm of C13 also needs the lowest point within 0.10 m below, and in front of, the pubic symphysis. Result: 10 penile and testicular vessels are sensitive. | Applied literally, C13 hid six knee arteries and a gluteal vein. | A scrotal vessel outside those bounds would show. |
| C26 | Meshes FJ2041 and FJ2044 are filed under the right renal anterior segmental branches. | BodyParts3D labels them a lung artery, but they sit at the right kidney. | Two kidney arteries misnamed, if the label was right. |
| C27 | Vessels named after an organ's side (coronary, hepatic, portal, gastric) keep the side their FMA name gives. The README says so. | It follows FMA; body side would need a second rule. | A side filter may include a vessel lying across the midline. |
| C28 | Generated CSV headers name the real rules file (`vessels.ts` for arteries and veins). | The header pointed to a missing file. | None. |
| C29 | The sensitive-vessel e2e test focuses FMA21354, not FMA20818. | The centre of FMA20818's frame falls between twin arteries. | None. |
| C30 | Task 9 ran no e2e tests. | It changed no renderer or demo code; this kept the demo up for the user. | None: later tasks and the final check ran e2e. |
| C31 | The catalog's `version` field stays 1. | It is a data-format number, not the package version; `VERSION` and package.json are 0.2.0. | None. |
| C32 | The native demo withholds only bundled layers that are not ready. Female, nervous and lymphatic go to the viewer, which reports `model-unavailable`. | A fix round had hidden those reports. | None. |
| C33 | The exported attribution string says the models are adapted from BodyParts3D and HuBMAP (CC BY 4.0) and links to this version's ATTRIBUTION.md on jsDelivr. | CC BY 4.0 asks that changes be indicated and the licence be reachable; end users never see ATTRIBUTION.md. | A longer credits line; the link works only once 0.2.0 is published. Not legal advice. |
| C34 | The external ear's default colour is the skin tone `#e0b49a`. | It was the only organ part without one, and ears look like skin. | None. |
| C35 | `report.json` lists the thyroid gland under `layers.organs.missing`. | Spec §4 requires it. | None. |
| C36 | The lung cache key also hashes the lung gates, the airway pairs and the text of `src/lungs/*.ts`. | A forgotten manual version bump would make warm and cold builds differ. | Editing any lung source file refits once (about a minute). |
| C37 | The skin layer has no ears; the README says so. | The BodyParts3D skin mesh has no auricles; the ears ship as the organs part "External ear". | A skin-only body has no ears. Moving the ears into the skin layer is the user's call. |
