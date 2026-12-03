import { Component, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { Box3, type Mesh, type Object3D } from 'three';
import type { Catalog } from '../core/catalog';
import type { ModelInfo } from '../core/types';
import type { PartVisual } from '../core/visuals';
import { createModelPart, updateVisuals, type ModelPart } from './materials';
import { useModelScene } from './useModelScene';

/** A loaded model as placed in this scene: its own copy of the nodes and one material per part. */
export interface LoadedModel {
  url: string;
  info: ModelInfo;
  root: Object3D;
  /** By mesh name (the part's FMA ID). */
  parts: Map<string, ModelPart>;
  /** World-space bounds: each node's transform carries the mesh dequantisation offset and scale. */
  box: Box3;
}

function buildModel(source: Object3D, info: ModelInfo, url: string, catalog: Catalog): LoadedModel {
  // A copy per mount: the loader caches `source`, and two viewers must not share parents or materials.
  // Geometry stays shared with the cache.
  const root = source.clone(true);
  const parts = new Map<string, ModelPart>();
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    const part = catalog.getPart(mesh.name);
    const known = part !== undefined && 'kind' in part;
    // Only catalogue parts can be picked (onPartPress hands out the BodyPart).
    mesh.userData = known ? { partId: part.id, sex: info.sex, system: info.system } : {};
    parts.set(mesh.name, createModelPart(mesh.name, known ? part.kind : 'bone', mesh));
  });
  root.updateMatrixWorld(true);
  return { url, info, root, parts, box: new Box3().setFromObject(root) };
}

export function BodyModel(props: {
  url: string;
  info: ModelInfo;
  catalog: Catalog;
  visuals: Map<string, PartVisual>;
  /** Called once the model is in the scene; returns the cleanup for when it leaves. */
  onLoaded: (model: LoadedModel) => () => void;
}) {
  const { url, info, catalog, visuals, onLoaded } = props;
  const source = useModelScene(url);
  const model = useMemo(() => buildModel(source, info, url, catalog), [source, info, url, catalog]);
  useLayoutEffect(() => void updateVisuals(model.parts.values(), visuals), [model, visuals]);
  useLayoutEffect(() => onLoaded(model), [model, onLoaded]);
  useEffect(() => () => model.parts.forEach((p) => p.material.dispose()), [model]);
  return <primitive object={model.root} />;
}

/** Catches a failed load so the rest of the scene still renders. */
export class LoadBoundary extends Component<{ onFail: (error: unknown) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onFail(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
