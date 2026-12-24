import type { ComponentMap } from './component';
import type { VariableMap } from './variables';
import { createGroup } from '../scene/factory';
import { createId, type NodeId } from '../scene/ids';
import type { NodeMap } from '../scene/scene';
import type { PrototypeFlowMap, PrototypeSettings } from '../prototype/prototype';
import type { EcoFlowGraph, MotionAsset } from '../prototype/ecoflow';

/**
 * v47: one entry of the document-level asset library (the "Assets" panel).
 *
 * The library stores imported files WITHOUT placing them on the canvas — a
 * bulk import of hundreds of images lands here and the user drags/places
 * them deliberately. Entries reference AssetStore bytes by their
 * content address (the same `sha256:` id image nodes use), so an entry and
 * a placed image of the same file share one byte source. `name` is the
 * display/file name without guarantee of uniqueness.
 */
export interface LibraryEntry {
  readonly assetId: string;
  readonly name: string;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
  readonly byteLength: number;
}

/** The full authored state of a design file. */
export interface DesignDocument {
  readonly id: string;
  readonly name: string;
  /** Id of the single root container every top-level node hangs off. */
  readonly rootId: NodeId;
  /** Flat, normalised node storage. */
  readonly nodes: NodeMap;
  /** Reusable component definitions, keyed by stable component id. */
  readonly components: ComponentMap;
  /** Persistent design variables/tokens, keyed by stable variable id. */
  readonly variables: VariableMap;
  /**
   * v47: imported-but-unplaced assets, shown in the Assets panel. Not part
   * of undo history — adding/removing library entries is bookkeeping, not
   * an edit gesture — but saved and loaded with the document.
   */
  readonly library: readonly LibraryEntry[];
  /** v55: Prototype flow starting points, keyed by stable flow id. */
  readonly flows?: PrototypeFlowMap | undefined;
  /** v66.0-P2: Persisted Prototype Player device, scale mode, and stage background settings. */
  readonly prototypeSettings?: PrototypeSettings | undefined;
  /** v69.0: Reusable EcoMotion animation assets saved via right-click in EcoMotion and consumed by EcoFlow. */
  readonly motionAssets?: readonly MotionAsset[] | undefined;
  /** v69.0: Node-based EcoFlow interactive logic & EcoMotion orchestration graph. */
  readonly ecoFlow?: EcoFlowGraph | undefined;
}

export function createDocument(name = 'Untitled'): DesignDocument {
  const root = createGroup({ id: createId('root'), name: 'Root' });
  return {
    id: createId('doc'),
    name,
    rootId: root.id,
    nodes: { [root.id]: root },
    components: {},
    variables: {},
    library: [],
    flows: {},
  };
}

export function withNodes(doc: DesignDocument, nodes: NodeMap): DesignDocument {
  return { ...doc, nodes };
}
