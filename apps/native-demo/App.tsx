// THROWAWAY SPIKE (Task 7) — replaced by the real native demo in Task 12.
// Proves on a real phone that R3F native (expo-gl) loads the skeleton GLB,
// three's OrbitControls work through R3F's pseudo-DOM canvas, and a tap
// reports the tapped bone.
import { Canvas, useFrame, useLoader, useThree, type ThreeEvent } from '@react-three/fiber/native';
import { Asset } from 'expo-asset';
import { StatusBar } from 'expo-status-bar';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Alert, PixelRatio, StyleSheet, Text, View } from 'react-native';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MODEL = require('../../packages/human-body/assets/male/skeleton.glb');
const BONE = new THREE.MeshStandardMaterial({ color: '#e8dcc2', roughness: 0.6, metalness: 0 });
const TAP_MAX_DELTA = 6; // px between pointer down and up that still counts as a tap
const FOV = 35;
// Set to false to test R3F native's touch forwarding on its own.
const FAN_OUT_TOUCHES = true;

type Stats = { fps: number; draws: number; triangles: number };
type StatsSink = RefObject<((stats: Stats) => void) | null>;
type RNTouch = { identifier: number; pageX: number; pageY: number; locationX: number; locationY: number };

// R3F native turns each RN touch event into one pointer event built from the
// first changed touch only (RN's Fabric TouchEventEmitter puts just that touch
// on the event). OrbitControls then misses the other finger's moves (pinch and
// pan at about half speed) and a two-finger down/up that arrives as one RN event
// leaves it with the wrong pointer count, which can break rotate after a pinch.
// Re-emit every other changed touch as its own pointer event.
function fanOutTouches(canvas: HTMLCanvasElement): () => void {
  const types = ['pointerdown', 'pointermove', 'pointerup'] as const;
  const removers = types.map((type) => {
    const listener = (event: Event) => {
      const { pointerId, changedTouches } = event as unknown as { pointerId: number; changedTouches?: RNTouch[] };
      if (!Array.isArray(changedTouches)) return; // a re-emitted event: one touch already
      for (const touch of changedTouches) {
        if (touch.identifier === pointerId) continue;
        const single = {
          type,
          pointerId: touch.identifier,
          pointerType: 'touch',
          pageX: touch.pageX,
          pageY: touch.pageY,
          offsetX: touch.locationX,
          offsetY: touch.locationY,
        };
        canvas.dispatchEvent(single as unknown as Event);
      }
    };
    canvas.addEventListener(type, listener);
    return () => canvas.removeEventListener(type, listener);
  });
  return () => removers.forEach((remove) => remove());
}

function Skeleton({ uri, onReady, statsSink }: { uri: string; onReady: (meshes: number) => void; statsSink: StatsSink }) {
  const gltf = useLoader(GLTFLoader, uri);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const gl = useThree((s) => s.gl);
  const controls = useRef<OrbitControls | null>(null);

  const meshCount = useMemo(() => {
    let count = 0;
    gltf.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.material = BONE; // the GLB has no materials
        count++;
      }
    });
    return count;
  }, [gltf]);

  useEffect(() => {
    // gl.domElement is R3F native's pseudo-element: it has addEventListener and
    // receives pointer events from a PanResponder. This is the thing under test.
    const stopFanOut = FAN_OUT_TOUCHES ? fanOutTouches(gl.domElement) : () => {};
    const orbit = new OrbitControls(camera, gl.domElement);
    // The pseudo-element reports clientWidth/Height in device pixels while touch
    // pageX/Y are in points, so rotate and pan would run 1/dpr too slow.
    orbit.rotateSpeed = PixelRatio.get();
    orbit.panSpeed = PixelRatio.get();
    orbit.enableDamping = true;

    // Frame with world-space bounds: node transforms carry the dequantization
    // scale/offset, so local geometry bounds are meaningless.
    const box = new THREE.Box3().setFromObject(gltf.scene);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const fit = Math.max(size.y / 2 / tanHalf, size.x / 2 / tanHalf / camera.aspect);
    const distance = fit * 1.1 + size.z / 2;
    camera.position.set(center.x, center.y, center.z + distance); // body faces +Z
    camera.near = distance / 100;
    camera.far = distance * 10;
    camera.updateProjectionMatrix();
    orbit.target.copy(center);
    orbit.minDistance = 0.1;
    orbit.maxDistance = distance * 3;
    orbit.update();

    controls.current = orbit;
    onReady(meshCount);
    return () => {
      orbit.dispose();
      stopFanOut();
      controls.current = null;
    };
  }, [camera, gl, gltf, meshCount, onReady]);

  const frames = useRef(0);
  const windowStart = useRef(performance.now());
  useFrame(() => {
    controls.current?.update();
    frames.current++;
    const now = performance.now();
    if (now - windowStart.current >= 1000) {
      const { calls, triangles } = gl.info.render; // previous frame
      statsSink.current?.({ fps: (frames.current * 1000) / (now - windowStart.current), draws: calls, triangles });
      frames.current = 0;
      windowStart.current = now;
    }
  });

  const onClick = useCallback((e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation(); // nearest hit only
    if (e.delta > TAP_MAX_DELTA) return;
    Alert.alert(e.object.name || '(unnamed)');
  }, []);

  return <primitive object={gltf.scene} onClick={onClick} />;
}

function StatsLine({ sink }: { sink: StatsSink }) {
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    sink.current = setStats;
    return () => {
      sink.current = null;
    };
  }, [sink]);
  const text = stats
    ? `${stats.fps.toFixed(0)} fps · ${stats.draws} draws · ${Math.round(stats.triangles / 1000)}k tris`
    : '-- fps';
  return <Text style={styles.fps}>{text}</Text>;
}

export default function App() {
  const [uri, setUri] = useState<string | null>(null);
  const [status, setStatus] = useState('Loading model…');
  const statsSink = useRef<((stats: Stats) => void) | null>(null);
  const started = useRef(performance.now());
  const downloaded = useRef(0);

  useEffect(() => {
    let cancelled = false;
    Asset.fromModule(MODEL)
      .downloadAsync()
      .then((asset) => {
        if (cancelled) return;
        if (!asset.localUri) throw new Error('asset has no localUri');
        downloaded.current = performance.now();
        setUri(asset.localUri);
      })
      .catch((error: unknown) => {
        if (!cancelled) setStatus(`Model download failed: ${String(error)}`);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const onReady = useCallback((meshes: number) => {
    // Download is the transfer from the dev server; read+parse is on the phone.
    const download = (downloaded.current - started.current) / 1000;
    const parse = (performance.now() - downloaded.current) / 1000;
    setStatus(`${meshes} parts · download ${download.toFixed(1)} s · read+parse ${parse.toFixed(1)} s · tap a bone`);
  }, []);

  return (
    <View style={styles.root}>
      <Canvas camera={{ fov: FOV, near: 0.01, far: 100 }}>
        <color attach="background" args={['#1d2026']} />
        <hemisphereLight args={['#ffffff', '#3a3530', 1.2]} />
        <directionalLight position={[2, 3, 4]} intensity={1.8} />
        <directionalLight position={[-3, 1, -4]} intensity={0.8} />
        {uri && (
          <Suspense fallback={null}>
            <Skeleton uri={uri} onReady={onReady} statsSink={statsSink} />
          </Suspense>
        )}
      </Canvas>
      <View style={styles.hud} pointerEvents="none">
        <StatsLine sink={statsSink} />
        <Text style={styles.status}>{status}</Text>
      </View>
      <StatusBar style="light" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1d2026' },
  hud: { position: 'absolute', top: 56, left: 16, right: 16 },
  fps: { color: '#7CFC9A', fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] },
  status: { color: '#d0d4dc', fontSize: 13, marginTop: 4 },
});
