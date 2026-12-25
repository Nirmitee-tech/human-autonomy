// What the baby and kid bodies leave out.

/**
 * The parts only the adult bodies have: a child's body here has no sexual or reproductive anatomy at all, whatever
 * `showGenitals` says. All the `sensitive` parts are here (a test holds the list to it), and the organs and vessels of
 * reproduction that are not. The organs' shapes would be wrong for a child as well: they grow at puberty, not with height.
 */
const ADULT_ONLY: ReadonlySet<string> = new Set([
  // Skin: pubic hair, and the skin of the genitals
  'FMA54319', 'FMA322796', 'FMA322817',
  // Organs: testes, epididymides, deferent ducts, seminal vesicles, prostate, the penis's bodies and glans, his urethra
  'FMA7211', 'FMA7212', 'FMA18256', 'FMA18257', 'FMA19235', 'FMA19236', 'FMA19387', 'FMA19388', 'FMA9600', 'FMA18247', 'FMA19617', 'FMA19618', 'FMA19667',
  // ovaries, uterine tubes, uterus and its cervix, vagina, mammary glands
  'FMA7213', 'FMA7214', 'FMA18483', 'FMA18484', 'FMA17558', 'FMA17740', 'FMA19949', 'FMA286454', 'FMA286456',
  // Arteries: testicular, uterine, dorsal of the penis
  'FMA14759', 'FMA14760', 'FMA18830', 'FMA18831', 'FMA20818', 'FMA20819',
  // Veins: testicular, uterine, dorsal of the penis
  'FMA14341', 'FMA14345', 'FMA18897', 'FMA18898', 'FMA21354', 'FMA21384', 'FMA21385', 'FMA21386',
]);

export const isAdultOnly = (id: string): boolean => ADULT_ONLY.has(id);
export const adultOnlyIds = (): string[] => [...ADULT_ONLY];
