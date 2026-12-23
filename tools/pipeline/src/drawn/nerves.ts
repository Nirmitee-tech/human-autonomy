// The drawn nerves: where each runs, after Gray's Anatomy (20th ed., 1918, public domain), laid along each body's own
// bones and vessels. The routes are illustrative: they show each nerve's usual course, not one person's scan.
import type { Sex } from '../../../../packages/human-body/src/core/types.js';
import type { Vec3 } from '../skin/vec.js';
import { branches, finger, METACARPAL, METATARSAL, toe, type Edge, type Finger, type Toe } from './digits.js';
import type { DrawnSpec, Drawing } from './draw.js';
import type { Side } from './kit.js';

type Mm = readonly [number, number, number];

export const NERVE_GROUPS = {
  system: 'FMA7157',
  cord: 'FMA7647',
  cranial: 'FMA63820',
  spinal: 'FMA55653',
  cervical: 'FMA5859',
  thoracic: 'FMA5860',
  lumbar: 'FMA5861',
  sacral: 'FMA5862',
  neck: 'own:nerves-of-neck',
  arm: 'own:nerves-of-upper-limb',
  trunk: 'own:nerves-of-trunk',
  leg: 'own:nerves-of-lower-limb',
  autonomic: 'FMA9905',
} as const;
const G = NERVE_GROUPS;

type Draw = (s: Side) => Drawing;
const nerve = (group: string, region: string) => (label: string, draw: Draw, more: Partial<DrawnSpec> = {}): DrawnSpec => ({ label, kind: 'nerve', region, group, draw, ...more });

// ---------------------------------------------------------------- the spinal nerves

const ORDINAL = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];
const vertebra = (region: 'cervical' | 'thoracic' | 'lumbar', n: number) =>
  region === 'cervical' && n < 3 ? ['Atlas', 'Axis'][n - 1]! : `${ORDINAL[n - 1]![0]!.toUpperCase()}${ORDINAL[n - 1]!.slice(1)} ${region} vertebra`;

interface SpinalNerve {
  segment: string;
  label: string;
  ganglion?: string;
  region: string;
  group: string;
  /** Where it leaves the canal. */
  opening(s: Side): Vec3;
  /** What its front branch goes through next, where that is not straight on. */
  through?(s: Side): Vec3;
  /** Where its front branch goes on from. */
  out(s: Side): Vec3;
  mm: number;
}

/** What was measured on each body's own sacrum, in its own mm: his is solid, so his canal is where hers runs in proportion. */
interface Sacrum {
  /** The canal in the midline: [up, forward], from the top down. */
  canal: readonly (readonly [number, number])[];
  /** S1 to S4: the ganglion's place in the canal, and the front opening its nerve leaves by. */
  ganglia: readonly Mm[];
  front: readonly Mm[];
  /** How high its foremost edge, the promontory, is. */
  promontory: number;
}
const SACRUM: Record<Sex, Sacrum> = {
  male: {
    canal: [[900, 44], [888, 33], [876, 20], [864, 7], [852, 3], [836, 1]],
    ganglia: [[12, 886, 33], [10, 874, 20], [8, 861, 7], [7, 845, 3]],
    front: [[21.5, 879, 43], [20, 868, 21], [16, 857, 14], [14.5, 839, 10]],
    promontory: 899,
  },
  female: {
    canal: [[912, 34], [906, 27], [900, 22], [894, 17], [888, 9], [882, 3], [876, -2.5], [870, -8], [860, -15]],
    ganglia: [[12, 894, 19], [10, 882, 5], [9, 874, -4], [8, 861, -13]],
    front: [[22, 889, 38], [23, 877, 12], [22, 869.5, -1], [20.5, 857, -6]],
    promontory: 904,
  },
};
const sacrum = (s: Side): Sacrum => SACRUM[s.guides.sex];

const SPINAL: SpinalNerve[] = [
  ...Array.from({ length: 8 }, (_, i): SpinalNerve => {
    const n = i + 1;
    return {
      segment: `C${n}`,
      label: `Right ${ORDINAL[i]} cervical nerve`,
      ganglion: `Right ${ORDINAL[i]} cervical spinal ganglion`,
      region: 'Neck',
      group: G.cervical,
      // The first two leave behind the joints of the atlas; each other one above the vertebra it is named for, the eighth below the last.
      opening: (s) => (n === 1 ? s.at(20, 1479, 58) : n === 2 ? s.at(18, 1458, 57) : s.opening(vertebra('cervical', n - 1))),
      out: (s) => (n === 1 ? s.at(29, 1476, 66) : n === 2 ? s.at(27, 1453, 66) : s.opening(vertebra('cervical', n - 1), [11, -3, 5])),
      mm: n < 5 ? 1.2 : 1.9,
    };
  }),
  ...Array.from({ length: 12 }, (_, i): SpinalNerve => ({
    segment: `T${i + 1}`,
    label: `Right ${ORDINAL[i]} thoracic nerve`,
    ganglion: `Right ${ORDINAL[i]} thoracic spinal ganglion`,
    region: 'Thorax',
    group: G.thoracic,
    opening: (s) => s.opening(vertebra('thoracic', i + 1)),
    // The first comes out below the neck of the first rib, and climbs in front of it.
    out: (s) => s.opening(vertebra('thoracic', i + 1), i === 0 ? [6, -5, 11] : [10, -1, 1]),
    mm: i === 0 ? 1.8 : 1.3,
  })),
  ...Array.from({ length: 5 }, (_, i): SpinalNerve => ({
    segment: `L${i + 1}`,
    label: `Right ${ORDINAL[i]} lumbar nerve`,
    ganglion: `Right ${ORDINAL[i]} lumbar spinal ganglion`,
    region: 'Abdomen',
    group: G.lumbar,
    opening: (s) => s.opening(vertebra('lumbar', i + 1)),
    out: (s) => s.opening(vertebra('lumbar', i + 1), [10, -7, 6]),
    mm: [1.6, 1.8, 2, 2.4, 2.6][i]!,
  })),
  ...Array.from({ length: 4 }, (_, i): SpinalNerve => ({
    segment: `S${i + 1}`,
    label: `Right ${ORDINAL[i]} sacral nerve`,
    ganglion: `Right ${ORDINAL[i]} sacral spinal ganglion`,
    region: 'Pelvis',
    group: G.sacral,
    // Its ganglion lies in the sacral canal; its front branch leaves by the sacrum's front opening.
    opening: (s) => s.exactly(...sacrum(s).ganglia[i]!),
    through: (s) => s.exactly(...sacrum(s).front[i]!),
    out: (s) => s.from(s.exactly(...sacrum(s).front[i]!), [4, -6, 10]),
    mm: [2.5, 2.1, 1.6, 1.2][i]!,
  })),
  {
    segment: 'S5',
    label: 'Right fifth sacral nerve',
    ganglion: 'Right fifth sacral spinal ganglion',
    region: 'Pelvis',
    group: G.sacral,
    opening: (s) => s.at(4.5, 816, -2),
    out: (s) => s.at(13, 804, 3),
    mm: 0.9,
  },
  {
    segment: 'Co',
    label: 'Right coccygeal nerve',
    region: 'Pelvis',
    group: G.sacral,
    opening: (s) => s.at(2.5, 808, -3),
    out: (s) => s.at(10, 794, 3),
    mm: 0.8,
  },
];

const isTail = (segment: string) => /^(L[2-5]|S|Co)/.test(segment);
const between = (a: Vec3, b: Vec3, t: number): Vec3 => [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * t) as Vec3;

/** Down the canal to an opening: in its middle, a little to the side. */
function downCanal(s: Side, from: number, to: Vec3, back: number): Vec3[] {
  const canal = [...s.guides.spine.canal.values()].map((o) => o.at).filter((p) => p[1] < from && p[1] > to[1] + 0.012);
  const sacral = sacrum(s).canal.map(([y, z]) => s.exactly(0, y, z));
  const all = [...canal, ...sacral.filter((p) => p[1] > to[1] + 0.008)];
  return all.map((p, i) => [p[0] + s.sign * (0.0015 + (0.004 * (i + 1)) / (all.length + 1)), p[1], p[2] + back]);
}

const spinalNerves: DrawnSpec[] = SPINAL.flatMap((n) => {
  const inside = n.region === 'Pelvis' ? ['Sacrum'] : [];
  const spec: DrawnSpec = {
    label: n.label,
    kind: 'nerve',
    region: n.region,
    group: n.group,
    draw: (s) => {
      const [at, out] = [n.opening(s), n.out(s)];
      if (isTail(n.segment)) {
        // Its roots are the cauda equina's; it starts where they come together.
        const up = downCanal(s, Infinity, at, 0).at(-1) ?? s.from(at, [-6, 12, -2]);
        return { lines: [{ path: [between(up, at, 0.45), at, ...(n.through ? [n.through(s)] : []), out], mm: [n.mm * 0.5, n.mm], inside }] };
      }
      const thin = n.mm * 0.5;
      return {
        lines: [
          { path: [s.cord(n.segment, [3, 0, 2.5]), at, out], mm: [thin, n.mm], inside },
          { path: [s.cord(n.segment, [3, 0, -2.5]), between(at, [0, at[1], at[2]], 0.15), out], mm: [thin, n.mm], inside },
        ],
      };
    },
  };
  if (!n.ganglion) return [spec];
  const ganglion: DrawnSpec = {
    label: n.ganglion,
    kind: 'ganglion',
    region: n.region,
    group: n.group,
    draw: (s) => {
      const [at, out] = [n.opening(s), n.out(s)];
      // On its nerve: S1 to S5's inside the sacral canal, the others' at the opening.
      return { chains: [{ path: [between(at, out, -0.12), between(at, out, 0.18)], nodes: 1, mm: n.mm * 1.45, spread: 0, onto: n.label }] };
    },
  };
  return [spec, ganglion];
});

const tail: DrawnSpec = {
  label: 'Cauda equina',
  kind: 'nerve',
  region: 'Abdomen',
  group: G.spinal,
  midline: 'both',
  draw: (s) => ({
    lines: SPINAL.filter((n) => isTail(n.segment)).flatMap((n) => {
      const at = n.opening(s);
      return [2, -2].map((back) => {
        const way = downCanal(s, s.at(0, 1030, 60)[1], at, back / 1000);
        const end = way.length > 0 ? between(way.at(-1)!, at, 0.5) : at;
        return { path: [s.cord(n.segment, [2, 0, back * 0.8]), ...way, end], mm: 0.55, inside: ['Sacrum'] };
      });
    }),
  }),
};

const spinal = (segment: string) => SPINAL.find((n) => n.segment === segment)!.label;

// ---------------------------------------------------------------- the cranial nerves

const cranial = nerve(G.cranial, 'Head');
const TEMPORAL = 'Right temporal bone';
/** The skull's openings on his own skull (mm): the oval, stylomastoid and jugular foramina, and the mandible's two. */
const oval = (s: Side) => s.at(25, 1498, 102.5);
const stylomastoid = (s: Side) => s.at(44, 1491, 82);
const jugular = (s: Side) => s.at(28, 1490, 74);
const mandibular = (s: Side) => s.at(43, 1470, 111);
const mental = (s: Side) => s.at(25, 1437, 158);

const cranialNerves: DrawnSpec[] = [
  // The bulb lies on the ethmoid's sieve plate: the nerve's threads go down through it into the nose.
  cranial('Right olfactory tract', (s) => ({ lines: [{ path: [s.at(11, 1546, 108), s.at(8, 1535, 122), s.at(5.5, 1527, 136), s.at(5.5, 1526.5, 145)], mm: [1, 1.1], inside: ['Ethmoid', 'Sphenoid bone', 'Frontal bone'] }] })),
  cranial('Right olfactory bulb', (s) => ({ chains: [{ path: [s.at(5.5, 1527, 137), s.at(5.5, 1526.5, 147)], nodes: 1, mm: 2.2, spread: 0, onto: 'Right olfactory tract' }] })),
  cranial('Right olfactory nerve', (s) => ({
    lines: ([[137, 131], [141, 139], [145, 148], [148, 155]] as const).map(([z, low]) => ({ path: [s.at(5.5, 1526, z), s.at(4.5, 1518, (z + low) / 2), s.at(3.5, 1507, low)], mm: [0.5, 0.35] as const, inside: ['Ethmoid', 'Frontal bone'] })),
  })),
  // Its two branches in the orbit, like the other nerves there, are BodyParts3D's.
  cranial('Trunk of right oculomotor nerve', (s) => ({ lines: [{ path: [s.at(4, 1531, 92), s.at(9, 1529, 99), s.at(14, 1529, 109), s.at(16, 1528.5, 118)], mm: [1.1, 1.1], inside: ['Sphenoid bone'] }] })),
  cranial('Right abducens nerve', (s) => ({ lines: [{ path: [s.at(5, 1503, 88), s.at(9, 1512, 90), s.at(15, 1521, 96), s.at(18, 1525, 108), s.at(20, 1527, 121), s.at(27, 1526, 133), s.at(33, 1525, 143)], mm: [0.9, 0.8], inside: ['Sphenoid bone', 'Occipital bone', TEMPORAL] }] })),
  cranial('Right trigeminal nerve', (s) => ({ lines: [{ path: [s.at(17, 1515, 86), s.at(19, 1518, 92), s.at(20.5, 1518, 97)], mm: [1.5, 1.8], inside: [TEMPORAL, 'Sphenoid bone'] }] })),
  { ...cranial('Right trigeminal ganglion', (s) => ({ chains: [{ path: [s.at(19.5, 1518.5, 96), s.at(22, 1516, 98)], nodes: 1, mm: 3, spread: 0 }] })), kind: 'ganglion' },
  cranial('Right maxillary nerve', (s) => ({ lines: [{ path: [s.on('Right trigeminal nerve', 1), s.at(20, 1514, 107), s.at(22, 1511, 117), s.at(24, 1511, 124)], mm: 1.3, inside: ['Sphenoid bone', 'Right maxilla', 'Right palatine bone'] }] })),
  cranial('Right infra-orbital nerve', (s) => ({
    lines: [
      { path: [s.on('Right maxillary nerve', 1), s.at(26, 1510, 136), s.at(28, 1507, 148), s.at(28, 1500, 156), s.at(26, 1492, 160)], mm: [1.2, 0.9], inside: ['Right maxilla', 'Right zygomatic bone', 'Sphenoid bone'] },
      ...([[14, 1492, 168], [20, 1478, 166], [33, 1484, 158]] as Mm[]).map((p) => ({ path: [s.on('Right infra-orbital nerve', 0.92), s.at(...p)], mm: [0.8, 0.4] as const })),
    ],
  })),
  cranial('Right mandibular nerve', (s) => ({ lines: [{ path: [s.on('Right trigeminal nerve', 1), s.at(24, 1508, 101), oval(s), s.at(27, 1489, 104)], mm: 1.6, inside: ['Sphenoid bone', TEMPORAL] }] })),
  cranial('Right auriculotemporal nerve', (s) => ({ lines: [{ path: [s.on('Right mandibular nerve', 1), s.at(37, 1490, 97), s.at(49, 1492, 90), s.at(60, 1501, 92), s.at(67, 1518, 95), s.at(70, 1540, 97), s.at(68, 1562, 94)], mm: [0.9, 0.6], shallow: { from: 0.55, to: 1, mm: 3 } }] })),
  cranial('Right buccal nerve', (s) => ({ lines: [{ path: [s.on('Right mandibular nerve', 1), s.at(33, 1487, 118), s.at(40, 1473, 131), s.at(38, 1462, 146)], mm: [0.9, 0.6], shallow: { from: 0.8, to: 1, mm: 6 } }] })),
  cranial('Right lingual nerve', (s) => ({ lines: [{ path: [s.on('Right mandibular nerve', 1), s.at(32, 1477, 111), s.at(31, 1461, 121), s.at(24, 1451, 137), s.at(14, 1454, 152)], mm: [1.1, 0.7] }] })),
  cranial('Right inferior alveolar nerve', (s) => ({ lines: [{ path: [s.on('Right mandibular nerve', 1), s.at(35, 1479, 107), mandibular(s), s.at(44, 1457, 117), s.at(41, 1446, 133), s.at(33, 1439, 148), s.at(26, 1437, 155)], mm: [1.2, 0.8], inside: ['Mandible'] }] })),
  cranial('Right mental nerve', (s) => ({ lines: [{ path: [s.on('Right inferior alveolar nerve', 1), mental(s), s.at(23, 1444, 163), s.at(15, 1452, 169)], mm: [0.8, 0.5], inside: ['Mandible'] }, { path: [s.on('Right mental nerve', 0.35), s.at(16, 1433, 167)], mm: [0.7, 0.4], inside: ['Mandible'] }] })),
  cranial('Right facial nerve', (s) => ({ lines: [{ path: [s.at(13, 1505, 82), s.at(26, 1510, 78), s.at(36, 1510, 83), s.at(42, 1502, 80), stylomastoid(s), s.at(49, 1483, 89), s.at(53, 1480, 98)], mm: 1.2, inside: [TEMPORAL] }] })),
  cranial('Temporal branch of right facial nerve', (s) => ({ lines: [{ path: [s.on('Right facial nerve', 1), s.at(59, 1494, 106), s.at(62, 1514, 118), s.at(60, 1532, 133), s.at(51, 1548, 149)], mm: [0.8, 0.5], shallow: { from: 0.25, to: 1, mm: 3.5 } }] })),
  cranial('Zygomatic branch of right facial nerve', (s) => ({ lines: [{ path: [s.on('Right facial nerve', 1), s.at(57, 1489, 116), s.at(52, 1500, 137), s.at(42, 1510, 152)], mm: [0.8, 0.5], shallow: { from: 0.3, to: 1, mm: 4 } }] })),
  cranial('Buccal branch of right facial nerve', (s) => ({ lines: [{ path: [s.on('Right facial nerve', 1), s.at(56, 1477, 118), s.at(46, 1475, 142), s.at(30, 1475, 160)], mm: [0.8, 0.5], shallow: { from: 0.3, to: 1, mm: 4.5 } }] })),
  cranial('Marginal mandibular branch of right facial nerve', (s) => ({ lines: [{ path: [s.on('Right facial nerve', 1), s.at(54, 1461, 104), s.at(48, 1443, 124), s.at(36, 1433, 146), s.at(20, 1433, 163)], mm: [0.8, 0.5], shallow: { from: 0.3, to: 1, mm: 4 } }] })),
  cranial('Cervical branch of right facial nerve', (s) => ({ lines: [{ path: [s.on('Right facial nerve', 1), s.at(53, 1458, 99), s.at(46, 1432, 106), s.at(34, 1408, 116)], mm: [0.8, 0.5], shallow: { from: 0.3, to: 1, mm: 4 } }] })),
  cranial('Right posterior auricular nerve', (s) => ({ lines: [{ path: [s.on('Right facial nerve', 0.72), s.at(54, 1490, 74), s.at(64, 1503, 66), s.at(66, 1518, 56)], mm: [0.7, 0.5], shallow: { from: 0.4, to: 1, mm: 3 } }] })),
  cranial('Right vestibulocochlear nerve', (s) => ({ lines: [{ path: [s.at(14, 1503, 78), s.at(26, 1508.5, 75), s.at(35, 1509, 77)], mm: 1.3, inside: [TEMPORAL] }] })),
  cranial('Right glossopharyngeal nerve', (s) => ({ lines: [{ path: [s.at(11, 1497, 76), s.at(20, 1494, 76), jugular(s), s.at(31, 1477, 84), s.at(28, 1460, 98), s.at(20, 1451, 113), s.at(12, 1447, 123)], mm: [1, 0.8], inside: [TEMPORAL, 'Occipital bone'] }] })),
  cranial('Right vagus nerve', (s) => {
    const down = [s.at(10.5, 1493.5, 73), s.at(20, 1492, 74), s.at(28.5, 1488.5, 73), s.at(30, 1474, 80), s.at(28, 1448, 92), s.at(25, 1418, 103), ...s.along('Right common carotid artery', 0.95, 0.35, [7, 0, -6])];
    // Across the front of the subclavian artery on the right, and of the arch of the aorta on the left; then the back of
    // the lung's root, and onto the oesophagus: the left one its front, the right one its back.
    const chest = s.side === 'right'
      ? [s.at(20, 1326, 104), s.at(17, 1305, 94), s.at(17, 1284, 80), s.at(12, 1262, 73), s.at(2, 1235, 73), s.at(-4, 1190, 76), s.at(-10, 1140, 88), s.at(-14, 1112, 100), s.at(-24, 1098, 112)]
      : [s.at(27, 1322, 104), s.at(36, 1302, 100), s.at(40, 1284, 88), s.at(30, 1264, 72), s.at(12, 1240, 84), s.at(9, 1195, 95), s.at(13, 1145, 110), s.at(16, 1116, 124), s.at(24, 1100, 140)];
    return { lines: [{ path: [...down, ...chest], mm: [1.5, 1.1], inside: [TEMPORAL, 'Occipital bone'] }] };
  }),
  cranial('Right superior laryngeal nerve', (s) => ({ lines: [{ path: [s.on('Right vagus nerve', 0.1), s.at(25, 1455, 97), s.at(23, 1441, 106)], mm: 0.8 }] }), { region: 'Neck' }),
  cranial('Right internal laryngeal nerve', (s) => ({ lines: [{ path: [s.on('Right superior laryngeal nerve', 1), s.at(22, 1433, 113), s.at(14, 1428, 116)], mm: 0.7 }] }), { region: 'Neck' }),
  cranial('Right external laryngeal nerve', (s) => ({ lines: [{ path: [s.on('Right superior laryngeal nerve', 1), s.at(22, 1420, 107), s.at(16, 1400, 109)], mm: 0.6 }] }), { region: 'Neck' }),
  cranial('Right recurrent laryngeal nerve', (s) => {
    // Under the subclavian artery on the right, under the arch of the aorta on the left.
    const hook = s.side === 'right' ? [s.at(25, 1331, 99), s.at(22, 1330, 91), s.at(16, 1340, 87)] : [s.at(31, 1275, 84), s.at(22, 1270, 79), s.at(16, 1284, 80)];
    return { lines: [{ path: [s.on('Right vagus nerve', s.side === 'right' ? 0.42 : 0.53), ...hook, s.at(15, 1352, 89), s.at(15, 1378, 92), s.at(13, 1394, 95)], mm: 0.8 }] };
  }, { region: 'Neck' }),
  cranial('Right spinal accessory nerve', (s) => ({
    lines: [
      { path: [s.cord('C5', [5, 0, -1]), s.cord('C3', [5.5, 0, -1])], mm: 0.6 },
      { path: [s.on('Right spinal accessory nerve', 1), s.at(8.5, 1475, 62), s.at(12, 1491, 68), s.at(21, 1492, 71.5), s.at(29, 1487, 71), s.at(36, 1472, 74), s.at(46, 1452, 73), s.at(55, 1425, 66), s.at(62, 1392, 54), s.at(66, 1352, 32), s.at(62, 1305, 4), s.at(58, 1255, -9)], mm: [0.7, 1], inside: [TEMPORAL, 'Occipital bone'] },
    ],
  }), { region: 'Neck' }),
  cranial('Right hypoglossal nerve', (s) => ({ lines: [{ path: [s.at(8, 1491, 77), s.at(17, 1487, 73), s.at(27, 1478, 79), s.at(31, 1458, 90), s.at(30, 1444, 104), s.at(25, 1441, 119), s.at(14, 1446, 140)], mm: [1.2, 0.8], inside: ['Occipital bone', TEMPORAL] }] })),
];

// ---------------------------------------------------------------- the neck and the back of the head

const neck = nerve(G.neck, 'Neck');
const neckNerves: DrawnSpec[] = [
  neck('Right greater occipital nerve', (s) => ({ lines: [{ path: [s.on(spinal('C2'), 0.6), s.at(21, 1455, 45), s.at(17, 1462, 30), s.at(20, 1480, 12), s.at(26, 1502, -4), s.at(30, 1532, -16), s.at(31, 1562, -20)], mm: [1.1, 0.6], shallow: { from: 0.6, to: 1, mm: 3 } }] }), { region: 'Head' }),
  neck('Right lesser occipital nerve', (s) => ({ lines: [{ path: [s.on(spinal('C2'), 1), s.at(38, 1441, 68), s.at(50, 1433, 70), s.at(55, 1452, 64), s.at(57, 1482, 50), s.at(59, 1512, 36), s.at(58, 1535, 26)], mm: [0.9, 0.5], shallow: { from: 0.45, to: 1, mm: 3 } }] }), { region: 'Head' }),
  neck('Right great auricular nerve', (s) => ({ lines: [{ path: [s.on(spinal('C3'), 1), s.at(38, 1428, 74), s.at(51, 1424, 78), s.at(55, 1444, 85), s.at(58, 1468, 88), s.at(65, 1487, 86)], mm: [1, 0.6], shallow: { from: 0.4, to: 1, mm: 3.5 } }] })),
  neck('Right transverse cervical nerve', (s) => ({ lines: [{ path: [s.on(spinal('C3'), 1), s.at(38, 1424, 75), s.at(51, 1417, 82), s.at(46, 1412, 104), s.at(32, 1412, 120), s.at(14, 1414, 130)], mm: [0.9, 0.5], shallow: { from: 0.4, to: 1, mm: 3.5 } }] })),
  neck('Right supraclavicular nerve', (s) => ({
    lines: [
      { path: [s.on(spinal('C4'), 1), s.at(38, 1409, 80), s.at(52, 1398, 82), s.at(56, 1376, 90)], mm: 1 },
      ...([[[42, 1345, 124], [34, 1318, 143]], [[72, 1345, 118], [74, 1312, 132]], [[92, 1352, 88], [116, 1338, 84]]] as Mm[][]).map((way) => ({
        path: [s.on('Right supraclavicular nerve', 1), ...way.map((p) => s.at(...p))],
        mm: [0.8, 0.5] as const,
        shallow: { from: 0.3, to: 1, mm: 3.5 },
      })),
    ],
  })),
  neck('Right phrenic nerve', (s) => {
    const down = [s.at(33, 1404, 88), s.at(39, 1388, 98), s.at(35, 1362, 104), s.at(30, 1344, 112)];
    const chest = s.side === 'right'
      ? [s.at(31, 1320, 119), s.at(30, 1292, 120), s.at(36, 1265, 121), s.at(42, 1235, 124), s.at(40, 1205, 122), s.at(38, 1190, 122)]
      : [s.at(33, 1320, 117), s.at(43, 1296, 116), s.at(50, 1272, 120), s.at(68, 1242, 135), s.at(82, 1212, 145), s.at(84, 1186, 148)];
    return {
      lines: [
        { path: [s.on(spinal('C4'), 1), ...down, ...chest], mm: 1.1 },
        { path: [s.on(spinal('C5'), 1), s.at(31, 1392, 88), s.on('Right phrenic nerve', 0.12)], mm: 0.7 },
        ...[[18, -5, 22], [22, -6, -18], [-10, -4, 16]].map((o) => {
          const [x, y, z] = s.side === 'right' ? [38, 1190, 122] : [84, 1186, 148];
          return { path: [s.on('Right phrenic nerve', 1), s.at(x! + o[0]! * (s.side === 'left' ? 0.4 : 1), y! + o[1]!, z! + o[2]! * (s.side === 'left' ? 0.6 : 1))], mm: [0.8, 0.4] as const };
        }),
      ],
    };
  }, { region: 'Thorax' }),
];

// ---------------------------------------------------------------- the arm

const arm = nerve(G.arm, 'Upper limb');
const AXILLARY = 'Right axillary artery';
const BRACHIAL = 'Right brachial artery';
const DEEP = 'Right deep brachial artery';
const PLEXUS = 'Right brachial plexus';
/** The plexus's lines, by their place in it: later nerves leave from its cords. */
const CORD = { lateral: 7, posterior: 8, medial: 9 } as const;

const FINGERS: readonly Finger[] = ['thumb', 'index finger', 'middle finger', 'ring finger', 'little finger'];
type Joined = ReturnType<Side['on']>;

/** Down the palm or the back of the hand to the edges of the fingers. */
const toFingers = (s: Side, from: Joined, face: 'palm' | 'back', edges: readonly (readonly [Finger, Edge])[], to = 3) =>
  branches(from, FINGERS, {
    edges,
    next: 'inner',
    divide: (f) => (f === 'thumb' ? 0.5 : 0.78),
    beside: (f, edge, at) => {
      const e = edge === 'outer' ? 1 : -1;
      return s.beside(METACARPAL[f], at, f === 'thumb' ? (face === 'palm' ? [0.5 * e - 0.4, 0, 0.6 * e + 1] : [0.5 * e + 0.6, 0, 0.6 * e - 0.8]) : [0.9 * e, 0, face === 'palm' ? 1 : -1], face === 'palm' ? 4 : 2.5);
    },
    along: (f, edge) => finger(s, f, edge, face, to),
  }, [0.9, 0.7, 0.4]);

const armNerves: DrawnSpec[] = [
  arm(PLEXUS, (s) => {
    const [upper, middle, lower] = [s.at(47, 1381, 88), s.at(48, 1373, 86), s.at(49, 1365, 85)];
    const under = { lateral: s.at(74, 1351, 100), posterior: s.at(73, 1348, 92), medial: s.at(71, 1341, 92) };
    return {
      lines: [
        { path: [s.on(spinal('C5'), 1), s.at(36, 1396, 83), upper], mm: 1.8 },
        { path: [s.on(spinal('C6'), 1), s.at(36, 1388, 83), upper], mm: 1.9 },
        { path: [s.on(spinal('C7'), 1), s.at(36, 1378, 82), middle], mm: 1.9 },
        { path: [s.on(spinal('C8'), 1), s.at(35, 1370, 80), lower], mm: 1.9 },
        { path: [s.on(spinal('T1'), 1), s.at(29, 1355, 85), s.at(38, 1363, 87), lower], mm: 1.7 },
        { path: [upper, under.posterior], mm: 1.4 },
        { path: [lower, under.posterior], mm: 1.3 },
        { path: [upper, under.lateral, ...s.along(AXILLARY, 0.12, 0.62, [6, 5, 3], [6, 2, 4])], mm: 2 },
        { path: [middle, under.posterior, ...s.along(AXILLARY, 0.12, 0.62, [3, 2, -7], [2, 0, -7])], mm: 2.1 },
        { path: [lower, under.medial, ...s.along(AXILLARY, 0.12, 0.62, [-3, -5, -2], [-5, -3, 1])], mm: 1.9 },
        { path: [middle, under.lateral], mm: 1.4 },
      ],
    };
  }, { own: true, region: 'Neck' }),
  arm('Right dorsal scapular nerve', (s) => ({ lines: [{ path: [s.on(spinal('C5'), 1), s.at(35, 1392, 74), ...s.along('Right dorsal scapular artery', 0.12, 0.95, [2, 0, -1])], mm: [0.9, 0.6] }] }), { region: 'Neck' }),
  arm('Right suprascapular nerve', (s) => ({ lines: [{ path: [s.on(PLEXUS, 1, 0), s.at(62, 1368, 86), ...s.along('Right suprascapular artery', 0.35, 1, [0, 2, -2])], mm: [1.3, 0.8] }] })),
  arm('Right long thoracic nerve', (s) => ({ lines: [{ path: [s.on(spinal('C6'), 1), s.at(38, 1378, 76), s.at(62, 1354, 84), s.at(90, 1322, 94), s.at(110, 1284, 101), s.at(122, 1240, 108), s.at(130, 1185, 112), s.at(133, 1130, 112)], mm: [1, 0.6] }] }), { region: 'Thorax' }),
  arm('Right lateral pectoral nerve', (s) => ({ lines: [{ path: [s.on(PLEXUS, 0.45, CORD.lateral), ...s.along('Pectoral branch of right thoraco-acromial artery', 0.12, 1, [2, 1, 1])], mm: [0.9, 0.5] }] }), { region: 'Thorax' }),
  arm('Right medial pectoral nerve', (s) => ({ lines: [{ path: [s.on(PLEXUS, 0.55, CORD.medial), s.at(97, 1306, 114), s.at(102, 1283, 133), s.at(108, 1258, 145)], mm: [0.9, 0.5] }] }), { region: 'Thorax' }),
  arm('Right thoracodorsal nerve', (s) => ({ lines: [{ path: [s.on(PLEXUS, 0.86, CORD.posterior), ...s.along('Right thoracodorsal artery', 0.05, 1, [-2, 0, 2])], mm: [1, 0.6] }] }), { region: 'Thorax' }),
  arm('Right axillary nerve', (s) => ({ lines: [{ path: [s.on(PLEXUS, 1, CORD.posterior), ...s.along('Right posterior circumflex humeral artery', 0.12, 1, [0, 3, 0]), s.at(196, 1290, 90)], mm: [1.5, 0.8] }] })),
  arm('Right musculocutaneous nerve', (s) => ({
    lines: [{ path: [s.on(PLEXUS, 1, CORD.lateral), s.by(BRACHIAL, 0.02, [9, 0, 8]), s.by(BRACHIAL, 0.2, [13, 0, 13]), s.by(BRACHIAL, 0.45, [14, 0, 19]), s.by(BRACHIAL, 0.7, [15, 0, 20]), s.at(226, 1056, 98)], mm: [1.4, 1] }],
  })),
  arm('Lateral cutaneous nerve of right forearm', (s) => ({ lines: [{ path: [s.on('Right musculocutaneous nerve', 1), ...s.along('Right cephalic vein', s.level('Right cephalic vein', s.at(236, 1018, 104)), 0.94, [-5, 0, 3], [-5, 0, 5])], mm: [1, 0.5], shallow: { from: 0.15, to: 1, mm: 3 } }] })),
  arm('Medial cutaneous nerve of right arm', (s) => ({ lines: [{ path: [s.on(PLEXUS, 0.9, CORD.medial), s.at(143, 1240, 87), s.at(154, 1190, 78), s.at(166, 1130, 66), s.at(176, 1070, 58)], mm: [0.8, 0.5], shallow: { from: 0.4, to: 1, mm: 4 } }] })),
  arm('Medial cutaneous nerve of right forearm', (s) => ({ lines: [{ path: [s.on(PLEXUS, 0.96, CORD.medial), ...s.along('Right basilic vein', 0.05, 0.9, [4, 0, 2], [4, 0, 3])], mm: [1, 0.5], shallow: { from: 0.35, to: 1, mm: 3 } }] })),
  arm('Right median nerve', (s) => {
    // Its two roots clasp the artery; it lies outside the artery in the upper arm, crosses it, and is inside it at the elbow.
    const root = s.by(AXILLARY, 0.86, [2, 0, 7]);
    return {
      lines: [
        {
          path: [
            s.on(PLEXUS, 1, CORD.lateral), root, s.by(BRACHIAL, 0.08, [6, 0, 5]), s.by(BRACHIAL, 0.3, [5, 0, 5]), s.by(BRACHIAL, 0.52, [0, 0, 6]), s.by(BRACHIAL, 0.75, [-5, 0, 4]), s.by(BRACHIAL, 0.97, [-7, 0, 2]),
            s.at(214, 985, 91), s.at(226, 945, 103), s.at(237, 900, 111), s.at(248, 855, 121), s.at(256, 822, 130), s.at(258, 803, 133), s.at(257, 784, 136),
          ],
          mm: [2, 1.6],
        },
        { path: [s.on(PLEXUS, 1, CORD.medial), root], mm: 1.4 },
      ],
    };
  }),
  arm('Right anterior interosseous nerve', (s) => ({ lines: [{ path: [s.on('Right median nerve', 0.57), ...s.along('Right anterior interosseous artery', 0.08, 1, [2, 0, 1]), s.at(246, 830, 112)], mm: [1, 0.6] }] })),
  arm('Palmar digital branches of right median nerve', (s) => ({
    lines: toFingers(s, s.on('Right median nerve', 1), 'palm', [['thumb', 'outer'], ['thumb', 'inner'], ['index finger', 'outer'], ['index finger', 'inner'], ['middle finger', 'outer'], ['middle finger', 'inner'], ['ring finger', 'outer']]),
  }), { own: true }),
  arm('Right ulnar nerve', (s) => ({
    lines: [{
      path: [
        s.on(PLEXUS, 1, CORD.medial), s.by(AXILLARY, 0.95, [-6, 0, 0]), s.by(BRACHIAL, 0.2, [-7, 0, 1]), s.by(BRACHIAL, 0.42, [-8, 0, -2]),
        ...s.along('Right superior ulnar collateral artery', 0.35, 0.95, [-2, 0, 0]), s.at(192, 1022, 63), s.at(203, 1002, 78), s.at(208, 975, 90),
        ...s.along('Right ulnar artery', 0.35, 0.96, [-5, 0, 0], [-4, 0, 3]), s.at(240, 792, 139),
      ],
      mm: [1.8, 1.4],
    }],
  })),
  arm('Dorsal branch of right ulnar nerve', (s) => ({
    lines: [
      { path: [s.on('Right ulnar nerve', 0.84), s.at(228, 838, 112), s.at(229, 812, 107), s.beside(METACARPAL['little finger'], 0.15, [-0.6, 0, -1], 3)], mm: [0.9, 0.7], shallow: { from: 0.4, to: 1, mm: 3 } },
      ...toFingers(s, s.on('Dorsal branch of right ulnar nerve', 1), 'back', [['little finger', 'inner'], ['little finger', 'outer'], ['ring finger', 'inner']], 2),
    ],
  })),
  arm('Superficial branch of right ulnar nerve', (s) => ({ lines: [{ path: [s.on('Right ulnar nerve', 1), s.at(240, 780, 142), s.at(238, 768, 142)], mm: 1 }] })),
  arm('Palmar digital branches of right ulnar nerve', (s) => ({ lines: toFingers(s, s.on('Superficial branch of right ulnar nerve', 1), 'palm', [['little finger', 'inner'], ['little finger', 'outer'], ['ring finger', 'inner']]) }), { own: true }),
  arm('Deep branch of right ulnar nerve', (s) => ({ lines: [{ path: [s.on('Right ulnar nerve', 1), s.at(243, 779, 134), ...s.along('Right deep palmar arch', 0.3, 0.85, [0, -3, 1])], mm: [0.9, 0.5] }] })),
  arm('Right radial nerve', (s) => ({
    lines: [{
      path: [
        s.on(PLEXUS, 1, CORD.posterior), s.by(BRACHIAL, 0.03, [1, 0, -9]), s.by(BRACHIAL, 0.2, [0, 0, -13]), ...s.along(DEEP, 0.12, 0.95, [1, 3, -1]),
        ...s.along('Radial collateral branch of right deep brachial artery', 0.2, 0.9, [2, 2, 0]), s.at(237, 1060, 72), s.at(236, 1046, 88),
      ],
      mm: [2, 1.6],
    }],
  })),
  arm('Posterior cutaneous nerve of right forearm', (s) => ({ lines: [{ path: [s.on('Right radial nerve', 0.7), s.at(226, 1085, 46), s.at(240, 1040, 54), s.at(247, 990, 58), s.at(256, 920, 68), s.at(262, 850, 84), s.at(263, 815, 93)], mm: [0.9, 0.5], shallow: { from: 0.2, to: 1, mm: 3 } }] })),
  arm('Superficial branch of right radial nerve', (s) => ({
    lines: [
      { path: [s.on('Right radial nerve', 1), s.at(238, 1022, 94), ...s.along('Right radial artery', 0.2, 0.62, [6, 0, 2]), s.at(279, 840, 106), s.at(286, 808, 109), s.at(286, 790, 113)], mm: [1.2, 0.9], shallow: { from: 0.72, to: 1, mm: 3 } },
      ...toFingers(s, s.on('Superficial branch of right radial nerve', 1), 'back', [['thumb', 'outer'], ['thumb', 'inner'], ['index finger', 'outer'], ['index finger', 'inner'], ['middle finger', 'outer']], 1),
    ],
  })),
  arm('Right posterior interosseous nerve', (s) => ({ lines: [{ path: [s.on('Right radial nerve', 1), s.at(243, 1022, 82), s.at(247, 1000, 68), s.at(243, 970, 61), s.at(243, 920, 70), s.at(250, 860, 84), s.at(256, 815, 98)], mm: [1.2, 0.6] }] })),
];

// ---------------------------------------------------------------- the chest and belly wall

const trunk = nerve(G.trunk, 'Thorax');
/** Where the lower nerves of the chest wall end, in the front of the belly: [from the midline, up] mm. */
const BELLY: Record<number, readonly [number, number]> = { 7: [16, 1128], 8: [16, 1088], 9: [16, 1045], 10: [16, 1002], 11: [16, 958], 12: [18, 912] };

/** How far along `path` its first `n` places reach, as a share of its length. */
function shareOf(path: readonly Vec3[], n: number): number {
  const length = (ps: readonly Vec3[]) => ps.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - ps[i]![0], p[1] - ps[i]![1], p[2] - ps[i]![2]), 0);
  return length(path.slice(0, n)) / length(path);
}

/** On from a rib's front end, round the belly's wall to a place near the midline. */
function roundBelly(from: Vec3, s: Side, [x, y]: readonly [number, number]): Vec3[] {
  const middle = s.at(0, y, 100);
  const end = s.at(x, y, 225);
  const out = (p: Vec3) => s.sign * (p[0] - middle[0]);
  const [turn, turned] = [from, end].map((p) => Math.atan2(p[2] - middle[2], out(p))) as [number, number];
  const [far, near] = [from, end].map((p) => Math.hypot(out(p), p[2] - middle[2])) as [number, number];
  return [0.2, 0.4, 0.6, 0.8, 1].map((t): Vec3 => {
    const [a, r] = [turn + (turned - turn) * t, far + (near - far) * t];
    return [middle[0] + s.sign * Math.cos(a) * r, from[1] + (end[1] - from[1]) * t, middle[2] + Math.sin(a) * r];
  });
}

const trunkNerves: DrawnSpec[] = [
  ...Array.from({ length: 11 }, (_, i): DrawnSpec => {
    const n = i + 1;
    return trunk(`Right ${ORDINAL[i]} intercostal nerve`, (s) => {
      const from = s.opening(vertebra('thoracic', n), [10, -1, 1]);
      const rib = s.underRib(`Right ${ORDINAL[i]} rib`);
      // It joins the rib's lower edge a little way out from the spine, where the rib has come level with it.
      const first = rib.findIndex((p) => Math.abs(p[0]) > Math.abs(from[0]) + 0.022 && p[1] < from[1] + 0.003);
      const along = rib.slice(Math.max(1, first), -1);
      const end = BELLY[n];
      // The upper six go on between the rib cartilages to the breastbone; the lower ones into the belly's wall.
      if (!end) return { lines: [{ path: [s.on(`Right ${ORDINAL[i]} thoracic nerve`, 1), ...along, s.beside(`Right ${ORDINAL[i]} costal cartilage`, n < 6 ? 0.45 : 0.4, [0, -1, 0], 3)], mm: [1.2, 0.7] }] };
      const on = roundBelly(along.at(-1)!, s, end);
      return { lines: [{ path: [s.on(`Right ${ORDINAL[i]} thoracic nerve`, 1), ...along, ...on], mm: [1.2, 0.5], shallow: { from: shareOf([from, ...along, ...on], along.length + 1), to: 1, mm: 13 } }] };
    });
  }),
  trunk('Right subcostal nerve', (s) => {
    const from = s.opening('Twelfth thoracic vertebra', [10, -1, 1]);
    const along = s.underRib('Right twelfth rib').slice(2, -1).map((p): Vec3 => [p[0], p[1] - 0.006, p[2]]);
    const on = roundBelly(along.at(-1)!, s, BELLY[12]!);
    return { lines: [{ path: [s.on('Right twelfth thoracic nerve', 1), ...along, ...on], mm: [1.2, 0.5], shallow: { from: shareOf([from, ...along, ...on], along.length + 1), to: 1, mm: 13 } }] };
  }, { region: 'Abdomen' }),
];

// ---------------------------------------------------------------- the leg

const leg = nerve(G.leg, 'Lower limb');
const FEMORAL = 'Right femoral artery';
const ANTERIOR_TIBIAL = 'Right anterior tibial artery';
const POSTERIOR_TIBIAL = 'Right posterior tibial artery';
const TOES: readonly Toe[] = ['big toe', 'second toe', 'third toe', 'fourth toe', 'little toe'];
const toToes = (s: Side, from: Joined, edges: readonly (readonly [Toe, Edge])[]) =>
  branches(from, TOES, {
    edges,
    next: 'outer',
    beside: (t, edge, at) => s.beside(METATARSAL[t], at, [edge === 'outer' ? 0.9 : -0.9, -0.9, 0], 3),
    along: (t, edge) => toe(s, t, edge, 'sole'),
  }, [0.9, 0.7, 0.4]);
const topFork = (s: Side, t: Toe, edge: 'outer' | 'inner') => s.beside(METATARSAL[t], 0.7, [edge === 'outer' ? 0.8 : -0.8, 1, 0], 2.5);

const legNerves: DrawnSpec[] = [
  leg('Right iliohypogastric nerve', (s) => ({ lines: [{ path: [s.on(spinal('L1'), 1), s.at(38, 1022, 66), s.at(62, 1000, 58), s.at(92, 975, 62), s.at(122, 957, 92), s.at(124, 930, 142), s.at(92, 893, 185), s.at(38, 862, 215)], mm: [1.1, 0.6], shallow: { from: 0.72, to: 1, mm: 10 } }] }), { region: 'Abdomen' }),
  leg('Right ilioinguinal nerve', (s) => ({ lines: [{ path: [s.on(spinal('L1'), 1), s.at(37, 1016, 68), s.at(60, 989, 60), s.at(88, 964, 64), s.at(114, 944, 92), s.at(118, 915, 132), s.at(92, 872, 160), s.at(52, 826, 176), s.at(30, 797, 172)], mm: [1, 0.6], shallow: { from: 0.78, to: 1, mm: 7 } }] }), { region: 'Abdomen' }),
  leg('Right genitofemoral nerve', (s) => ({
    lines: [
      { path: [s.on(spinal('L2'), 1), s.at(33, 990, 100), s.at(38, 960, 118), s.at(47, 915, 116), s.at(56, 880, 110)], mm: 0.9 },
      { path: [s.on('Right genitofemoral nerve', 1), s.at(65, 848, 122), s.at(58, 820, 146), s.at(36, 794, 160)], mm: [0.7, 0.5] },
      { path: [s.on('Right genitofemoral nerve', 1), s.at(66, 846, 118), s.at(62, 814, 143), s.at(62, 780, 152), s.at(63, 745, 156)], mm: [0.7, 0.5], shallow: { from: 0.75, to: 1, mm: 7 } },
    ],
  }), { region: 'Abdomen' }),
  leg('Right lateral femoral cutaneous nerve', (s) => ({ lines: [{ path: [s.on(spinal('L2'), 1), s.at(42, 988, 74), s.at(66, 955, 70), s.at(94, 920, 82), s.at(113, 882, 112), s.at(118, 856, 132), s.at(121, 815, 140), s.at(130, 745, 132), s.at(136, 660, 118), s.at(134, 560, 108), s.at(128, 470, 104)], mm: [1.1, 0.6], shallow: { from: 0.45, to: 1, mm: 5 } }] })),
  leg('Right femoral nerve', (s) => ({
    lines: [
      { path: [s.on(spinal('L3'), 1), s.at(38, 962, 78), s.at(56, 925, 92), s.at(68, 885, 106), s.at(69, 850, 122), s.by(FEMORAL, 0.03, [13, 0, 3]), s.by(FEMORAL, 0.12, [14, 0, 1])], mm: [2.2, 2.6] },
      { path: [s.on(spinal('L2'), 1), s.at(37, 985, 78), s.at(45, 950, 82), s.on('Right femoral nerve', 0.42)], mm: 1.4 },
      { path: [s.on(spinal('L4'), 1), s.at(38, 938, 76), s.on('Right femoral nerve', 0.45)], mm: 1.6 },
      { path: [s.on('Right femoral nerve', 0.96), s.at(82, 772, 124), ...s.along('Descending branch of right lateral circumflex femoral artery', 0.25, 0.85, [-3, 0, 2])], mm: [1.2, 0.6] },
      { path: [s.on('Right femoral nerve', 1), s.at(74, 740, 122), s.at(82, 680, 122), s.at(86, 620, 122)], mm: [1.2, 0.6] },
      { path: [s.on('Right femoral nerve', 1), s.by(FEMORAL, 0.3, [14, 0, -4]), s.by(FEMORAL, 0.6, [14, 0, 0]), s.at(66, 500, 104)], mm: [1.2, 0.6] },
    ],
  })),
  leg('Right intermediate femoral cutaneous nerve', (s) => ({ lines: [{ path: [s.on('Right femoral nerve', 0.94), s.at(70, 760, 150), s.at(74, 690, 160), s.at(78, 600, 158), s.at(82, 500, 145), s.at(84, 430, 135)], mm: [0.9, 0.5], shallow: { from: 0.2, to: 1, mm: 5 } }] })),
  leg('Right medial femoral cutaneous nerve', (s) => ({ lines: [{ path: [s.on('Right femoral nerve', 0.97), s.at(48, 740, 142), s.at(40, 660, 142), s.at(36, 570, 130), s.at(38, 480, 116), s.at(42, 420, 108)], mm: [0.9, 0.5], shallow: { from: 0.25, to: 1, mm: 5 } }] })),
  leg('Right saphenous nerve', (s) => ({
    lines: [{ path: [s.on('Right femoral nerve', 1), ...s.along(FEMORAL, 0.2, 0.86, [6, 0, 4], [-4, 0, 5]), ...s.along('Right great saphenous vein', s.level('Right great saphenous vein', s.at(45, 415, 70)), 0.97, [2, 0, 5], [3, 1, 3])], mm: [1.2, 0.6], shallow: { from: 0.58, to: 1, mm: 3.5 } }],
  })),
  leg('Right obturator nerve', (s) => ({
    lines: [
      { path: [s.on(spinal('L3'), 1), s.at(35, 958, 72), s.at(36, 925, 74), s.at(38, 890, 76), s.at(48, 858, 78), s.at(52, 832, 82), s.at(53, 808, 86), s.at(50, 797, 98), s.at(45, 790, 110)], mm: [1.4, 1.6] },
      { path: [s.on(spinal('L4'), 1), s.at(35, 930, 70), s.on('Right obturator nerve', 0.32)], mm: 1.1 },
      { path: [s.on('Right obturator nerve', 1), s.at(39, 772, 114), s.at(34, 730, 118), s.at(36, 670, 116), s.at(40, 610, 108)], mm: [1.2, 0.6] },
      { path: [s.on('Right obturator nerve', 1), s.at(45, 770, 102), s.at(46, 720, 88), s.at(48, 640, 78)], mm: [1.2, 0.6] },
    ],
  }), { region: 'Pelvis' }),
  leg('Right lumbosacral trunk', (s) => ({
    lines: [
      { path: [s.on(spinal('L5'), 1), s.before('Sacrum', 29, sacrum(s).promontory + 4, 4), s.before('Sacrum', 34, sacrum(s).promontory - 11, 4), s.at(43, 861, 44)], mm: 2.3 },
      { path: [s.on(spinal('L4'), 0.9), s.at(31, 930, 62), s.on('Right lumbosacral trunk', 0.35)], mm: 1.4 },
    ],
  }), { region: 'Pelvis' }),
  leg('Right sacral plexus', (s) => ({
    lines: [
      { path: [s.on('Right lumbosacral trunk', 1), s.at(51, 846, 36)], mm: [2.3, 2.6] },
      { path: [s.on(spinal('S1'), 1), s.at(38, 860, 40), s.at(51, 846, 36)], mm: [2.4, 2.6] },
      { path: [s.on(spinal('S2'), 1), s.at(38, 845, 32), s.at(51, 843, 34)], mm: [2, 2.2] },
      { path: [s.on(spinal('S3'), 1), s.at(34, 832, 26), s.at(50, 838, 31)], mm: [1.5, 1.8] },
      { path: [s.on(spinal('S4'), 1), s.at(30, 822, 20), s.at(44, 829, 27)], mm: [1.1, 1.1] },
    ],
  }), { own: true, region: 'Pelvis' }),
  leg('Right superior gluteal nerve', (s) => ({ lines: [{ path: [s.on('Right sacral plexus', 0.6, 0), s.at(56, 857, 24), s.at(66, 866, 11), s.at(88, 875, 20), s.at(112, 874, 44), s.at(130, 862, 78)], mm: [1.3, 0.7] }] }), { region: 'Pelvis' }),
  leg('Right inferior gluteal nerve', (s) => ({ lines: [{ path: [s.on('Right sacral plexus', 1, 2), s.at(60, 836, 18), s.at(70, 826, 2), s.at(88, 806, -4), s.at(104, 784, 6)], mm: [1.3, 0.7] }] }), { region: 'Pelvis' }),
  leg('Right pudendal nerve', (s) => ({ lines: [{ path: [s.on('Right sacral plexus', 1, 4), s.at(53, 820, 20), s.at(50, 806, 24), s.at(46, 792, 36), s.at(42, 780, 48), s.at(35, 771, 60), s.at(26, 765, 72), s.at(16, 765, 84), s.at(8, 770, 96)], mm: [1.2, 0.7] }] }), { region: 'Pelvis' }),
  leg('Right posterior femoral cutaneous nerve', (s) => ({ lines: [{ path: [s.on('Right sacral plexus', 1, 3), s.at(63, 826, 15), s.at(78, 785, 10), s.at(86, 740, 10), s.at(88, 660, 14), s.at(88, 560, 18), s.at(87, 470, 24), s.at(87, 410, 30)], mm: [1.2, 0.6], shallow: { from: 0.35, to: 1, mm: 5 } }] })),
  leg('Right sciatic nerve', (s) => ({ lines: [{ path: [s.on('Right sacral plexus', 1, 1), s.at(60, 831, 20), s.at(74, 806, 15), s.at(88, 775, 22), s.at(95, 735, 34), s.at(97, 670, 44), s.at(96, 600, 48), s.at(93, 530, 49), s.at(90, 480, 49)], mm: [4.2, 4] }] })),
  leg('Right tibial nerve', (s) => ({
    lines: [
      { path: [s.on('Right sciatic nerve', 1), s.at(86, 440, 46), s.by('Right popliteal artery', 0.5, [3, 0, -13]), s.by('Right popliteal artery', 0.75, [1, 0, -11]), s.by('Right popliteal artery', 0.98, [-3, 0, -7]), ...s.along(POSTERIOR_TIBIAL, 0.08, 0.96, [4, 0, -4], [3, 1, -4])], mm: [3, 1.9] },
      ...([[[72, 372, 38], [58, 330, 32]], [[95, 372, 40], [102, 330, 36]], [[84, 350, 40], [86, 290, 38]]] as Mm[][]).map((way) => ({ path: [s.on('Right tibial nerve', 0.17), ...way.map((p) => s.at(...p))], mm: [1, 0.6] as const })),
    ],
  })),
  leg('Medial calcaneal branch of right tibial nerve', (s) => ({ lines: [{ path: [s.on('Right tibial nerve', 0.95), s.at(60, -20, 56), s.at(60, -48, 48)], mm: [0.8, 0.5], shallow: { from: 0.4, to: 1, mm: 4 } }] })),
  leg('Right medial plantar nerve', (s) => ({ lines: [{ path: [s.on('Right tibial nerve', 1), ...s.along('Right medial plantar artery', 0.1, 1, [3, -1, 0]), s.at(83, -47, 140)], mm: [1.5, 1.1] }] })),
  leg('Right lateral plantar nerve', (s) => ({ lines: [{ path: [s.on('Right tibial nerve', 1), ...s.along('Right lateral plantar artery', 0.1, 1, [-3, -1, 0]), s.at(119, -57, 116)], mm: [1.4, 1] }] })),
  leg('Plantar digital branches of right medial plantar nerve', (s) => ({ lines: toToes(s, s.on('Right medial plantar nerve', 1), [['big toe', 'inner'], ['big toe', 'outer'], ['second toe', 'inner'], ['second toe', 'outer'], ['third toe', 'inner'], ['third toe', 'outer'], ['fourth toe', 'inner']]) }), { own: true }),
  leg('Plantar digital branches of right lateral plantar nerve', (s) => ({ lines: toToes(s, s.on('Right lateral plantar nerve', 1), [['fourth toe', 'outer'], ['little toe', 'inner'], ['little toe', 'outer']]) }), { own: true }),
  leg('Right common fibular nerve', (s) => ({ lines: [{ path: [s.on('Right sciatic nerve', 1), s.at(97, 440, 46), s.at(107, 402, 46), s.at(116, 368, 47), s.at(121, 345, 53), s.at(123, 330, 68)], mm: [2.4, 2] }] })),
  leg('Right deep fibular nerve', (s) => ({ lines: [{ path: [s.on('Right common fibular nerve', 1), s.at(118, 316, 86), s.at(107, 298, 90), ...s.along(ANTERIOR_TIBIAL, 0.2, 0.98, [4, 0, 3]), ...s.along('Right dorsalis pedis artery', 0.1, 1, [3, 2, 0]), topFork(s, 'big toe', 'outer'), ...toe(s, 'big toe', 'outer', 'top', 1)], mm: [1.5, 0.6] }] })),
  leg('Right superficial fibular nerve', (s) => ({ lines: [{ path: [s.on('Right common fibular nerve', 1), s.at(123, 305, 80), s.at(121, 250, 88), s.at(117, 180, 94), s.at(112, 110, 99), s.at(105, 60, 103)], mm: [1.5, 1], shallow: { from: 0.75, to: 1, mm: 4 } }] })),
  leg('Right medial dorsal cutaneous nerve', (s) => ({ lines: [{ path: [s.on('Right superficial fibular nerve', 1), s.at(92, 22, 108), s.at(88, -2, 128), topFork(s, 'big toe', 'inner'), ...toe(s, 'big toe', 'inner', 'top')], mm: [0.8, 0.4], shallow: { from: 0, to: 0.65, mm: 3 } }, { path: [s.on('Right medial dorsal cutaneous nerve', 0.38), topFork(s, 'second toe', 'outer'), ...toe(s, 'second toe', 'outer', 'top', 1)], mm: [0.6, 0.4] }] })),
  leg('Right intermediate dorsal cutaneous nerve', (s) => ({ lines: [{ path: [s.on('Right superficial fibular nerve', 1), s.at(103, 22, 106), s.at(104, -10, 126), topFork(s, 'third toe', 'outer'), ...toe(s, 'third toe', 'outer', 'top', 1)], mm: [0.8, 0.4], shallow: { from: 0, to: 0.65, mm: 3 } }, { path: [s.on('Right intermediate dorsal cutaneous nerve', 0.42), topFork(s, 'fourth toe', 'outer'), ...toe(s, 'fourth toe', 'outer', 'top', 1)], mm: [0.6, 0.4] }] })),
  leg('Right medial sural cutaneous nerve', (s) => ({ lines: [{ path: [s.on('Right tibial nerve', 0.14), ...s.along('Right small saphenous vein', 0.1, 0.42, [3, 0, 1])], mm: [1, 0.8], shallow: { from: 0.45, to: 1, mm: 5 } }] })),
  leg('Right lateral sural cutaneous nerve', (s) => ({ lines: [{ path: [s.on('Right common fibular nerve', 0.45), s.at(104, 365, 26), s.at(103, 310, 18), s.at(98, 250, 16), s.at(84, 214, 14), s.on('Right medial sural cutaneous nerve', 1)], mm: [0.9, 0.7], shallow: { from: 0.2, to: 0.9, mm: 4 } }] })),
  leg('Right sural nerve', (s) => ({ lines: [{ path: [s.on('Right medial sural cutaneous nerve', 1), ...s.along('Right small saphenous vein', 0.48, 0.97, [4, 0, 1], [3, 0, 2]), s.at(128, -45, 108), s.beside(METATARSAL['little toe'], 0.7, [1, 0.3, 0], 3), ...toe(s, 'little toe', 'outer', 'top', 1)], mm: [1, 0.5], shallow: { from: 0, to: 0.8, mm: 3.5 } }] })),
];

// ---------------------------------------------------------------- the sympathetic trunks

const autonomic = nerve(G.autonomic, 'Thorax');
/** The trunk beside the spine: in front of the ribs' heads in the chest, on the bodies' front edge in the belly. */
const beside = (s: Side, region: 'thoracic' | 'lumbar', n: number): Vec3 =>
  region === 'thoracic' ? s.opening(vertebra('thoracic', n), [n < 3 ? 7 : 6, 2, n < 3 ? 6 : 14]) : s.opening(vertebra('lumbar', n), [5, 6, 34]);
const TRUNK = 'Right sympathetic trunk';

const autonomicNerves: DrawnSpec[] = [
  autonomic(TRUNK, (s) => {
    const thorax = Array.from({ length: 12 }, (_, i) => beside(s, 'thoracic', i + 1));
    const belly = [1, 2, 3, 4].map((n) => beside(s, 'lumbar', n));
    // Over the last disc and the promontory, then down the sacrum's front between its openings, to meet at the coccyx.
    const { front, promontory } = sacrum(s);
    const pelvis = [s.onBody('Fifth lumbar vertebra', 17), s.before('Sacrum', 17, promontory, 3), ...front.map(([x, y]) => s.before('Sacrum', x - 7.5, y, 3)), s.before('Sacrum', 7, front[3]![1] - 13, 3), s.at(2, 803, 12)];
    const neckPart = [s.at(23, 1462, 82), s.at(24, 1435, 88), s.at(24, 1408, 95), s.at(24, 1385, 93), s.at(22, 1364, 80)];
    return {
      lines: [{ path: [...neckPart, ...thorax, ...belly, ...pelvis], mm: 0.9 }],
      chains: [
        { path: [thorax.slice(1)], nodes: 11, mm: 1.7, spread: 0.3, vessel: 0, onto: TRUNK },
        { path: [belly], nodes: 4, mm: 1.8, spread: 0.3, vessel: 0, onto: TRUNK },
        { path: [pelvis.slice(2, 6)], nodes: 4, mm: 1.5, spread: 0.3, vessel: 0, onto: TRUNK },
      ],
    };
  }),
  ...([['Right superior cervical ganglion', [23.5, 1458, 83], [24, 1440, 87], 3.2], ['Right middle cervical ganglion', [24, 1392, 94], [24, 1388, 93], 2], ['Right cervicothoracic ganglion', [22.5, 1366, 81], [22, 1361, 78], 2.8]] as [string, Mm, Mm, number][]).map(
    ([label, a, b, mm]): DrawnSpec => ({ ...autonomic(label, (s) => ({ chains: [{ path: [s.at(...a), s.at(...b)], nodes: 1, mm, spread: 0, onto: TRUNK }] }), { region: 'Neck' }), kind: 'ganglion' }),
  ),
  autonomic('Right greater splanchnic nerve', (s) => ({
    lines: [
      { path: [beside(s, 'thoracic', 5), s.opening('Seventh thoracic vertebra', [4, 0, 22]), s.opening('Ninth thoracic vertebra', [1, 0, 34]), s.opening('Eleventh thoracic vertebra', [-2, 0, 44]), s.at(15, 1088, 112)], mm: [0.7, 1] },
      { path: [beside(s, 'thoracic', 7), s.opening('Eighth thoracic vertebra', [4, 4, 24]), s.on('Right greater splanchnic nerve', 0.5)], mm: 0.6 },
      { path: [beside(s, 'thoracic', 9), s.opening('Ninth thoracic vertebra', [4, -8, 28]), s.on('Right greater splanchnic nerve', 0.72)], mm: 0.6 },
    ],
  })),
  autonomic('Right lesser splanchnic nerve', (s) => ({ lines: [{ path: [beside(s, 'thoracic', 10), s.opening('Eleventh thoracic vertebra', [8, -2, 38]), s.at(20, 1074, 110)], mm: 0.7 }] })),
  { ...autonomic('Celiac ganglion', (s) => ({ chains: [{ path: [s.at(11, 1088, 114), s.at(10, 1078, 117)], nodes: 3, mm: 2.6, spread: 2 }] }), { region: 'Abdomen', midline: 'both' }), kind: 'ganglion' },
];

/** Every drawn nerve, in the order they are drawn: a nerve after the one it leaves. */
export const NERVES: readonly DrawnSpec[] = [...spinalNerves, tail, ...cranialNerves, ...neckNerves, ...armNerves, ...trunkNerves, ...legNerves, ...autonomicNerves];
export { TOES };
