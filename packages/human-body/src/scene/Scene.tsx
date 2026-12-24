// The one React Three Fiber scene shared by the web and React Native <HumanBody>.
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box3, type DirectionalLight, type Intersection, type Object3D, type Vector3 } from 'three';
import { catalog as bundledCatalog, type Catalog } from '../core/catalog';
import type { BodyPart, ModelInfo, Sex, SystemId, View } from '../core/types';
import { validateProps, type HumanBodyError } from '../core/validate';
import { layerOpacities, resolveVisuals } from '../core/visuals';
import type { HumanBodyProps } from '../props';
import { modelUrl } from './assets';
import { VIEW_DIRECTIONS } from './camera-math';
import { CameraRig, type CameraRigHandle } from './CameraRig';
import { devWarn, shownValue } from './dev';
import { useLatest, useStableContent } from './content';
import { freshIssues, loadFailedIssue, unknownIdIssue } from './issues';
import type { LayerHit } from './layer-raycast';
import { LayerModel, type LoadedLayer } from './LayerModel';
import { LoadBoundary } from './LoadBoundary';
import { pickPart, TAP_MOVE_TOLERANCE_PX, toPressInfo } from './picking';
import { releaseModel } from './useModelScene';

export interface SceneProps extends Omit<HumanBodyProps, 'style' | 'className'> {
  /** The bundled catalogue unless given (tests inject one with more models). */
  catalog?: Catalog;
}

type Hit = { partId: string; distance: number; point: Vector3; sex: Sex; system: SystemId };

/**
 * False when the object or any ancestor is hidden: the layers before the body is first framed, or a model an
 * enclosing Suspense boundary hides while it shows its fallback.
 */
function shown(object: Object3D | null): boolean {
  for (let o = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/**
 * Part hits among R3F's intersections, which include hidden objects (three's raycaster ignores `visible`). A layer's
 * raycast names the part on the intersection; the layer mesh carries the model's sex and system.
 */
function hitsOf(intersections: Intersection[]): Hit[] {
  const hits: Hit[] = [];
  for (const i of intersections) {
    if (!shown(i.object)) continue;
    const { partId } = i as Partial<LayerHit>;
    const { sex, system } = i.object.userData as Partial<Pick<Hit, 'sex' | 'system'>>;
    if (typeof partId === 'string' && sex && system) hits.push({ partId, distance: i.distance, point: i.point, sex, system });
  }
  return hits;
}

const isView = (v: unknown): v is View => typeof v === 'string' && Object.hasOwn(VIEW_DIRECTIONS, v);
const unknownView = (where: string, view: unknown) =>
  devWarn(`${where} ${shownValue(view)} is not a view ('front', 'back', 'left', 'right' or 'top'); ignored.`);

/** The <Canvas> camera of both entries: 40° vertical field of view; the scene frames the body from `initialView` once it loads. */
export const CANVAS_CAMERA = { fov: 40, near: 0.01, far: 100, position: [0, 0.85, 4] as [number, number, number] };

/** A directional light that turns with the camera, so the side facing the viewer is always lit. */
function HeadLight() {
  const light = useRef<DirectionalLight>(null);
  useFrame(({ camera }) => void light.current?.position.set(-0.3, 0.6, 1).applyQuaternion(camera.quaternion));
  return <directionalLight ref={light} intensity={1.6} />;
}

/**
 * Sits beside a layer in the layer's own Suspense boundary, so it commits once the layer has loaded or failed (its
 * LoadBoundary then renders nothing). Reports that until it unmounts.
 */
function LayerSettled({ url, onSettled }: { url: string; onSettled: (url: string) => () => void }) {
  useLayoutEffect(() => onSettled(url), [url, onSettled]);
  return null;
}

/**
 * Rendered once every requested layer has settled. A layout effect, so the new bounds reach the camera before
 * the first frame that draws the whole set.
 */
function ReadySignal({ readyKey, onReady }: { readyKey: string; onReady: (key: string) => void }) {
  useLayoutEffect(() => onReady(readyKey), [readyKey, onReady]);
  return null;
}

export function Scene(props: SceneProps) {
  const { ref, catalog = bundledCatalog, sex, ageGroup, xray = false, assetBaseUrl } = props;
  // On only when exactly true: a truthy non-boolean from an untyped host ('false', 1) must not hide the neutral patch
  // while the sensitive parts stay hidden too. One value for both the visuals and the layers.
  const showGenitals = props.showGenitals === true;
  // Unknown views (from untyped code) are ignored, as everywhere a view is taken.
  const initialView = isView(props.initialView) ? props.initialView : 'front';
  useEffect(() => {
    if (props.initialView !== undefined && !isView(props.initialView)) unknownView('initialView', props.initialView);
  }, [props.initialView]);
  // Hosts may pass fresh arrays and objects every render: work is keyed by their contents.
  const systems = useStableContent(props.systems);
  const selectedIds = useStableContent(props.selectedIds);
  const highlightedIds = useStableContent(props.highlightedIds);
  const hiddenIds = useStableContent(props.hiddenIds);
  const isolateIds = useStableContent(props.isolateIds);
  const partColors = useStableContent(props.partColors);
  const systemOpacity = useStableContent(props.systemOpacity);
  const modelUrls = useStableContent(props.modelUrls);
  const latest = useLatest(props);
  const get = useThree((s) => s.get);

  const { issues: propIssues, toLoad } = useMemo(() => validateProps({ sex, ageGroup, systems }, catalog), [catalog, sex, ageGroup, systems]);
  // Content-stable too: validateProps returns a fresh list (e.g. when only a bad `ageGroup` changes).
  const sources = useStableContent(
    useMemo(() => toLoad.map((info) => ({ info, url: modelUrl(info, { assetBaseUrl, modelUrls }) })), [toLoad, assetBaseUrl, modelUrls]),
  );
  const partIds = useMemo(() => catalog.listParts().map((p) => p.id), [catalog]);
  // Skin's default opacity counts the systems that will be drawn: a requested system without a model is not.
  const shownSystems = useMemo(() => sources.map((s) => s.info.system), [sources]);
  const { visuals, unknownIds } = useMemo(
    () =>
      resolveVisuals(catalog, partIds, {
        selectedIds,
        highlightedIds,
        hiddenIds,
        isolateIds,
        partColors,
        xray,
        systems: shownSystems,
        systemOpacity,
        showGenitals,
      }),
    [catalog, partIds, selectedIds, highlightedIds, hiddenIds, isolateIds, partColors, xray, shownSystems, systemOpacity, showGenitals],
  );
  const visualsRef = useLatest(visuals);
  // Dev warnings about systemOpacity: once per distinct content (systemOpacity is content-stable).
  useEffect(() => {
    for (const w of layerOpacities(undefined, systemOpacity).warnings) devWarn(w);
  }, [systemOpacity]);

  // Problems: each is reported once, until it goes away and comes back.
  const [failures, setFailures] = useState<ReadonlyMap<string, HumanBodyError>>(() => new Map());
  const issues = useMemo(
    () => [...propIssues, ...unknownIds.map(unknownIdIssue), ...sources.flatMap((s) => failures.get(s.url) ?? [])],
    [propIssues, unknownIds, sources, failures],
  );
  const reported = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const { fresh, keys } = freshIssues(reported.current, issues);
    reported.current = keys;
    for (const issue of fresh) latest.current.onError?.(issue);
  }, [issues, latest]);
  useEffect(() => {
    // Forget failures of models no longer asked for, so asking again retries.
    setFailures((prev) => {
      const kept = new Map([...prev].filter(([url]) => sources.some((s) => s.url === url)));
      return kept.size === prev.size ? prev : kept;
    });
  }, [sources]);
  const fail = useCallback((info: ModelInfo, url: string, error: unknown) => {
    releaseModel(url);
    setFailures((prev) => new Map(prev).set(url, loadFailedIssue(info, url, error)));
  }, []);

  // Loaded layers, and readiness once per distinct set of them. Each layer has its own Suspense boundary, so a
  // loaded layer stays on screen while another downloads; the set is ready once each layer has loaded or failed.
  const layers = useRef(new Map<string, LoadedLayer>());
  const register = useCallback((layer: LoadedLayer) => {
    layers.current.set(layer.url, layer);
    return () => void (layers.current.get(layer.url) === layer && layers.current.delete(layer.url));
  }, []);
  const [settledUrls, setSettledUrls] = useState<ReadonlySet<string>>(() => new Set());
  const layerSettled = useCallback((url: string) => {
    setSettledUrls((prev) => (prev.has(url) ? prev : new Set(prev).add(url)));
    return () =>
      setSettledUrls((prev) => {
        if (!prev.has(url)) return prev;
        const next = new Set(prev);
        next.delete(url);
        return next;
      });
  }, []);
  const allSettled = sources.every((s) => settledUrls.has(s.url));
  const [ready, setReady] = useState<{ box: Box3 | null } | null>(null);
  const readyFor = useRef<string | null>(null);
  const readyKey = sources.map((s) => s.url).join('\n');
  const settled = useCallback((key: string) => {
    if (readyFor.current === key) return;
    readyFor.current = key;
    const box = new Box3();
    for (const layer of layers.current.values()) box.union(layer.box);
    setReady({ box: box.isEmpty() ? null : box }); // announced below, once the handle is attached
  }, []);

  // Taps and hover.
  const press = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      if (e.delta > TAP_MOVE_TOLERANCE_PX) return; // a drag, not a tap
      const hits = hitsOf(e.intersections);
      const id = pickPart(hits, visualsRef.current);
      if (id === null) return;
      e.stopPropagation();
      const hit = hits.filter((h) => h.partId === id).reduce((a, b) => (b.distance < a.distance ? b : a));
      const info = toPressInfo({ point: hit.point, pointer: e.pointer }, get().size, hit.sex, hit.system);
      latest.current.onPartPress?.(catalog.getPart(id) as BodyPart, info);
    },
    [catalog, get, latest, visualsRef],
  );
  const hovered = useRef<string | null>(null);
  const hoverTo = useCallback(
    (id: string | null) => {
      if (hovered.current === id) return;
      hovered.current = id;
      latest.current.onPartHover?.(id === null ? null : (catalog.getPart(id) as BodyPart));
    },
    [catalog, latest],
  );
  const move = useCallback(
    (e: ThreeEvent<PointerEvent>) => void (e.pointerType === 'mouse' && hoverTo(pickPart(hitsOf(e.intersections), visualsRef.current))),
    [hoverTo, visualsRef],
  );
  // R3F also fires "out" when the pointer crosses onto another face; only a real exit clears the hover.
  const out = useCallback(
    (e: ThreeEvent<PointerEvent>) => void (pickPart(hitsOf(e.intersections), visualsRef.current) === null && hoverTo(null)),
    [hoverTo, visualsRef],
  );
  const hoverable = props.onPartHover !== undefined;

  const rig = useRef<CameraRigHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      focus(id) {
        const { partIds: ids, unknownIds: unknown } = catalog.expandIds([id]);
        if (unknown.length > 0) {
          latest.current.onError?.(unknownIdIssue(String(id)));
          return;
        }
        const box = new Box3(); // the part's or group's boxes in the loaded layers' part tables, hidden or not
        for (const layer of layers.current.values()) {
          for (const pid of ids) {
            const partBox = layer.partBoxes.get(pid);
            if (partBox) box.union(partBox);
          }
        }
        if (!box.isEmpty()) rig.current?.focusBox(box);
      },
      setView(view) {
        if (isView(view)) rig.current?.setView(view);
        else unknownView('setView', view);
      },
      resetCamera: () => rig.current?.reset(),
    }),
    [catalog, latest],
  );
  // After useImperativeHandle, so onReady may call the handle (child effects run before this component's).
  useLayoutEffect(() => void (ready && latest.current.onReady?.()), [ready, latest]);

  return (
    <>
      <ambientLight intensity={0.8} />
      <HeadLight />
      <CameraRig ref={rig} bounds={ready?.box ?? null} initialView={initialView} />
      {/* Hidden until a framed body exists, so the first set appears all at once, framed, and nothing is tapped
          before onReady. Once framed, the box stays until the next set is ready: loaded layers stay on screen while
          another downloads. R3F requests a frame when `visible` changes. */}
      <group
        visible={ready?.box != null}
        onClick={press}
        onPointerMove={hoverable ? move : undefined}
        onPointerOut={hoverable ? out : undefined}
      >
        {sources.map(({ info, url }) => (
          <Suspense key={url} fallback={null}>
            <LoadBoundary onFail={(error) => fail(info, url, error)}>
              <LayerModel url={url} info={info} catalog={catalog} visuals={visuals} showGenitals={showGenitals} onLoaded={register} />
            </LoadBoundary>
            <LayerSettled url={url} onSettled={layerSettled} />
          </Suspense>
        ))}
        {allSettled && <ReadySignal readyKey={readyKey} onReady={settled} />}
      </group>
    </>
  );
}
