import { useCallback, useMemo, useRef, useState } from 'react';
import {
  AGE_GROUPS,
  HumanBody,
  SYSTEM_IDS,
  attribution,
  getAvailableModels,
  layerOpacities,
  partInAgeGroup,
  searchParts,
  type AgeGroup,
  type BodyPart,
  type HumanBodyError,
  type HumanBodyHandle,
  type Sex,
  type SystemId,
  type View,
} from '@nirmitee/human-body';

const VIEWS: View[] = ['front', 'back', 'left', 'right', 'top'];
const SYSTEMS: readonly SystemId[] = SYSTEM_IDS;
/** "Kid (3–12)", "Old (60+)". */
const groupLabel = ({ id, ages: [from, to] }: (typeof AGE_GROUPS)[number]) =>
  `${id[0]!.toUpperCase()}${id.slice(1)} (${Number.isFinite(to) ? `${from}–${to}` : `${from}+`})`;

export function App() {
  const ref = useRef<HumanBodyHandle>(null);
  const [sex, setSex] = useState<Sex>('male');
  const [ageGroup, setAgeGroup] = useState<AgeGroup>('young');
  const [systems, setSystems] = useState<SystemId[]>(['skeleton']);
  const [xray, setXray] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [isolated, setIsolated] = useState<string[]>([]);
  const [colors, setColors] = useState<Record<string, string>>({});
  const [lastPress, setLastPress] = useState<unknown>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const [systemOpacity, setSystemOpacity] = useState<Partial<Record<SystemId, number>>>({});
  const [showGenitals, setShowGenitals] = useState(false);
  const [query, setQuery] = useState('');
  const [groupToHide, setGroupToHide] = useState('');

  // A child's body has no sexual or reproductive parts: nothing to switch on. Searching finds only what this body has.
  const child = ageGroup === 'baby' || ageGroup === 'kid';
  const results = useMemo(() => (query.trim() ? searchParts(query, 40).filter((p) => partInAgeGroup(p, ageGroup)).slice(0, 8) : []), [query, ageGroup]);

  // Layers with geometry for this body; onReady fires once per distinct set of loaded models.
  const available = useMemo(
    () => [...new Set(getAvailableModels().filter((m) => m.sex === sex && m.ageGroup === ageGroup).map((m) => m.system))],
    [sex, ageGroup],
  );
  const shown = useMemo(() => available.filter((s) => systems.includes(s)), [available, systems]);
  const modelSet = useMemo(() => shown.join(',') + `|${sex}|${ageGroup}`, [shown, sex, ageGroup]);
  // Each layer's opacity as the viewer draws it (skin on "auto" beside another layer is 0.3): the controls start here.
  const drawnOpacity = useMemo(() => layerOpacities(shown, systemOpacity).opacity, [shown, systemOpacity]);
  const ready = readyFor === modelSet;
  const allOn = available.length > 0 && available.every((s) => systems.includes(s));

  const onReady = useCallback(() => {
    setReadyFor(modelSet);
    const id = new URLSearchParams(window.location.search).get('focus');
    if (id) ref.current?.focus(id);
  }, [modelSet]);

  const onError = useCallback((e: HumanBodyError) => {
    setErrors((prev) => [...prev, e.code]);
  }, []);

  const onPartPress = useCallback((part: BodyPart) => {
    setLastPress(part);
    setSelected([part.id]);
  }, []);

  const toggleSystem = (s: SystemId) => {
    setSystems((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const toggleAll = (on: boolean) =>
    setSystems((prev) => (on ? [...new Set<SystemId>([...prev, 'skeleton', ...available])] : prev.filter((x) => x === 'skeleton')));

  // Content-stable: setting a value equal to the current one keeps the same object.
  const setOpacity = (s: SystemId, value: number | undefined) =>
    setSystemOpacity((prev) => {
      if (prev[s] === value) return prev;
      const next = { ...prev };
      if (value === undefined) delete next[s];
      else next[s] = value;
      return next;
    });

  const clear = () => {
    setSelected([]);
    setHidden([]);
    setIsolated([]);
    setColors({});
  };

  return (
    <div className="layout">
      <aside className="panel">
        <h3>human-body demo</h3>
        <fieldset>
          <legend>Sex</legend>
          {(['male', 'female'] as Sex[]).map((s) => (
            <label key={s}>
              <input
                type="radio"
                name="sex"
                checked={sex === s}
                onChange={() => setSex(s)}
              />
              {s === 'male' ? 'Male' : 'Female'}{' '}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Age group</legend>
          {AGE_GROUPS.map((g) => {
            const built = getAvailableModels().some((m) => m.sex === sex && m.ageGroup === g.id);
            return (
              <div key={g.id}>
                <label>
                  <input type="radio" name="age-group" checked={ageGroup === g.id} disabled={!built} onChange={() => setAgeGroup(g.id)} />
                  {groupLabel(g)}{' '}
                </label>
                {/* Outside the label, so the radio keeps its plain name. */}
                {!built && <span className="not-built">not built yet</span>}
              </div>
            );
          })}
        </fieldset>
        <fieldset>
          <legend>Systems</legend>
          <label>
            <input type="checkbox" checked={allOn} onChange={(e) => toggleAll(e.target.checked)} />
            All layers
          </label>
          {SYSTEMS.map((s) => (
            <div key={s} className="system-row">
              <label>
                <input type="checkbox" checked={systems.includes(s)} onChange={() => toggleSystem(s)} />
                {s}{' '}
              </label>
              {/* Outside the label, so the checkbox keeps its plain system name. */}
              {!available.includes(s) && <span className="not-built">not built yet</span>}
              {systems.includes(s) && available.includes(s) && (
                <span className="opacity-controls">
                  <input
                    type="range"
                    aria-label={`${s} opacity`}
                    min={0}
                    max={1}
                    step={0.05}
                    value={drawnOpacity[s]}
                    onChange={(e) => setOpacity(s, Number(e.target.value))}
                  />
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`auto ${s} opacity`}
                      checked={systemOpacity[s] === undefined}
                      onChange={(e) => setOpacity(s, e.target.checked ? undefined : drawnOpacity[s])}
                    />
                    auto
                  </label>
                </span>
              )}
            </div>
          ))}
          {!child && (
            <label>
              <input type="checkbox" checked={showGenitals} onChange={(e) => setShowGenitals(e.target.checked)} /> Show genitals
            </label>
          )}
        </fieldset>
        <label>
          <input type="checkbox" checked={xray} onChange={(e) => setXray(e.target.checked)} /> X-ray
        </label>
        <fieldset>
          <legend>View</legend>
          {VIEWS.map((v) => (
            <button key={v} onClick={() => ref.current?.setView(v)}>
              {v}
            </button>
          ))}
          <button onClick={() => ref.current?.resetCamera()}>reset</button>
        </fieldset>
        <fieldset>
          <legend>Search</legend>
          <input aria-label="Search parts" value={query} onChange={(e) => setQuery(e.target.value)} />
          <ul className="results">
            {results.map((p) => (
              <li key={p.id}>
                <button
                  onClick={() => {
                    setSelected([p.id]);
                    ref.current?.focus(p.id);
                  }}
                >
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
        </fieldset>
        <fieldset>
          <legend>Selection</legend>
          <button onClick={() => setHidden((h) => [...h, ...selected])}>Hide selected</button>
          <button onClick={() => setIsolated(selected)}>Isolate selected</button>
          <button onClick={() => setColors((c) => ({ ...c, ...Object.fromEntries(selected.map((id) => [id, '#ff0000'])) }))}>
            Colour selected red
          </button>
          <button onClick={clear}>Clear</button>
        </fieldset>
        <fieldset>
          <legend>Hide a group</legend>
          <input
            aria-label="Group ID to hide"
            placeholder="FMA32558"
            value={groupToHide}
            onChange={(e) => setGroupToHide(e.target.value)}
          />
          <button onClick={() => groupToHide.trim() && setHidden((h) => [...h, groupToHide.trim()])}>Hide group</button>
        </fieldset>
        <h4>Last press</h4>
        <button onClick={() => setLastPress(null)}>Clear last press</button>
        <pre data-testid="last-press">{lastPress ? JSON.stringify(lastPress, null, 2) : ''}</pre>
        <h4>Errors</h4>
        <pre data-testid="errors">{errors.join('\n')}</pre>
      </aside>
      <main className="stage" data-ready={ready ? 'true' : 'false'}>
        <div className="canvas-wrap">
          <HumanBody
            ref={ref}
            sex={sex}
            ageGroup={ageGroup}
            systems={systems}
            systemOpacity={systemOpacity}
            showGenitals={showGenitals}
            xray={xray}
            selectedIds={selected}
            hiddenIds={hidden}
            isolateIds={isolated.length ? isolated : undefined}
            partColors={colors}
            assetBaseUrl="/assets"
            onReady={onReady}
            onError={onError}
            onPartPress={onPartPress}
            style={{ width: '100%', height: '100%' }}
          />
        </div>
        <footer>{attribution}</footer>
      </main>
    </div>
  );
}
