import type { GitLogCommit } from './protocol';

export interface GraphEdge {
  fromLane: number;
  toLane: number;
  colorIndex: number;
}

export interface GraphRowLayout {
  hash: string;
  lane: number;
  colorIndex: number;
  /** Edges entering from the top of this row into the commit node */
  topEdges: GraphEdge[];
  /** Edges leaving from this row (both pass-through lanes and parent links) going down */
  bottomEdges: GraphEdge[];
  /** Pass-through vertical lines running from top to bottom without touching this node */
  passThrough: GraphEdge[];
  laneCount: number;
}

interface LaneSlot {
  expectedHash: string;
  colorIndex: number;
}

export const GRAPH_LANE_COLORS = [
  '#56A8F5', // JetBrains Blue
  '#6EC278', // JetBrains Green
  '#C77DBB', // JetBrains Purple
  '#D5B778', // JetBrains Amber
  '#2AACB8', // JetBrains Teal
  '#CF8E6D', // JetBrains Peach
  '#E06C75', // JetBrains Coral
  '#8EA8FF', // JetBrains Periwinkle
] as const;

/**
 * Computes deterministic swim-lane SVG layout for topologically ordered commits.
 * Each commit is placed on the leftmost lane waiting for its hash (or a new lane if it is a branch tip),
 * secondary waiting lanes merge into the node from above, and parents are routed downward cleanly.
 */
export function computeCommitGraphLayout(commits: GitLogCommit[]): GraphRowLayout[] {
  const rows: GraphRowLayout[] = [];
  let activeLanes: Array<LaneSlot | null> = [];
  let nextColor = 0;

  const allocColor = (): number => {
    const c = nextColor % GRAPH_LANE_COLORS.length;
    nextColor += 1;
    return c;
  };

  const findEmptyLane = (lanes: Array<LaneSlot | null>): number => {
    const emptyIdx = lanes.findIndex((s) => s === null);
    if (emptyIdx !== -1) {
      return emptyIdx;
    }
    lanes.push(null);
    return lanes.length - 1;
  };

  const trimTrailingNulls = (lanes: Array<LaneSlot | null>): void => {
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
    }
  };

  for (const commit of commits) {
    // 1. Find all lanes currently expecting this commit hash
    const matchingIndices: number[] = [];
    for (let i = 0; i < activeLanes.length; i++) {
      if (activeLanes[i]?.expectedHash === commit.hash) {
        matchingIndices.push(i);
      }
    }

    let nodeLane: number;
    let nodeColor: number;
    const topEdges: GraphEdge[] = [];

    if (matchingIndices.length > 0) {
      nodeLane = matchingIndices[0];
      nodeColor = activeLanes[nodeLane]!.colorIndex;
      for (const idx of matchingIndices) {
        const slot = activeLanes[idx]!;
        topEdges.push({ fromLane: idx, toLane: nodeLane, colorIndex: slot.colorIndex });
        activeLanes[idx] = null;
      }
    } else {
      nodeLane = findEmptyLane(activeLanes);
      nodeColor = allocColor();
    }

    // Snapshot of remaining active lanes before placing parents
    const beforePassSlots: Array<{ lane: number; slot: LaneSlot }> = [];
    for (let i = 0; i < activeLanes.length; i++) {
      const slot = activeLanes[i];
      if (slot) {
        beforePassSlots.push({ lane: i, slot });
      }
    }

    // 2. Route parents into next-row active lanes
    const nextLanes: Array<LaneSlot | null> = [...activeLanes];
    const bottomEdges: GraphEdge[] = [];

    if (commit.parents.length > 0) {
      // First parent tries to stay on nodeLane unless another lane is already waiting for it
      const firstParent = commit.parents[0];
      const existingFirstIdx = nextLanes.findIndex((s) => s?.expectedHash === firstParent);
      if (existingFirstIdx !== -1) {
        bottomEdges.push({
          fromLane: nodeLane,
          toLane: existingFirstIdx,
          colorIndex: nodeColor,
        });
      } else {
        nextLanes[nodeLane] = { expectedHash: firstParent, colorIndex: nodeColor };
        bottomEdges.push({
          fromLane: nodeLane,
          toLane: nodeLane,
          colorIndex: nodeColor,
        });
      }

      // Additional merge parents
      for (let p = 1; p < commit.parents.length; p++) {
        const parentHash = commit.parents[p];
        const existingIdx = nextLanes.findIndex((s) => s?.expectedHash === parentHash);
        if (existingIdx !== -1) {
          bottomEdges.push({
            fromLane: nodeLane,
            toLane: existingIdx,
            colorIndex: nextLanes[existingIdx]!.colorIndex,
          });
        } else {
          const targetLane = findEmptyLane(nextLanes);
          const mergeColor = allocColor();
          nextLanes[targetLane] = { expectedHash: parentHash, colorIndex: mergeColor };
          bottomEdges.push({
            fromLane: nodeLane,
            toLane: targetLane,
            colorIndex: mergeColor,
          });
        }
      }
    }

    // 3. Compact trailing nulls and record pass-through vertical lines
    const passThrough: GraphEdge[] = beforePassSlots.map(({ lane, slot }) => ({
      fromLane: lane,
      toLane: lane,
      colorIndex: slot.colorIndex,
    }));

    trimTrailingNulls(nextLanes);
    const laneCount = Math.max(
      nodeLane + 1,
      activeLanes.length,
      nextLanes.length,
      ...bottomEdges.map((e) => Math.max(e.fromLane, e.toLane) + 1),
      ...topEdges.map((e) => Math.max(e.fromLane, e.toLane) + 1),
    );

    rows.push({
      hash: commit.hash,
      lane: nodeLane,
      colorIndex: nodeColor,
      topEdges,
      bottomEdges,
      passThrough,
      laneCount,
    });

    activeLanes = nextLanes;
  }

  return rows;
}
