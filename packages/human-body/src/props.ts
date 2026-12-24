// Props and handle shared by the web and React Native <HumanBody> (spec §9.5).
import type { CSSProperties, Ref } from 'react';
import type { AgeGroup, BodyPart, Sex, SystemId, View } from './core/types';
import type { HumanBodyError } from './core/validate';
import type { ModelUrls } from './scene/assets';
import type { PartPressInfo } from './scene/picking';

export interface HumanBodyHandle {
  /** Animates the camera to fit a part or group. Unknown IDs call onError; IDs without a mesh do nothing. */
  focus(id: string): void;
  /** Animates the camera to frame the whole body from `view`. Unknown views are ignored (with a warning in development). */
  setView(view: View): void;
  /** Frames the whole body from `initialView`. */
  resetCamera(): void;
}

/** `Style` is the platform's style type (CSS properties on web). */
export interface HumanBodyProps<Style = CSSProperties> {
  sex: Sex;
  /**
   * Which age's body: 'baby' (0–2), 'kid' (3–12), 'young' (13–59) or 'old' (60 and over); `ageGroupOf` gives a person's.
   * Default 'young'. A group without a model yet reports `model-unavailable` and draws nothing.
   */
  ageGroup?: AgeGroup;
  /** Default ['skeleton']. Unknown or unavailable systems are reported, not rendered. */
  systems?: SystemId[];
  /** Controlled selection (parts or groups). */
  selectedIds?: string[];
  /** Softer emphasis than selection. */
  highlightedIds?: string[];
  /** Per-part or per-group colour; a part's own colour beats its group's. */
  partColors?: Record<string, string>;
  hiddenIds?: string[];
  /** Show only these (and their children). */
  isolateIds?: string[];
  /** Everything not selected or highlighted becomes translucent. */
  xray?: boolean;
  /**
   * Opacity per layer, 0–1 (clamped, with a warning in development). Default 1, except skin is 0.3 when shown with
   * another system. Selected and highlighted parts stay at 1; `xray` caps the rest at 0.15. Taps pass through
   * see-through (below 0.5) parts to solid ones behind. At 0 a layer's parts are neither drawn nor tappable, except
   * its selected and highlighted parts.
   */
  systemOpacity?: Partial<Record<SystemId, number>>;
  /** Show parts marked sensitive (the genitals); otherwise they are neither drawn nor tappable. Default false. */
  showGenitals?: boolean;
  /** Default 'front'. An unknown view falls back to 'front' (with a warning in development). */
  initialView?: View;
  /** Where `male/young/skeleton.glb` etc. live. Default: this version's files on jsDelivr. */
  assetBaseUrl?: string;
  /** Exact URL per model, e.g. a bundled local file; beats assetBaseUrl. */
  modelUrls?: ModelUrls;
  onPartPress?: (part: BodyPart, info: PartPressInfo) => void;
  /** Web (mouse) only. */
  onPartHover?: (part: BodyPart | null) => void;
  /**
   * Once per distinct set of requested models, when loading is over: they loaded, one failed to load, or there
   * was nothing to load (e.g. a model that is not available yet). Failures also call onError.
   */
  onReady?: () => void;
  /** Each problem once, until it goes away and comes back. */
  onError?: (error: HumanBodyError) => void;
  style?: Style;
  className?: string;
  ref?: Ref<HumanBodyHandle>;
}
