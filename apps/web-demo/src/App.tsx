import { useCallback, useMemo, useRef, useState } from 'react';
import {
  HumanBody,
  SYSTEM_IDS,
  attribution,
  searchParts,
  type BodyPart,
  type HumanBodyError,
  type HumanBodyHandle,
  type Sex,
  type SystemId,
  type View,
} from '@nirmitee/human-body';

const VIEWS: View[] = ['front', 'back', 'left', 'right', 'top'];
const SYSTEMS: readonly SystemId[] = SYSTEM_IDS;

export function App() {
  const ref = useRef<HumanBodyHandle>(null);
  const [sex, setSex] = useState<Sex>('male');
  const [age, setAge] = useState(30);
  const [systems, setSystems] = useState<SystemId[]>(['skeleton']);
  const [xray, setXray] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [isolated, setIsolated] = useState<string[]>([]);
  const [colors, setColors] = useState<Record<string, string>>({});
  const [lastPress, setLastPress] = useState<unknown>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [query, setQuery] = useState('');

  const results = useMemo(() => (query.trim() ? searchParts(query, 8) : []), [query]);

  const resetReady = () => setReady(false);

  const onReady = useCallback(() => {
    setReady(true);
    const id = new URLSearchParams(window.location.search).get('focus');
    if (id) ref.current?.focus(id);
  }, []);

  const onError = useCallback((e: HumanBodyError) => {
    setErrors((prev) => [...prev, e.code]);
  }, []);

  const onPartPress = useCallback((part: BodyPart) => {
    setLastPress(part);
    setSelected([part.id]);
  }, []);

  const toggleSystem = (s: SystemId) => {
    resetReady();
    setSystems((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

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
                onChange={() => {
                  resetReady();
                  setSex(s);
                }}
              />
              {s === 'male' ? 'Male' : 'Female'}{' '}
            </label>
          ))}
        </fieldset>
        <label>
          Age {age}{' '}
          <input type="range" min={1} max={100} value={age} onChange={(e) => setAge(Number(e.target.value))} />
        </label>
        <fieldset>
          <legend>Systems</legend>
          {SYSTEMS.map((s) => (
            <label key={s}>
              <input type="checkbox" checked={systems.includes(s)} onChange={() => toggleSystem(s)} />
              {s}{' '}
            </label>
          ))}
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
            age={age}
            systems={systems}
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
