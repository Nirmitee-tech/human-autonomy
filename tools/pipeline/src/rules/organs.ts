// The organ layer's rules (spec §9.1, §9.2, §9.5a): organs and their parts, placed in body-system groups by an ordered
// table of FMA is-a classes and FMA labels (FMA's part-of links place too few organs to rely on); one part per FMA
// concept. Bones, muscles, vessels and skin are organs in FMA too: only what the table names is claimed, and vessels
// are left for the artery and vein rules. These rules also exclude, for every layer, what spec §9.1 keeps out of all
// of them (spaces, nerves, ligaments and the like). What they cannot place is fixed in curation/organs-overrides.csv.
import { partCentroid, regionAt } from '../body-region.js';
import { sideFromName, type GroupRow } from '../curation.js';
import { HUBMAP_MESH_PREFIX, type BodyRegion, type Exclusion, type LayerPartRow, type LayerRules } from '../layer-rules.js';
import { LOBE_NODES, lobeSide } from '../lungs/hubmap.js';
import { collapseSingleChildGroups, isAChains } from './shared.js';

const ORGAN = 'FMA67498';
const HEART = 'FMA7088';
const BRAIN = 'FMA50801';
const RESPIRATORY_SYSTEM = 'FMA7158';
const RIGHT_LUNG = 'FMA7309';
const LEFT_LUNG = 'FMA7310';
const ALIMENTARY_SYSTEM = 'FMA7152';
const LIVER = 'FMA7197';
const SMALL_INTESTINE = 'FMA7200';
const LARGE_INTESTINE = 'FMA7201';
const URINARY_SYSTEM = 'FMA7159';
const GENITAL_SYSTEM = 'FMA7160';
const VISUAL_SYSTEM = 'FMA7191';
const ENDOCRINE_SYSTEM = 'FMA9668';
const THYMUS = 'FMA9607';
const SPLEEN = 'FMA7196';

/** The organ groups (spec §9.2) and their parents; the names are the FMA labels. */
const PARENT: Record<string, string | null> = {
  [ORGAN]: null,
  [HEART]: ORGAN,
  [BRAIN]: ORGAN,
  [RESPIRATORY_SYSTEM]: ORGAN,
  [RIGHT_LUNG]: RESPIRATORY_SYSTEM,
  [LEFT_LUNG]: RESPIRATORY_SYSTEM,
  [ALIMENTARY_SYSTEM]: ORGAN,
  [LIVER]: ALIMENTARY_SYSTEM,
  [SMALL_INTESTINE]: ALIMENTARY_SYSTEM,
  [LARGE_INTESTINE]: ALIMENTARY_SYSTEM,
  [URINARY_SYSTEM]: ORGAN,
  [GENITAL_SYSTEM]: ORGAN,
  [VISUAL_SYSTEM]: ORGAN,
  [ENDOCRINE_SYSTEM]: ORGAN,
  [THYMUS]: ORGAN,
};

/** A mesh matches when its concept is one of `classes` or below one (is-a), or its FMA label matches a pattern. */
interface Match {
  classes?: readonly string[];
  labels?: readonly RegExp[];
}

/** FMA labels matched whole. */
const exactly = (...names: string[]): RegExp[] => names.map((n) => new RegExp(`^${n}$`));

/** Brain tracts that FMA files as nerve trunks (under Segment of neural tree organ): the nerve exclusion lets them by. */
const BRAIN_TRACTS = [/^Optic chiasm$/, /^(Right|Left) optic tract$/];

/** A table row: its group, or for the bronchial trees the lung on the part's side. */
interface Placement extends Match {
  group: string | { right: string; left: string };
}

/** Evaluated in order; the first row that matches a mesh places it. */
const TABLE: Placement[] = [
  {
    group: HEART,
    classes: [
      'FMA86212', // Region of wall of heart: the atrial and ventricle walls
      'FMA7232', // Cusp of cardiac valve
      'FMA67598', // Leaf of cardiac valve
      'FMA268955', // Region of papillary muscle
    ],
  },
  {
    group: BRAIN,
    classes: [
      'FMA256237', // Segment of neuraxis: brain stem, cerebellum, lobes, gyri
      'FMA83143', // Cell part cluster of neuraxis: nuclei, white matter, commissures, striae
      'FMA83153', // Organ component of neuraxis: thalami, hypothalamus
      'FMA242770', // Region of wall of ventricular system of neuraxis: the choroid plexus
      'FMA84081', // Circumventricular organ of neuraxis: the pineal body
    ],
    labels: BRAIN_TRACTS,
  },
  { group: { right: RIGHT_LUNG, left: LEFT_LUNG }, classes: ['FMA68208'] }, // Pulmonary segment of bronchial tree
  {
    group: RESPIRATORY_SYSTEM,
    classes: [
      'FMA7409', // Bronchus: the main bronchi
      'FMA55108', // Laryngeal cartilage
      'FMA59502', // Nasal cartilage
    ],
    labels: exactly('Trachea', 'Epiglottis'),
  },
  {
    group: LIVER,
    classes: [
      'FMA15737', // Hepatovenous subsector: segments II to IX
      'FMA13361', // Lobe of liver: the caudate lobe
      'FMA71856', // Segment of biliary tree: the hepatic biliary tree's tributaries
    ],
    labels: exactly('Right hepatic duct', 'Left hepatic duct'),
  },
  { group: SMALL_INTESTINE, classes: ['FMA323907'], labels: exactly('Ileocecal junction', 'Duodenum') }, // Zone of small intestine (ruling C8: the duodenum is its first part)
  {
    group: LARGE_INTESTINE,
    classes: [
      'FMA14540', // Segment of large intestine: the colon's parts and the rectum
      'FMA15041', // Taenia coli
    ],
    labels: exactly('Appendix'),
  },
  {
    group: ALIMENTARY_SYSTEM,
    classes: [
      'FMA9597', // Salivary gland
      'FMA59762', // Gingiva
    ],
    labels: exactly(
      'Tongue', 'Lip', 'Esophagus', 'Stomach', 'Gallbladder', 'Common hepatic duct', 'Cystic duct', 'Pancreas',
      'Pancreatic duct', 'Pancreatic duct tree', 'Parenchyma of pancreas',
    ),
  },
  {
    group: URINARY_SYSTEM,
    classes: [
      'FMA7203', // Kidney
      'FMA9704', // Ureter
    ],
    labels: exactly('Urinary bladder', 'Urethra'),
  },
  {
    group: GENITAL_SYSTEM,
    classes: [
      'FMA19386', // Seminal vesicle
      'FMA19234', // Deferent duct
      'FMA18255', // Epididymis
      'FMA7210', // Testis
    ],
    labels: exactly('Prostate', 'Glans penis', 'Corpus cavernosum of penis', 'Corpus spongiosum of penis'),
  },
  {
    group: VISUAL_SYSTEM,
    classes: [
      'FMA58238', // Cornea
      'FMA58269', // Sclera
      'FMA58298', // Choroid
      'FMA58235', // Iris
      'FMA58241', // Lens
      'FMA58827', // Vitreous body
      'FMA58431', // Corona ciliaris
      'FMA58604', // Optic part of retina
      'FMA59101', // Lacrimal gland
      'FMA86195', // Segment of lacrimal duct: canaliculi, sacs, nasolacrimal ducts
      'FMA59086', // Tarsal plate of eyelid
    ],
  },
  { group: ENDOCRINE_SYSTEM, classes: ['FMA9604'], labels: exactly('Pituitary gland') }, // Adrenal gland
  { group: THYMUS, classes: ['FMA71193'] }, // Lobe of thymus
  // Lymphatic organs never get the lymphatic system as a group (spec §9.2). The skin mesh has no auricle (ruling in the
  // Task 3 report, from a render), so the external ear ships here.
  { group: ORGAN, labels: exactly('Spleen', 'External ear') },
];

/** The groups the table places parts in: each stays even with one child, as the group of its organ or system. */
const TABLE_GROUPS = new Set(TABLE.flatMap((r) => (typeof r.group === 'string' ? [r.group] : [r.group.right, r.group.left])));

/** An exclusion class: a matching mesh is excluded (its reason prefixed with its label), unless `except` names it. */
interface ExclusionRule extends Match {
  reason: string;
  except?: readonly RegExp[];
}

/** Checked before the table, for every mesh: the organ rules own these exclusions for every layer (spec §9.1). */
const EXCLUSIONS: ExclusionRule[] = [
  {
    reason: 'an anatomical space or cavity, not tissue (spec §9.1)',
    classes: [
      'FMA5897', // Anatomical space: heart chambers' cavities, lacrimal lakes, fossae, foramina
      'FMA58071', // Chamber of eyeball
      'FMA242789', // Region of ventricular system of neuraxis: the brain's ventricles and canals
    ],
  },
  {
    reason: 'a nerve or ganglion (spec §9.1)',
    classes: [
      'FMA65132', // Nerve
      'FMA11195', // Segment of neural tree organ
    ],
    labels: [/nerve/i, /ganglion/i],
    except: BRAIN_TRACTS,
  },
  {
    // FMA files these as general anatomical terms or as organs: their labels decide.
    reason: 'a ligament, membrane, fascia, retinaculum, raphe or mesentery (spec §9.1)',
    labels: [
      /\bligament\b/i, /\bmembrane\b/i, /\bfascia\b/i, /\bretinaculum\b/i, /\braphe\b/i, /^Mesentery\b/, /^Mesoappendix$/, /\bmesocolon$/,
      /^(Right|Left) iliotibial tract$/, /^Linea alba$/, /^(Right|Left) common tendinous ring$/, /^Tentorium cerebelli$/,
      /^(Right|Left) conus elasticus$/,
    ],
  },
  { reason: 'facial hair: the skin layer ships hair of head and pubic hair only', labels: exactly('Eyebrow') },
];

/**
 * Meshes whose BodyParts3D concept is unsided though the mesh is one-sided (ruling C11): the stria terminalis FJ1825
 * has 93% of its vertices right of the midline (centroid x -12.2 mm; BodyParts3D's right is -x), as its partner FJ1778,
 * the Left stria terminalis (FMA72940), lies wholly left. It is filed under FMA72939 Right stria terminalis. This is
 * not an overrides row because move_mesh only moves a mesh to a part the rules already propose, and no mesh has FMA72939.
 */
const MESH_CONCEPT: Readonly<Record<string, string>> = { FJ1825: 'FMA72939' };

/** Body regions a group stands for; the other groups' parts take the region where they sit. */
const REGION_OF_GROUP: Record<string, BodyRegion> = {
  [HEART]: 'Thorax',
  [RIGHT_LUNG]: 'Thorax',
  [LEFT_LUNG]: 'Thorax',
  [BRAIN]: 'Head',
  [VISUAL_SYSTEM]: 'Head',
  [LIVER]: 'Abdomen',
};

/**
 * Hers alone (tools/female's own.py: HuBMAP's female reference organs); he has no mesh for them. The vagina is hidden
 * unless showGenitals, as the penis is.
 */
const HERS: { id: string; group: string; region: BodyRegion; sensitive?: true }[] = [
  { id: 'FMA17558', group: GENITAL_SYSTEM, region: 'Pelvis' }, // Uterus
  { id: 'FMA17740', group: GENITAL_SYSTEM, region: 'Pelvis' }, // Cervix of uterus
  { id: 'FMA7213', group: GENITAL_SYSTEM, region: 'Pelvis' }, // Right ovary
  { id: 'FMA7214', group: GENITAL_SYSTEM, region: 'Pelvis' }, // Left ovary
  { id: 'FMA18483', group: GENITAL_SYSTEM, region: 'Pelvis' }, // Right uterine tube
  { id: 'FMA18484', group: GENITAL_SYSTEM, region: 'Pelvis' }, // Left uterine tube
  { id: 'FMA19949', group: GENITAL_SYSTEM, region: 'Pelvis', sensitive: true }, // Vagina
  { id: 'FMA286454', group: ORGAN, region: 'Thorax' }, // Right mammary gland
  { id: 'FMA286456', group: ORGAN, region: 'Thorax' }, // Left mammary gland
];
const EXTERNAL_EAR = 'FMA52781';

/**
 * Hidden unless showGenitals (spec §9.5a): the glans penis, the corpora cavernosum and spongiosum, the testes, the
 * epididymides (ruling C5: they lie in the scrotum with the testes) and the urethra, whose mesh runs into the penis
 * (ruling in the Task 3 report: its lowest point is 0.0675 m below the pubic symphysis).
 */
const SENSITIVE = new Set([
  'FMA18247', // Glans penis
  'FMA19618', // Corpus cavernosum of penis
  'FMA19617', // Corpus spongiosum of penis
  'FMA7211', // Right testis
  'FMA7212', // Left testis
  'FMA18256', // Right epididymis
  'FMA18257', // Left epididymis
  'FMA19235', // Right deferent duct (ruling C12: descends into the scrotum, would dangle below the groin)
  'FMA19236', // Left deferent duct
  'FMA19667', // Urethra
]);

export const organsRules: LayerRules = {
  layer: 'organs',

  propose(meshes, fma, ctx) {
    const ancestors = isAChains(fma);
    const matches = (id: string, label: string, m: Match) =>
      (m.classes ?? []).some((c) => c === id || ancestors(id).includes(c)) || (m.labels ?? []).some((re) => re.test(label));

    // Claims and exclusions: one part per FMA concept, holding every claimed mesh of it. A mesh without an FMA concept
    // is left alone.
    const parts = new Map<string, { part: LayerPartRow; row: Placement }>();
    const excluded: Exclusion[] = [];
    for (const m of meshes) {
      // A mesh may be filed under a concept of its own (MESH_CONCEPT): the part is then that concept's.
      const conceptId = MESH_CONCEPT[m.fileId] ?? m.conceptId;
      const label = fma[conceptId]?.label;
      if (label === undefined) continue;
      const exclusion = EXCLUSIONS.find((e) => matches(conceptId, label, e) && !(e.except ?? []).some((re) => re.test(label)));
      if (exclusion) {
        excluded.push({ meshId: m.fileId, reason: `${label}: ${exclusion.reason}` });
        continue;
      }
      const row = TABLE.find((r) => matches(conceptId, label, r));
      if (!row) continue;
      const known = parts.get(conceptId);
      if (known) {
        known.part.maleMeshIds.push(m.fileId);
        continue;
      }
      parts.set(conceptId, {
        part: {
          // Ruling C10: a heart part's "right" and "left" name chambers, not body sides.
          id: conceptId, name: label, kind: 'organ', side: row.group === HEART ? 'midline' : sideFromName(label), sensitive: SENSITIVE.has(conceptId),
          maleMeshIds: [m.fileId], region: '', groupId: '',
        },
        row,
      });
    }

    const groups = new Map<string, GroupRow>();
    /** Adds the group and the groups above it. */
    const addGroup = (id: string) => {
      for (let cur: string | null = id; cur !== null && !groups.has(cur); cur = PARENT[cur] ?? null) {
        const name = fma[cur]?.label;
        if (!name) throw new Error(`organ rules: group ${cur} is not in the FMA index`);
        groups.set(cur, { id: cur, name, parentId: PARENT[cur] ?? null });
      }
    };
    for (const { part, row } of parts.values()) {
      if (typeof row.group === 'string') {
        part.groupId = row.group;
      } else {
        // A bronchial tree goes by its name's side, else by where it sits (the person's right is -x); either way it
        // takes its lung's side.
        if (part.side === 'midline') part.side = partCentroid(part.maleMeshIds, ctx)[0] < 0 ? 'right' : 'left';
        part.groupId = part.side === 'right' ? row.group.right : row.group.left;
      }
      addGroup(part.groupId);
      part.region = REGION_OF_GROUP[part.groupId] ?? regionAt(partCentroid(part.maleMeshIds, ctx), ctx.landmarks);
    }

    const rows = [...parts.values()].map((x) => x.part);
    // A small FMA index (a test's) may lack them; the build fails on a part of hers that is not in the catalog.
    for (const { id, group, region, sensitive } of HERS) {
      const name = fma[id]?.label;
      if (!name) continue;
      rows.push({ id, name, kind: 'organ', side: sideFromName(name), sensitive: sensitive ?? false, maleMeshIds: [], region, groupId: group });
      addGroup(group);
    }
    collapseSingleChildGroups(groups, rows, TABLE_GROUPS);
    // The catalog needs each id once, part or group.
    for (const g of groups.values()) {
      if (parts.has(g.id)) throw new Error(`organ rules: ${g.id} (${g.name}) is both a part and a group`);
    }
    return { parts: rows, groups: [...groups.values()], excluded };
  },

  // The lungs (spec §9.4): HuBMAP's five lobes, each the merge of its lobe node's surfaces, fitted into the body by the
  // build (lungs/prepare.ts). BodyParts3D has no lung surface: its lung groups hold the segmental bronchial trees.
  registered(fma) {
    return Object.entries(LOBE_NODES).map(([id, node]): LayerPartRow => {
      const name = fma[id]?.label;
      if (!name) throw new Error(`organ rules: lobe ${id} is not in the FMA index`);
      const side = lobeSide(id);
      const groupId = side === 'right' ? RIGHT_LUNG : LEFT_LUNG;
      return { id, name, kind: 'organ', side, region: REGION_OF_GROUP[groupId]!, groupId, maleMeshIds: [`${HUBMAP_MESH_PREFIX}${node}`], sensitive: false };
    });
  },

  // His genital organs, his urethra (it runs through the penis) and the ears, which her skin has.
  notHers: (part) => part.groupId === GENITAL_SYSTEM || part.sensitive || part.id === EXTERNAL_EAR,

  palette: {
    [HEART]: '#a8322d',
    [BRAIN]: '#e8c4c0',
    [RESPIRATORY_SYSTEM]: '#d9a3a0',
    [RIGHT_LUNG]: '#e3a6a1',
    [LEFT_LUNG]: '#e3a6a1',
    [ALIMENTARY_SYSTEM]: '#d8a07a',
    [LIVER]: '#7a2e22',
    [URINARY_SYSTEM]: '#9c4a3c',
    [GENITAL_SYSTEM]: '#c98b7d',
    [VISUAL_SYSTEM]: '#f0ece4',
    [ENDOCRINE_SYSTEM]: '#d6a245',
    [SPLEEN]: '#6e2b3a',
    [THYMUS]: '#e0c8a0',
    FMA286454: '#e6c792', // the mammary glands, straight under the root as the spleen is
    FMA286456: '#e6c792',
    // The external ear sits directly under the root and is skin-coloured (the skin layer's base tone), so ears look like ears.
    FMA52781: '#e0b49a',
  },

  // Spec §4: the thyroid gland is in FMA (FMA9603, Endocrine system) but BodyParts3D 4.0 has no mesh for it.
  missing: [{ id: 'FMA9603', name: 'Thyroid gland', reason: 'not in BodyParts3D 4.0' }],
};
