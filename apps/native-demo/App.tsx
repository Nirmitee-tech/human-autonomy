// Native demo of @nirmitee/human-body: the web demo's controls (apps/web-demo) with React Native components,
// the layer GLBs (skeleton, skin, muscles, organs, arteries and veins) bundled as app assets and mounted one by one as each is ready, and a readout of drawn frames' times for device checks.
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
  type ModelUrls,
  type PartPressInfo,
  type Sex,
  type SystemId,
  type View as BodyView,
} from '@nirmitee/human-body';
import { Asset } from 'expo-asset';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Scene } from 'three';
import { loadLayerModels, readySystems, type LayerModels } from './layer-models';

/** Every layer model this package version has, bundled with the app, by `modelUrls` key. */
const BUNDLED_MODELS = {
  'male/young/skeleton': require('@nirmitee/human-body/assets/male/young/skeleton.glb'),
  'male/young/skin': require('@nirmitee/human-body/assets/male/young/skin.glb'),
  'male/young/muscles': require('@nirmitee/human-body/assets/male/young/muscles.glb'),
  'male/young/organs': require('@nirmitee/human-body/assets/male/young/organs.glb'),
  'male/young/arteries': require('@nirmitee/human-body/assets/male/young/arteries.glb'),
  'male/young/veins': require('@nirmitee/human-body/assets/male/young/veins.glb'),
  'male/young/nervous': require('@nirmitee/human-body/assets/male/young/nervous.glb'),
  'male/young/lymphatic': require('@nirmitee/human-body/assets/male/young/lymphatic.glb'),
  'female/young/skeleton': require('@nirmitee/human-body/assets/female/young/skeleton.glb'),
  'female/young/skin': require('@nirmitee/human-body/assets/female/young/skin.glb'),
  'female/young/muscles': require('@nirmitee/human-body/assets/female/young/muscles.glb'),
  'female/young/organs': require('@nirmitee/human-body/assets/female/young/organs.glb'),
  'female/young/arteries': require('@nirmitee/human-body/assets/female/young/arteries.glb'),
  'female/young/veins': require('@nirmitee/human-body/assets/female/young/veins.glb'),
  'female/young/nervous': require('@nirmitee/human-body/assets/female/young/nervous.glb'),
  'female/young/lymphatic': require('@nirmitee/human-body/assets/female/young/lymphatic.glb'),
  'male/baby/skeleton': require('@nirmitee/human-body/assets/male/baby/skeleton.glb'),
  'male/baby/skin': require('@nirmitee/human-body/assets/male/baby/skin.glb'),
  'male/baby/muscles': require('@nirmitee/human-body/assets/male/baby/muscles.glb'),
  'male/baby/organs': require('@nirmitee/human-body/assets/male/baby/organs.glb'),
  'male/baby/arteries': require('@nirmitee/human-body/assets/male/baby/arteries.glb'),
  'male/baby/veins': require('@nirmitee/human-body/assets/male/baby/veins.glb'),
  'male/baby/nervous': require('@nirmitee/human-body/assets/male/baby/nervous.glb'),
  'male/baby/lymphatic': require('@nirmitee/human-body/assets/male/baby/lymphatic.glb'),
  'female/baby/skeleton': require('@nirmitee/human-body/assets/female/baby/skeleton.glb'),
  'female/baby/skin': require('@nirmitee/human-body/assets/female/baby/skin.glb'),
  'female/baby/muscles': require('@nirmitee/human-body/assets/female/baby/muscles.glb'),
  'female/baby/organs': require('@nirmitee/human-body/assets/female/baby/organs.glb'),
  'female/baby/arteries': require('@nirmitee/human-body/assets/female/baby/arteries.glb'),
  'female/baby/veins': require('@nirmitee/human-body/assets/female/baby/veins.glb'),
  'female/baby/nervous': require('@nirmitee/human-body/assets/female/baby/nervous.glb'),
  'female/baby/lymphatic': require('@nirmitee/human-body/assets/female/baby/lymphatic.glb'),
  'male/kid/skeleton': require('@nirmitee/human-body/assets/male/kid/skeleton.glb'),
  'male/kid/skin': require('@nirmitee/human-body/assets/male/kid/skin.glb'),
  'male/kid/muscles': require('@nirmitee/human-body/assets/male/kid/muscles.glb'),
  'male/kid/organs': require('@nirmitee/human-body/assets/male/kid/organs.glb'),
  'male/kid/arteries': require('@nirmitee/human-body/assets/male/kid/arteries.glb'),
  'male/kid/veins': require('@nirmitee/human-body/assets/male/kid/veins.glb'),
  'male/kid/nervous': require('@nirmitee/human-body/assets/male/kid/nervous.glb'),
  'male/kid/lymphatic': require('@nirmitee/human-body/assets/male/kid/lymphatic.glb'),
  'female/kid/skeleton': require('@nirmitee/human-body/assets/female/kid/skeleton.glb'),
  'female/kid/skin': require('@nirmitee/human-body/assets/female/kid/skin.glb'),
  'female/kid/muscles': require('@nirmitee/human-body/assets/female/kid/muscles.glb'),
  'female/kid/organs': require('@nirmitee/human-body/assets/female/kid/organs.glb'),
  'female/kid/arteries': require('@nirmitee/human-body/assets/female/kid/arteries.glb'),
  'female/kid/veins': require('@nirmitee/human-body/assets/female/kid/veins.glb'),
  'female/kid/nervous': require('@nirmitee/human-body/assets/female/kid/nervous.glb'),
  'female/kid/lymphatic': require('@nirmitee/human-body/assets/female/kid/lymphatic.glb'),
  'male/old/skeleton': require('@nirmitee/human-body/assets/male/old/skeleton.glb'),
  'male/old/skin': require('@nirmitee/human-body/assets/male/old/skin.glb'),
  'male/old/muscles': require('@nirmitee/human-body/assets/male/old/muscles.glb'),
  'male/old/organs': require('@nirmitee/human-body/assets/male/old/organs.glb'),
  'male/old/arteries': require('@nirmitee/human-body/assets/male/old/arteries.glb'),
  'male/old/veins': require('@nirmitee/human-body/assets/male/old/veins.glb'),
  'male/old/nervous': require('@nirmitee/human-body/assets/male/old/nervous.glb'),
  'male/old/lymphatic': require('@nirmitee/human-body/assets/male/old/lymphatic.glb'),
  'female/old/skeleton': require('@nirmitee/human-body/assets/female/old/skeleton.glb'),
  'female/old/skin': require('@nirmitee/human-body/assets/female/old/skin.glb'),
  'female/old/muscles': require('@nirmitee/human-body/assets/female/old/muscles.glb'),
  'female/old/organs': require('@nirmitee/human-body/assets/female/old/organs.glb'),
  'female/old/arteries': require('@nirmitee/human-body/assets/female/old/arteries.glb'),
  'female/old/veins': require('@nirmitee/human-body/assets/female/old/veins.glb'),
  'female/old/nervous': require('@nirmitee/human-body/assets/female/old/nervous.glb'),
  'female/old/lymphatic': require('@nirmitee/human-body/assets/female/old/lymphatic.glb'),
} satisfies Partial<Record<keyof ModelUrls, number>>;
const VIEWS: BodyView[] = ['front', 'back', 'left', 'right', 'top'];
const SYSTEMS: readonly SystemId[] = SYSTEM_IDS;
const TOP_INSET = Platform.OS === 'android' ? (RNStatusBar.currentHeight ?? 24) : 54;
const SLOW_FRAME_MS = 33.3; // slower than 30 fps

/**
 * The bundled GLBs of the body shown, and of those shown before, as local file URIs (Expo Go downloads them from the dev
 * server first). Each layer is ready on its own: one failed download leaves the others mounted and shows an error for that
 * layer only; coming back to its body tries it again.
 */
function useBundledModels(sex: Sex, ageGroup: AgeGroup): LayerModels {
  const [state, setState] = useState<LayerModels>({ urls: {}, errors: {} });
  const ready = useRef(state.urls);
  ready.current = state.urls;
  useEffect(() => {
    let cancelled = false;
    setState((prev) => ({ urls: prev.urls, errors: {} }));
    void loadLayerModels(
      Object.keys(BUNDLED_MODELS).filter((k) => k.startsWith(`${sex}/${ageGroup}/`) && !(k in ready.current)),
      async (key) => {
        const asset = await Asset.fromModule(BUNDLED_MODELS[key as keyof typeof BUNDLED_MODELS]).downloadAsync();
        if (!asset.localUri) throw new Error(`${key}: asset has no localUri`);
        return asset.localUri;
      },
      (models) => {
        if (!cancelled) setState((prev) => ({ urls: { ...prev.urls, ...models.urls }, errors: models.errors }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sex, ageGroup]);
  return state;
}

// Frames actually drawn. The canvas renders on demand, so it draws only while something changes (an orbit,
// a pinch, a camera move, a prop); timing every requestAnimationFrame tick would mostly time idle ticks.
// three calls a scene's onBeforeRender once per render; Scene inherits Object3D's empty one, and this demo
// has one canvas (Metro pins a single copy of three, see metro.config.js).
let drawnFrames = 0;
Scene.prototype.onBeforeRender = () => void drawnFrames++;

/**
 * Once a second: frames drawn per second of drawing, the worst frame time and the frames over 33 ms. A frame's
 * time is the gap between this loop's requestAnimationFrame ticks around it (R3F renders in requestAnimationFrame
 * on the same JS thread); ticks with no frame drawn are left out. Idle seconds keep the last numbers on screen.
 */
function FrameStats() {
  const [line, setLine] = useState('idle · orbit or pinch to measure');
  useEffect(() => {
    let frame = 0;
    const w = { start: performance.now(), last: performance.now(), seen: drawnFrames, frames: 0, busy: 0, worst: 0, slow: 0 };
    let shown = '';
    const tick = () => {
      const now = performance.now();
      const gap = now - w.last;
      w.last = now;
      if (drawnFrames !== w.seen) {
        w.frames += drawnFrames - w.seen;
        w.seen = drawnFrames;
        w.busy += gap;
        w.worst = Math.max(w.worst, gap);
        if (gap > SLOW_FRAME_MS) w.slow++;
      }
      if (now - w.start >= 1000) {
        if (w.frames) {
          shown = `${((w.frames * 1000) / w.busy).toFixed(0)} fps · worst ${w.worst.toFixed(0)} ms · ${w.slow} >33ms`;
          setLine(shown);
        } else {
          setLine(shown ? `idle (last: ${shown})` : 'idle · orbit or pinch to measure');
        }
        Object.assign(w, { start: now, frames: 0, busy: 0, worst: 0, slow: 0 });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <Text style={styles.fps}>{line}</Text>;
}

function Button({ label, onPress, active = false, disabled = false }: { label: string; onPress: () => void; active?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, active && styles.buttonActive, (pressed || disabled) && styles.buttonPressed]}
    >
      <Text style={[styles.buttonText, active && styles.buttonTextActive]}>{label}</Text>
    </Pressable>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {children}
    </View>
  );
}

const Row = ({ children }: { children: ReactNode }) => <View style={styles.row}>{children}</View>;

export default function App() {
  const ref = useRef<HumanBodyHandle>(null);
  const [sex, setSex] = useState<Sex>('male');
  const [ageGroup, setAgeGroup] = useState<AgeGroup>('young');
  const model = useBundledModels(sex, ageGroup);
  const [systems, setSystems] = useState<SystemId[]>(['skeleton']);
  const [xray, setXray] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [isolated, setIsolated] = useState<string[]>([]);
  const [colors, setColors] = useState<Record<string, string>>({});
  const [lastPress, setLastPress] = useState<{ part: BodyPart; info: PartPressInfo } | null>(null);
  const [errors, setErrors] = useState<{ code: string; message: string }[]>([]);
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [systemOpacity, setSystemOpacity] = useState<Partial<Record<SystemId, number>>>({});
  const [showGenitals, setShowGenitals] = useState(false);

  // A child's body has no sexual or reproductive parts: nothing to switch on. Searching finds only what this body has.
  const child = ageGroup === 'baby' || ageGroup === 'kid';
  const results = useMemo(() => (query.trim() ? searchParts(query, 40).filter((p) => partInAgeGroup(p, ageGroup)).slice(0, 8) : []), [query, ageGroup]);
  const modelUrls = model.urls; // a new object only when a layer becomes ready (the viewer compares its content)
  const loading = Object.keys(BUNDLED_MODELS).filter((k) => k.startsWith(`${sex}/${ageGroup}/`) && !(k in model.urls) && !(k in model.errors));
  const failed = Object.entries(model.errors);
  // A bundled layer still downloading or failed is held back (it would load from the CDN); a layer the demo does not
  // bundle (none now) would go to the viewer.
  const viewerSystems = useMemo(() => readySystems(systems, sex, ageGroup, model.urls, Object.keys(BUNDLED_MODELS)), [systems, sex, ageGroup, model.urls]);
  const waiting = systems.filter((s) => !viewerSystems.includes(s)).map((s) => `${sex}/${ageGroup}/${s}`);

  // onReady fires once per distinct set of loaded models, so "ready" belongs to the set it was for.
  const modelSet = useMemo(
    () =>
      getAvailableModels()
        .filter((m) => m.sex === sex && m.ageGroup === ageGroup && viewerSystems.includes(m.system))
        .map((m) => `${m.sex}/${m.ageGroup}/${m.system}`)
        .join(','),
    [sex, ageGroup, viewerSystems],
  );
  const ready = readyFor === modelSet;
  const onReady = useCallback(() => setReadyFor(modelSet), [modelSet]);
  const onError = useCallback((e: HumanBodyError) => setErrors((prev) => [...prev, { code: e.code, message: e.message }]), []);
  const onPartPress = useCallback((part: BodyPart, info: PartPressInfo) => {
    setLastPress({ part, info });
    setSelected([part.id]);
  }, []);

  const available = useMemo(
    () => [...new Set(getAvailableModels().filter((m) => m.sex === sex && m.ageGroup === ageGroup).map((m) => m.system))],
    [sex, ageGroup],
  );
  const allOn = available.length > 0 && available.every((s) => systems.includes(s));
  // Each layer's opacity as the viewer draws it (skin on "auto" beside another layer is 0.3): the controls start here.
  const shown = useMemo(() => available.filter((s) => systems.includes(s)), [available, systems]);
  const drawnOpacity = useMemo(() => layerOpacities(shown, systemOpacity).opacity, [shown, systemOpacity]);
  const toggleAll = () =>
    setSystems((prev) => (allOn ? prev.filter((x) => x === 'skeleton') : [...new Set<SystemId>([...prev, 'skeleton', ...available])]));
  // Content-stable: an unchanged value keeps the same object.
  const setOpacity = (s: SystemId, value: number | undefined) =>
    setSystemOpacity((prev) => {
      if (prev[s] === value) return prev;
      const next = { ...prev };
      if (value === undefined) delete next[s];
      else next[s] = value;
      return next;
    });
  const stepOpacity = (s: SystemId, by: number) => setOpacity(s, Math.round(Math.min(1, Math.max(0, drawnOpacity[s] + by)) * 20) / 20);

  const toggleSystem = (s: SystemId) => setSystems((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  const clear = () => {
    setSelected([]);
    setHidden([]);
    setIsolated([]);
    setColors({});
  };

  return (
    <View style={styles.root}>
      <View style={styles.stage}>
        {Object.keys(modelUrls).length > 0 ? (
          <HumanBody
            ref={ref}
            sex={sex}
            ageGroup={ageGroup}
            systems={viewerSystems}
            systemOpacity={systemOpacity}
            showGenitals={showGenitals}
            xray={xray}
            selectedIds={selected}
            hiddenIds={hidden}
            isolateIds={isolated.length ? isolated : undefined}
            partColors={colors}
            modelUrls={modelUrls}
            onReady={onReady}
            onError={onError}
            onPartPress={onPartPress}
            style={styles.body}
          />
        ) : (
          <Text style={styles.status}>{failed.length ? `Model download failed: ${failed.map(([k, e]) => `${k}: ${e}`).join('; ')}` : 'Loading models…'}</Text>
        )}
        <View style={styles.hud} pointerEvents="none">
          <FrameStats />
          <Text style={styles.hudText}>{ready ? 'ready' : 'loading'}</Text>
          {loading.length > 0 && <Text style={styles.hudText}>{`downloading ${loading.length} layer${loading.length === 1 ? '' : 's'}`}</Text>}
          {waiting.filter((k) => k in model.errors || loading.includes(k)).map((k) => (
            <Text key={k} style={styles.hudText}>{`${k}: ${k in model.errors ? 'not shown, failed' : 'not shown yet, loading'}`}</Text>
          ))}
          {failed.map(([k]) => (
            <Text key={k} style={styles.errorCode}>{`${k} failed`}</Text>
          ))}
        </View>
      </View>

      <ScrollView style={styles.panel} contentContainerStyle={styles.panelContent} keyboardShouldPersistTaps="handled">
        <Section title="Sex">
          <Row>
            <Button label="Male" active={sex === 'male'} onPress={() => setSex('male')} />
            <Button label="Female" active={sex === 'female'} onPress={() => setSex('female')} />
          </Row>
        </Section>
        <Section title="Age group">
          <Row>
            {AGE_GROUPS.map(({ id }) => {
              const built = getAvailableModels().some((m) => m.sex === sex && m.ageGroup === id);
              return <Button key={id} label={built ? id : `${id}: not built yet`} active={ageGroup === id} disabled={!built} onPress={() => setAgeGroup(id)} />;
            })}
          </Row>
        </Section>
        <Section title="Systems">
          <Row>
            {SYSTEMS.map((s) => (
              <Button key={s} label={s} active={systems.includes(s)} onPress={() => toggleSystem(s)} />
            ))}
          </Row>
          <Row>
            <Button label="All layers" active={allOn} onPress={toggleAll} />
          </Row>
          {SYSTEMS.filter((s) => systems.includes(s)).map((s) => (
            <View key={s} style={styles.opacityRow}>
              <Text style={styles.small}>{`${s} opacity ${drawnOpacity[s].toFixed(2)}${systemOpacity[s] === undefined ? ' (auto)' : ''}`}</Text>
              <Row>
                <Button label="−" onPress={() => stepOpacity(s, -0.05)} />
                <Button label="+" onPress={() => stepOpacity(s, 0.05)} />
                <Button
                  label="auto"
                  active={systemOpacity[s] === undefined}
                  onPress={() => setOpacity(s, systemOpacity[s] === undefined ? drawnOpacity[s] : undefined)}
                />
              </Row>
            </View>
          ))}
        </Section>
        {!child && (
          <View style={[styles.section, styles.switchRow]}>
            <Text style={styles.sectionTitle}>Show genitals</Text>
            <Switch value={showGenitals} onValueChange={setShowGenitals} />
          </View>
        )}
        <View style={[styles.section, styles.switchRow]}>
          <Text style={styles.sectionTitle}>X-ray</Text>
          <Switch value={xray} onValueChange={setXray} />
        </View>
        <Section title="View">
          <Row>
            {VIEWS.map((v) => (
              <Button key={v} label={v} onPress={() => ref.current?.setView(v)} />
            ))}
            <Button label="reset" onPress={() => ref.current?.resetCamera()} />
          </Row>
        </Section>
        <Section title="Search">
          <TextInput
            style={styles.input}
            value={query}
            onChangeText={setQuery}
            placeholder="e.g. femur, rib, skull"
            placeholderTextColor="#7d8594"
            autoCorrect={false}
            autoCapitalize="none"
            clearButtonMode="while-editing"
          />
          {results.map((p) => (
            <Pressable
              key={p.id}
              style={({ pressed }) => [styles.result, pressed && styles.buttonPressed]}
              onPress={() => {
                Keyboard.dismiss();
                setSelected([p.id]);
                ref.current?.focus(p.id);
              }}
            >
              <Text style={styles.resultText}>{p.name}</Text>
              <Text style={styles.small}>{p.id}</Text>
            </Pressable>
          ))}
        </Section>
        <Section title={`Selection${selected.length ? ` (${selected.join(', ')})` : ''}`}>
          <Row>
            <Button label="Hide" onPress={() => setHidden((h) => [...new Set([...h, ...selected])])} />
            <Button label="Isolate" onPress={() => setIsolated(selected)} />
            <Button
              label="Colour red"
              onPress={() => setColors((c) => ({ ...c, ...Object.fromEntries(selected.map((id) => [id, '#ff0000'])) }))}
            />
            <Button label="Clear" onPress={clear} />
          </Row>
        </Section>
        <Section title="Last press">
          {lastPress ? (
            <>
              <Text style={styles.pressName}>{`${lastPress.part.name} · ${lastPress.part.id}`}</Text>
              <Text style={styles.mono}>{JSON.stringify(lastPress, null, 2)}</Text>
              <Button label="Clear last press" onPress={() => setLastPress(null)} />
            </>
          ) : (
            <Text style={styles.small}>Tap a bone.</Text>
          )}
        </Section>
        <Section title="Errors">
          {errors.length ? (
            errors.map((e, i) => (
              <Text key={i} style={styles.small}>
                <Text style={styles.errorCode}>{e.code}</Text>
                {` ${e.message}`}
              </Text>
            ))
          ) : (
            <Text style={styles.small}>None.</Text>
          )}
        </Section>
        <Text style={styles.footer}>{attribution}</Text>
      </ScrollView>
      <StatusBar style="light" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1d2026' },
  stage: { flex: 11, backgroundColor: '#1d2026', justifyContent: 'center' },
  body: { flex: 1 },
  status: { color: '#d0d4dc', fontSize: 14, textAlign: 'center' },
  hud: { position: 'absolute', top: TOP_INSET, right: 10, alignItems: 'flex-end' },
  fps: { color: '#7CFC9A', fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  hudText: { color: '#d0d4dc', fontSize: 11 },
  panel: { flex: 9, backgroundColor: '#f4f5f7' },
  panelContent: { padding: 12, paddingBottom: 40 },
  section: { marginBottom: 12 },
  sectionTitle: { fontSize: 13, fontWeight: '700', color: '#2a2f3a', marginBottom: 6 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  opacityRow: { marginTop: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  button: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8, backgroundColor: '#dde1e8' },
  buttonActive: { backgroundColor: '#3a4150' },
  buttonPressed: { opacity: 0.6 },
  buttonText: { color: '#2a2f3a', fontSize: 14, fontWeight: '600' },
  buttonTextActive: { color: '#ffffff' },
  input: { borderWidth: 1, borderColor: '#c4c9d2', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15, color: '#1d2026', backgroundColor: '#ffffff' },
  result: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#c4c9d2' },
  resultText: { fontSize: 15, color: '#1d2026' },
  small: { fontSize: 12, color: '#4a5160' },
  pressName: { fontSize: 15, fontWeight: '700', color: '#1d2026', marginBottom: 4 },
  mono: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 11, color: '#2a2f3a', marginBottom: 6 },
  errorCode: { fontWeight: '700', color: '#b3261e' },
  footer: { fontSize: 11, color: '#6b7280', marginTop: 8 },
});
