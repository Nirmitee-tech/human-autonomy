// The drawn lymph vessels and nodes: where each runs or sits, after Gray's Anatomy (20th ed., 1918, public domain), laid
// along each body's own veins, arteries and bones. They are illustrative: a group shows where its nodes usually lie, not how
// many one person has.
import type { Vec3 } from '../skin/vec.js';
import { finger, METACARPAL, METATARSAL, toe, type Finger, type Toe } from './digits.js';
import type { Chain, DrawnSpec, Drawing, Route } from './draw.js';
import type { Joint, Offset, Side } from './kit.js';

export const LYMPH_GROUPS = {
  system: 'FMA7162',
  vessels: 'FMA63815',
  trunks: 'own:lymphatic-ducts-and-trunks',
  arm: 'own:lymph-vessels-of-upper-limb',
  leg: 'own:lymph-vessels-of-lower-limb',
  nodes: 'FMA228653',
  headNodes: 'FMA78570',
  neckNodes: 'FMA78571',
  armNodes: 'FMA71740',
  chestNodes: 'FMA71758',
  bellyNodes: 'FMA71773',
  pelvisNodes: 'FMA71817',
  legNodes: 'FMA71843',
  tonsils: 'own:tonsils',
} as const;
const G = LYMPH_GROUPS;

type More = Partial<DrawnSpec>;
const vessel = (group: string, region: string, label: string, draw: (s: Side) => Drawing, more: More = {}): DrawnSpec => ({ label, kind: 'lymph-vessel', region, group, draw, ...more });

/** "Set of right occipital lymph nodes" and "Right brachial lymph node group" as they are usually said. */
function shown(label: string): string {
  const name = label.replace(/^Set of (all )?/, '').replace(/lymph node group$/, 'lymph nodes');
  return name[0]!.toUpperCase() + name.slice(1);
}

interface Group extends Omit<Chain, 'path'> {
  path: Chain['path'];
  /** A vessel that leaves the group from its first node to another part or place, and what it passes on the way. */
  to?: Joint | Vec3;
  past?: Vec3;
}
const nodes = (group: string, region: string, label: string, chain: (s: Side) => Group, more: More = {}): DrawnSpec => ({
  label,
  name: shown(label),
  kind: 'lymph-node',
  region,
  group,
  draw: (s) => {
    const { to, past, ...c } = chain(s);
    const first = c.path[0]!;
    const start = (typeof first[0] === 'number' ? first : first[0]) as Vec3;
    return { chains: [c], ...(to ? { lines: [{ path: [to, ...(past ? [past] : []), start], mm: 0.6 }] } : {}) };
  },
  ...more,
});

// ---------------------------------------------------------------- the ducts and trunks

const DUCT = 'Thoracic duct';
const CISTERN = 'Cisterna chyli';
/** The meeting of the subclavian and internal jugular veins, where the lymph runs back into the blood. */
const angle = (s: Side, o: Offset = [0, 0, 0]) => s.by('Right subclavian vein', 0.06, o);

/** Beside the great vessels on the front of the spine, level with the middle of a lumbar vertebra. */
const besideSpine = (s: Side, n: 'Third' | 'Fourth', o: Offset = [0, 0, 0]) => s.from(s.onBody(`${n} lumbar vertebra`, 12, 6), [10 + o[0], o[1], o[2]]);

const trunks: DrawnSpec[] = [
  vessel(G.trunks, 'Abdomen', CISTERN, (s) => ({ lines: [{ path: [s.onBody('Second lumbar vertebra', -3, 4), s.onBody('First lumbar vertebra', -3, 4)], mm: [2.6, 2.4] }] }), { midline: 'one' }),
  vessel(G.trunks, 'Thorax', DUCT, (s) => ({
    // Up the front of the spine between the aorta and the azygos vein, over to the left behind the oesophagus, and
    // arching out of the neck into the left venous angle.
    lines: [{ path: [s.on(CISTERN, 1), ...(['Twelfth', 'Eleventh', 'Tenth', 'Ninth', 'Eighth', 'Seventh', 'Sixth'] as const).map((n, i) => s.onBody(`${n} thoracic vertebra`, [-2, -1, 1, 3, 4, 5, 8][i]!, 4)), s.at(13, 1268, 57), s.at(21, 1296, 60), s.at(25, 1326, 72), s.at(28, 1354, 90), s.at(33, 1363, 102), s.at(32, 1354, 113), s.by('Left subclavian vein', 0.06, [2, 4, -1])], mm: [1.7, 1.4] }],
  }), { midline: 'one' }),
  vessel(G.trunks, 'Neck', 'Right lymphatic duct', (s) => ({ lines: [{ path: [angle(s, [2, 4, -1]), s.at(31, 1356, 113), s.at(33, 1363, 106)], mm: 1.3 }] }), { only: 'right' }),
  vessel(G.trunks, 'Neck', 'Right jugular lymphatic trunk', (s) => ({ lines: [{ path: [s.on(s.side === 'left' ? DUCT : 'Right lymphatic duct', s.side === 'left' ? 0.95 : 1), s.at(35, 1376, 110), s.at(35, 1396, 107)], mm: 1 }] })),
  vessel(G.trunks, 'Neck', 'Right subclavian lymphatic trunk', (s) => ({ lines: [{ path: [angle(s, [2, 4, -1]), ...s.along('Right subclavian vein', 0.2, 0.95, [0, 7, 0], [0, 7, 1])], mm: 1 }] })),
  vessel(G.trunks, 'Thorax', 'Right bronchomediastinal lymphatic trunk', (s) => ({ lines: [{ path: [angle(s, [2, 4, -1]), s.at(27, 1336, 109), s.at(22, 1322, 106), s.at(19, 1306, 98), s.at(18, 1292, 92)], mm: 0.9 }] })),
  vessel(G.trunks, 'Abdomen', 'Right lumbar lymphatic trunk', (s) => ({ lines: [{ path: [s.on(CISTERN, 0.05), s.from(besideSpine(s, 'Third'), [-9, 14, 0]), besideSpine(s, 'Third')], mm: 1.1 }] })),
  vessel(G.trunks, 'Abdomen', 'Intestinal lymphatic trunk', (s) => ({ lines: [{ path: [s.on(CISTERN, 0.3), s.at(-2, 1049, 113), s.at(1, 1052, 126)], mm: 1.1 }] }), { midline: 'one' }),
];

// ---------------------------------------------------------------- the limbs' vessels

/** Several vessels side by side along a line, `gap` apart across the limb. */
const strands = (offsets: readonly Offset[], path: (o: Offset) => Route['path'], mm: Route['mm'], shallow?: Route['shallow']): Route[] =>
  offsets.map((o) => ({ path: path(o), mm, ...(shallow ? { shallow } : {}) }));

const CEPHALIC = 'Right cephalic vein';
const BASILIC = 'Right basilic vein';
const SAPHENOUS = 'Right great saphenous vein';
const SMALL_SAPHENOUS = 'Right small saphenous vein';
/** Where a surface vessel passes from the upper to the lower segment of its limb, along its vein. */
const elbow = (s: Side, vein: string) => s.level(vein, vein === CEPHALIC ? s.at(233, 1012, 101) : s.at(186, 1012, 72));
const knee = (s: Side) => s.level(SAPHENOUS, s.at(20, 410, 66));
const BESIDE_CEPHALIC: readonly Offset[] = [[-8, 0, 2], [5, 0, 4], [3, 0, -8]];
const BESIDE_BASILIC: readonly Offset[] = [[-7, 0, 4], [6, 0, 3], [0, 0, -7]];
const BESIDE_SAPHENOUS: readonly Offset[] = [[-4, 0, 9], [5, 0, -8], [10, 0, 18], [18, 0, 28]];
const WRIST = 0.94;
const ANKLE = 0.88;

const FINGERS: readonly Finger[] = ['thumb', 'index finger', 'middle finger', 'ring finger', 'little finger'];
const TOES: readonly Toe[] = ['big toe', 'second toe', 'third toe', 'fourth toe', 'little toe'];
const arm = (label: string, draw: (s: Side) => Drawing, more?: More) => vessel(G.arm, 'Upper limb', label, draw, more);
const leg = (label: string, draw: (s: Side) => Drawing, more?: More) => vessel(G.leg, 'Lower limb', label, draw, more);

const APICAL = 'Right apical axillary lymph node group';
const BRACHIAL_NODES = 'Right brachial lymph node group';
const PECTORAL_NODES = 'Right pectoral axillary lymph node group';
const DEEP_INGUINAL = 'Right deep inguinal lymph node group';
const UPPER_INGUINAL = 'Set of right upper superficial inguinal lymph nodes';
const LOWER_INGUINAL = 'Set of right lower superficial inguinal lymph nodes';
const POPLITEAL = 'Set of right popliteal lymph nodes';
const ARM = 'Superficial lymphatic vessels of right arm';
const DEEP_ARM = 'Deep lymphatic vessels of right arm';
const THIGH = 'Superficial lymphatic vessels of right thigh';
const RADIAL = 'Superficial radial lymphatic tree of right forearm';
const ULNAR = 'Superficial ulnar lymphatic tree of right forearm';
const TIBIAL = 'Superficial tibial lymphatic tree of right leg';
const FIBULAR = 'Superficial fibular lymphatic tree of right leg';

const wall: DrawnSpec[] = [
  vessel(G.vessels, 'Thorax', 'Superficial lymphatic vessels of right side of trunk', (s) => {
    // Above the navel the skin's lymph runs up to the armpit; below it, down to the groin.
    type Way = readonly (readonly [number, number, number])[];
    const up: readonly Way[] = [
      [[112, 1240, 182], [74, 1216, 198], [28, 1192, 205]],
      [[118, 1212, 178], [82, 1165, 205], [36, 1112, 215]],
      [[122, 1180, 172], [100, 1122, 200], [70, 1060, 220]],
      [[136, 1135, 105], [137, 1090, 100], [134, 1040, 95]],
    ];
    const down: readonly Way[] = [[[60, 850, 200], [38, 905, 230], [25, 975, 230]], [[78, 865, 190], [72, 925, 225], [68, 990, 230]], [[95, 880, 170], [112, 940, 190], [112, 1000, 190]]];
    return {
      lines: [
        ...up.map((way, i) => ({ path: [s.on(PECTORAL_NODES, [0.1, 0.35, 0.6, 1][i]!, 1), ...way.map((p) => s.at(...p))], mm: [0.8, 0.5] as const, shallow: { from: 0.12, to: 1, mm: 4 } })),
        ...down.map((way, i) => ({ path: [s.on(UPPER_INGUINAL, 0.2 + i * 0.35, 1), ...way.map((p) => s.at(...p))], mm: [0.8, 0.5] as const, shallow: { from: 0.12, to: 1, mm: 4 } })),
      ],
    };
  }, { own: true }),
];

const armVessels: DrawnSpec[] = [
  arm(ARM, (s) => ({
    lines: [
      ...strands(BESIDE_BASILIC, (o) => [s.on(BRACHIAL_NODES, 1, 1), s.along(BASILIC, 0.1, elbow(s, BASILIC), o)], 0.8, { from: 0.2, to: 1, mm: 4 }),
      ...strands(BESIDE_CEPHALIC, (o) => [s.on('Set of right infraclavicular lymph nodes', 1, 1), s.along(CEPHALIC, 0.3, elbow(s, CEPHALIC), o)], 0.7, { from: 0.25, to: 1, mm: 4 }),
    ],
  }), { own: true }),
  arm(DEEP_ARM, (s) => ({ lines: strands([[5, 0, -5], [-6, 0, -4]], (o) => [s.on(BRACHIAL_NODES, 0.6, 1), s.along('Right brachial artery', 0.2, 0.98, o)], 0.8) }), { own: true }),
  arm(RADIAL, (s) => ({ lines: BESIDE_CEPHALIC.map((o, i) => ({ path: [s.on(ARM, 1, 3 + i), s.along(CEPHALIC, elbow(s, CEPHALIC) + 0.02, WRIST, o)], mm: 0.7, shallow: { from: 0, to: 1, mm: 4 } })) })),
  arm(ULNAR, (s) => ({ lines: BESIDE_BASILIC.map((o, i) => ({ path: [s.on(ARM, 1, i), s.along(BASILIC, elbow(s, BASILIC) + 0.02, WRIST, o)], mm: 0.7, shallow: { from: 0, to: 1, mm: 4 } })) })),
  arm('Deep radial lymphatic tree of right forearm', (s) => ({ lines: strands([[-4, 0, 1], [4, 0, -2]], (o) => [s.on(DEEP_ARM, 1, 0), s.along('Right radial artery', 0.06, 0.62, o)], 0.6) })),
  arm('Deep ulnar lymphatic tree of right forearm', (s) => ({ lines: strands([[4, 0, 1], [-1, 0, -5]], (o) => [s.on(DEEP_ARM, 1, 1), s.along('Right ulnar artery', 0.08, 0.9, o)], 0.6) })),
  arm('Superficial lymphatic tree of right hand proper', (s) => ({
    // Over the back of the hand from between the fingers, to the vessels along both veins.
    lines: FINGERS.map((f, i) => ({
      path: [
        i < 3 ? s.on(RADIAL, 1, i === 0 ? 1 : i === 1 ? 2 : 0) : s.on(ULNAR, 1, i === 3 ? 0 : 2),
        s.beside(METACARPAL[f], 0.2, f === 'thumb' ? [0.7, 0, -0.7] : [0, 0, -1], 4),
        s.beside(METACARPAL[f], 0.7, f === 'thumb' ? [0.7, 0, -0.7] : [0.3, 0, -1], 4),
        finger(s, f, 'outer', 'back', 2),
      ],
      mm: [0.7, 0.4] as const,
      shallow: { from: 0, to: 0.5, mm: 2.5 },
    })),
  })),
];

const thighVessels: DrawnSpec[] = [
  leg(THIGH, (s) => ({
    lines: [
      ...BESIDE_SAPHENOUS.map((o, i) => ({ path: [s.on(LOWER_INGUINAL, 1 - i * 0.2, 1), s.along(SAPHENOUS, 0.2, knee(s), o)], mm: 0.8, shallow: { from: 0.08, to: 1, mm: 5 } })),
      // Round from the outer side of the thigh to the groin.
      ...([[[82, 760], [104, 680], [112, 580], [112, 490]], [[92, 780], [116, 725], [131, 650], [136, 575], [131, 500]]] as const).map((way, i) => ({ path: [s.on(UPPER_INGUINAL, 0.5 + i * 0.4, 1), ...way.map(([x, y]) => s.at(x, y, i ? 125 : 150))], mm: [0.8, 0.5] as const, shallow: { from: 0.1, to: 1, mm: 5 } })),
    ],
  }), { own: true }),
  leg('Deep lymphatic vessels of right thigh', (s) => ({ lines: strands([[-7, 0, -1], [7, 0, -3]], (o) => [s.on(DEEP_INGUINAL, 1, 1), s.along('Right femoral vein', 0.2, 0.98, o)], 0.8) }), { own: true }),
];

const legVessels: DrawnSpec[] = [
  leg(TIBIAL, (s) => ({ lines: BESIDE_SAPHENOUS.map((o, i) => ({ path: [s.on(THIGH, 1, i), s.along(SAPHENOUS, knee(s) + 0.02, ANKLE, o)], mm: 0.8, shallow: { from: 0, to: 1, mm: 4 } })) })),
  leg(FIBULAR, (s) => ({ lines: strands([[-6, 0, 0], [6, 0, 1]], (o) => [s.on(POPLITEAL, 1, 1), s.along(SMALL_SAPHENOUS, 0.12, 0.93, o)], 0.7, { from: 0.15, to: 1, mm: 4 }) })),
  leg('Deep tibial lymphatic tree of right leg', (s) => ({
    lines: [
      ...strands([[-4, 0, -2], [4, 0, -3]], (o) => [s.on(POPLITEAL, 1, 1), s.along('Right posterior tibial vein', 0.06, 0.86, o)], 0.7),
      ...strands([[-4, 0, 1]], (o) => [s.on(POPLITEAL, 1, 1), s.along('Right popliteal vein', 0.75, 0.98, [3, 0, -3]), s.along('Right anterior tibial vein', 0.05, 0.97, o)], 0.7),
    ],
  })),
  leg('Deep fibular lymphatic tree of right leg', (s) => ({ lines: strands([[4, 0, -1]], (o) => [s.on('Deep tibial lymphatic tree of right leg', 0.12, 1), s.along('Right fibular vein', 0.1, 0.9, o)], 0.6) })),
  leg('Superficial lymphatic tree of right foot proper', (s) => ({
    lines: TOES.map((t, i) => ({
      path: [
        i < 4 ? s.on(TIBIAL, 1, i) : s.on(FIBULAR, 1, 1),
        ...(i < 4 ? [s.at(76 + i * 7, 14 - i * 2, 114 + i)] : [s.at(125, -36, 100)]),
        s.beside(METATARSAL[t], 0.35, [0, 1, 0], 4),
        s.beside(METATARSAL[t], 0.8, [0.4, 1, 0], 3),
        toe(s, t, 'outer', 'top', 2),
      ],
      mm: [0.7, 0.4] as const,
      shallow: { from: 0, to: 0.6, mm: 3 },
    })),
  })),
];

// ---------------------------------------------------------------- the nodes

const head = (label: string, region: 'Head' | 'Neck', chain: (s: Side) => Group, more?: More) => nodes(region === 'Head' ? G.headNodes : G.neckNodes, region, label, chain, more);
const DEEP_UPPER = 'Set of right superior deep cervical lymph nodes';
const DEEP_LOWER = 'Set of right inferior deep cervical lymph nodes';

const headNodes: DrawnSpec[] = [
  head(DEEP_LOWER, 'Neck', (s) => ({ to: s.on('Right jugular lymphatic trunk', 1), path: [s.at(36, 1367, 112), s.at(37, 1382, 110), s.at(36, 1400, 107)], nodes: 4, mm: 2.8 })),
  head(DEEP_UPPER, 'Neck', (s) => ({ to: s.on(DEEP_LOWER, 1, 1), path: [s.at(35, 1412, 105), s.at(35, 1432, 101), s.at(37, 1452, 95), s.at(38, 1465, 90)], nodes: 5, mm: 3 })),
  head('Set of right jugulodigastric lymph nodes', 'Neck', (s) => ({ path: [s.at(41, 1444, 103), s.at(43, 1452, 99)], nodes: 2, mm: 4 })),
  head('Set of right superficial cervical lymph nodes', 'Neck', (s) => ({ to: s.on(DEEP_LOWER, 0.9, 1), path: [s.at(48, 1398, 94), s.at(52, 1420, 92), s.at(55, 1442, 90)], nodes: 3, mm: 2.2, shallow: 5 })),
  head('Set of right occipital lymph nodes', 'Head', (s) => ({ path: [s.at(28, 1489, -4), s.at(37, 1492, 4)], nodes: 2, mm: 2.4, shallow: 4.5 })),
  head('Set of right mastoid lymph nodes', 'Head', (s) => ({ path: [s.at(57, 1484, 63), s.at(60, 1498, 60)], nodes: 2, mm: 2.4, shallow: 4.5 })),
  head('Set of right superficial parotid lymph nodes', 'Head', (s) => ({ path: [s.at(58, 1474, 99), s.at(62, 1488, 101), s.at(65, 1504, 101)], nodes: 3, mm: 2.4, shallow: 5 })),
  head('Set of right facial lymph nodes', 'Head', (s) => ({ path: [s.at(47, 1449, 128), s.at(46, 1464, 142), s.at(38, 1480, 154)], nodes: 3, mm: 1.9, shallow: 5.5 })),
  head('Set of right submandibular lymph nodes', 'Neck', (s) => ({ to: s.on(DEEP_UPPER, 0.4, 1), path: [s.at(41, 1440, 109), s.at(35, 1433, 120), s.at(27, 1429, 133)], nodes: 4, mm: 2.8 })),
  head('Set of submental lymph nodes', 'Neck', (s) => ({ to: s.on('Set of right submandibular lymph nodes', 1, 1), path: [s.at(8, 1426, 144), s.at(5, 1427, 151)], nodes: 1, mm: 2.5 }), { midline: 'both' }),
  head('Set of right prelaryngeal lymph nodes', 'Neck', (s) => ({ path: [s.at(4, 1392, 126), s.at(4, 1386, 125)], nodes: 1, mm: 1.9 })),
  head('Set of right pretracheal lymph nodes', 'Neck', (s) => ({ path: [s.at(5, 1364, 122), s.at(5, 1344, 119)], nodes: 2, mm: 2.1 })),
  head('Set of right paratracheal lymph nodes', 'Neck', (s) => ({ to: s.on('Right bronchomediastinal lymphatic trunk', 0.55), path: [s.at(18, 1332, 93), s.at(18, 1352, 93), s.at(18, 1376, 94)], nodes: 4, mm: 2.3 })),
  head('Set of right retropharyngeal lymph nodes', 'Neck', (s) => ({ to: s.on(DEEP_UPPER, 0.8, 1), path: [s.at(12, 1468, 88), s.at(12, 1454, 88)], nodes: 2, mm: 2.2 })),
  head('Set of supraclavicular lymph nodes', 'Neck', (s) => ({ to: s.on(DEEP_LOWER, 0.1, 1), path: [s.at(50, 1370, 106), s.at(62, 1364, 102), s.at(74, 1358, 98)], nodes: 3, mm: 2.8 }), { midline: 'both' }),
];

const CENTRAL = 'Right central axillary lymph node group';
const armGroup = (label: string, chain: (s: Side) => Group) => nodes(G.armNodes, 'Upper limb', label, chain);
const armNodes: DrawnSpec[] = [
  armGroup(APICAL, (s) => ({ to: s.on('Right subclavian lymphatic trunk', 1), path: [s.along('Right axillary vein', 0.04, 0.3, [0, -8, 3], [-3, -9, 3])], nodes: 4, mm: 3.4 })),
  armGroup(CENTRAL, (s) => ({ to: s.on(APICAL, 1, 1), path: [s.at(112, 1300, 104), s.at(121, 1286, 98), s.at(126, 1268, 94)], nodes: 4, mm: 4 })),
  armGroup(BRACHIAL_NODES, (s) => ({ to: s.on(CENTRAL, 0.5, 1), path: [s.along('Right axillary vein', 0.62, 0.98, [-7, -2, -1])], nodes: 4, mm: 3.2 })),
  armGroup(PECTORAL_NODES, (s) => ({ to: s.on(CENTRAL, 0.6, 1), path: [s.along('Right lateral thoracic vein', 0.3, 0.8, [2, 0, 0])], nodes: 4, mm: 3 })),
  armGroup('Right subscapular lymph node group', (s) => ({ to: s.on(CENTRAL, 0.8, 1), path: [s.along('Right thoracodorsal artery', 0.05, 0.55, [-4, 0, 3])], nodes: 4, mm: 3 })),
  armGroup('Set of right infraclavicular lymph nodes', (s) => ({ to: s.on(APICAL, 0.1, 1), path: [s.along(CEPHALIC, 0.02, 0.1, [0, -5, 4])], nodes: 2, mm: 2.6 })),
  armGroup('Set of right supratrochlear lymph nodes', (s) => ({ path: [s.along(BASILIC, elbow(s, BASILIC) - 0.09, elbow(s, BASILIC) - 0.03, [-3, 0, 2])], nodes: 2, mm: 2.8, shallow: 5.5 })),
  armGroup('Set of right cubital lymph nodes', (s) => ({ path: [s.by('Right brachial artery', 0.97, [-9, 0, 4]), s.by('Right ulnar artery', 0.06, [-7, 0, 6])], nodes: 2, mm: 2.2 })),
];

const chest = (label: string, chain: (s: Side) => Group, more?: More) => nodes(G.chestNodes, 'Thorax', label, chain, more);
const TRACHEAL = 'Right tracheobronchial lymph node group';
const chestNodes: DrawnSpec[] = [
  chest(TRACHEAL, (s) => ({ to: s.on('Right bronchomediastinal lymphatic trunk', 1), path: [s.at(18, 1286, 93), s.at(24, 1279, 92), s.at(20, 1262, 74), s.at(9, 1262, 74)], nodes: 5, mm: 3.4 })),
  chest('Set of right bronchopulmonary lymph nodes', (s) => ({ to: s.on(TRACHEAL, 0.35, 1), path: [s.at(34, 1272, 94), s.at(42, 1258, 93), s.at(46, 1240, 86)], nodes: 4, mm: 3 })),
  chest('Right brachiocephalic lymph node group', (s) => ({ to: s.on('Right bronchomediastinal lymphatic trunk', 0.3), path: [s.at(17, 1322, 128), s.at(17, 1307, 133), s.at(14, 1294, 136)], nodes: 3, mm: 2.6 })),
  chest('Parasternal lymph node group', (s) => ({ to: angle(s, [2, 4, 1]), path: [s.along('Right internal thoracic artery', 0.25, 0.95, [4, 0, -2])], nodes: 6, mm: 2 }), { midline: 'both' }),
  chest('Posterior mediastinal lymph node group', (s) => ({ to: s.on(DUCT, 0.36), path: [s.along('Descending thoracic aorta', 0.25, 0.92, [-16, 0, 8], [-13, 0, 11])], nodes: 6, mm: 2.4 }), { midline: 'one' }),
  chest('Superior diaphragmatic lymph node group', (s) => ({ path: [s.at(22, 1184, 176), s.at(36, 1182, 160), s.at(44, 1184, 142)], nodes: 3, mm: 2.2 }), { midline: 'both' }),
];

const belly = (label: string, chain: (s: Side) => Group, more?: More) => nodes(G.bellyNodes, 'Abdomen', label, chain, { midline: 'one', ...more });
const LUMBAR = 'Right lumbar lymph node group';
const GUT = 'Intestinal lymphatic trunk';
const CELIAC = 'Celiac lymph node group';
const UPPER_MESENTERIC = 'Superior mesenteric lymph node group';
const LOWER_MESENTERIC = 'Inferior mesenteric lymph node group';
const bellyNodes: DrawnSpec[] = [
  belly(LUMBAR, (s) => ({ to: s.on('Right lumbar lymphatic trunk', 1), path: [besideSpine(s, 'Third', [0, -7, 0]), besideSpine(s, 'Fourth', [0, 8, 0]), besideSpine(s, 'Fourth', [-2, -14, 0])], nodes: 7, mm: 3 }), { midline: undefined }),
  belly(CELIAC, (s) => ({ to: s.on(GUT, 1), path: [s.at(-5, 1090, 124), s.at(4, 1094, 124), s.at(14, 1090, 122), s.at(15, 1078, 122)], nodes: 5, mm: 3 })),
  belly('Hepatic lymph node group', (s) => ({ to: s.on(CELIAC, 0, 1), path: [s.along('Common hepatic artery', 0.3, 1, [0, 5, 1]), s.along('Hepatic artery proper', 0.3, 1, [0, 4, 2])], nodes: 5, mm: 2.6 })),
  belly('Set of right/left gastric lymph nodes', (s) => ({ to: s.on(CELIAC, 0.4, 1), path: [s.along('Left gastric artery', 0.2, 0.95, [0, 2, 3])], nodes: 5, mm: 2.4 }), { name: 'Gastric lymph nodes' }),
  belly('Splenic lymph node group', (s) => ({ to: s.on(CELIAC, 0.9, 1), path: [s.along('Splenic artery', 0.2, 0.96, [0, 6, 1])], nodes: 5, mm: 2.7 })),
  belly(UPPER_MESENTERIC, (s) => ({ to: s.on(GUT, 1), path: [s.along('Superior mesenteric artery', 0.08, 0.55, [6, 0, 2])], nodes: 6, mm: 2.9 })),
  belly('Juxta-intestinal mesenteric lymph node group', (s) => ({ to: s.on(UPPER_MESENTERIC, 1, 1), path: [s.along('Superior mesenteric artery', 0.62, 0.97, [5, 0, 4])], nodes: 6, mm: 2.2 }), { name: 'Juxta-intestinal lymph nodes' }),
  belly('Ileocolic lymph node group', (s) => ({ to: s.on(UPPER_MESENTERIC, 0.75, 1), path: [s.along('Ileocolic artery', 0.25, 1, [0, 4, 2])], nodes: 4, mm: 2.4 })),
  belly('Right colic lymph node group', (s) => ({ path: [s.along('Right colic artery', 0.1, 0.9, [0, 3, 2])], nodes: 4, mm: 2.3 })),
  belly('Middle colic lymph node group', (s) => ({ path: [s.along('Middle colic artery', 0.2, 0.8, [0, 4, 0])], nodes: 5, mm: 2.3 })),
  belly(LOWER_MESENTERIC, (s) => ({ to: s.on('Left lumbar lymph node group', 0.75, 1), path: [s.along('Inferior mesenteric artery', 0.1, 0.8, [5, 0, 1])], nodes: 5, mm: 2.6 })),
  belly('Superior rectal lymph node group', (s) => ({ to: s.on(LOWER_MESENTERIC, 1, 1), path: [s.along('Superior rectal artery', 0.25, 0.92, [5, 0, 5])], nodes: 3, mm: 2.3 }), { region: 'Pelvis', group: G.pelvisNodes }),
];
const pelvis = (label: string, chain: (s: Side) => Group) => nodes(G.pelvisNodes, 'Pelvis', label, chain);
const COMMON_ILIAC = 'Right common iliac lymph node group';
const EXTERNAL_ILIAC = 'Right external iliac lymph node group';
const lower = (label: string, chain: (s: Side) => Group) => nodes(G.legNodes, 'Lower limb', label, chain);
const pelvisAndLeg: DrawnSpec[] = [
  pelvis(COMMON_ILIAC, (s) => ({ to: s.on(LUMBAR, 1, 1), path: [s.along('Right common iliac vein', 0.25, 0.95, [9, 2, 3])], nodes: 4, mm: 3 })),
  pelvis(EXTERNAL_ILIAC, (s) => ({ to: s.on(COMMON_ILIAC, 1, 1), path: [s.along('Right external iliac vein', 0.12, 0.92, [7, 3, 4])], nodes: 5, mm: 3.2 })),
  pelvis('Right internal iliac lymph node group', (s) => ({ to: s.on(COMMON_ILIAC, 1, 1), path: [s.along('Right internal iliac vein', 0.05, 0.72, [6, 0, 4])], nodes: 4, mm: 2.7 })),
  lower(DEEP_INGUINAL, (s) => ({ to: s.on(EXTERNAL_ILIAC, 1, 1), path: [s.along('Right femoral vein', 0.02, 0.14, [-8, 0, 1])], nodes: 3, mm: 3 })),
  lower(UPPER_INGUINAL, (s) => ({ to: s.on(DEEP_INGUINAL, 0.2, 1), path: [s.at(42, 806, 158), s.at(58, 814, 158), s.at(76, 827, 154)], nodes: 5, mm: 3.6, shallow: 8 })),
  lower(LOWER_INGUINAL, (s) => ({ to: s.on(DEEP_INGUINAL, 0.8, 1), path: [s.along(SAPHENOUS, 0.03, 0.14, [8, 0, 0], [6, 0, 0])], nodes: 4, mm: 4, shallow: 8 })),
];

const popliteal: DrawnSpec = lower(POPLITEAL, (s) => ({ to: s.on('Deep lymphatic vessels of right thigh', 1), past: s.by('Right popliteal vein', 0.06, [-2, 0, -9]), path: [s.along('Right popliteal vein', 0.2, 0.62, [6, 0, -12])], nodes: 4, mm: 2.7 }));

/** Every drawn lymph vessel and node group, in the order they are drawn: a part after the one it joins. */
export const LYMPH: readonly DrawnSpec[] = [...trunks, ...headNodes, ...armNodes, ...chestNodes, ...bellyNodes, ...pelvisAndLeg, ...wall, ...armVessels, ...thighVessels, popliteal, ...legVessels];
