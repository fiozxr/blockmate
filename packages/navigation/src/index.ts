import type { Vec3 } from '@blockmate/shared-types';
import { computeLookAngles, distanceVec3, type MinecraftAdapter, type TrackedBlock } from '@blockmate/minecraft';

export interface BlockLookup {
  getBlock(x: number, y: number, z: number): TrackedBlock | null;
}

export interface PathOptions {
  maxIterations?: number;
  maxDistance?: number;
  goalRadius?: number;
  allowUnknownAsWalkable?: boolean;
}

export interface PathResult {
  found: boolean;
  path: Vec3[];
  iterations: number;
  partial: boolean;
}

function keyOf(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

interface Node {
  x: number;
  y: number;
  z: number;
  g: number;
  f: number;
  parent: Node | null;
}

/**
 * Pure TypeScript 3D A* pathfinder tailored for Bedrock adapter abstractions.
 * Does NOT depend on Mineflayer or Java Edition chunk formats.
 * Respects tracked solid blocks, hazards (lava/fire/cactus), liquids, ladders,
 * jumping up 1 block, and safe drop height.
 */
export class BedrockPathfinder {
  private isPassable(lookup: BlockLookup, x: number, y: number, z: number, allowUnknown: boolean): boolean {
    const b = lookup.getBlock(x, y, z);
    if (!b) return allowUnknown;
    if (b.hazard) return false;
    return !b.solid;
  }

  private isStandable(lookup: BlockLookup, x: number, y: number, z: number, allowUnknown: boolean): boolean {
    const below = lookup.getBlock(x, y - 1, z);
    if (!below) return allowUnknown;
    if (below.hazard) return false;
    return below.solid || below.climbable || below.liquid;
  }

  private isHazardAdjacent(lookup: BlockLookup, x: number, y: number, z: number): boolean {
    const below = lookup.getBlock(x, y - 1, z);
    if (below?.hazard) return true;
    const here = lookup.getBlock(x, y, z);
    if (here?.hazard) return true;
    return false;
  }

  findPath(startRaw: Vec3, goalRaw: Vec3, lookup: BlockLookup, options: PathOptions = {}): PathResult {
    const maxIterations = options.maxIterations ?? 800;
    const goalRadius = options.goalRadius ?? 1.5;
    const allowUnknown = options.allowUnknownAsWalkable ?? true;

    const start = { x: Math.floor(startRaw.x), y: Math.floor(startRaw.y), z: Math.floor(startRaw.z) };
    const goal = { x: Math.floor(goalRaw.x), y: Math.floor(goalRaw.y), z: Math.floor(goalRaw.z) };

    const heuristic = (a: { x: number; y: number; z: number }): number => {
      const dx = a.x - goal.x;
      const dy = a.y - goal.y;
      const dz = a.z - goal.z;
      return Math.sqrt(dx * dx + dy * dy + dz * dz);
    };

    const open: Node[] = [{ ...start, g: 0, f: heuristic(start), parent: null }];
    const gScore = new Map<string, number>([[keyOf(start.x, start.y, start.z), 0]]);
    const closed = new Set<string>();

    let bestNode = open[0]!;
    let bestH = heuristic(start);
    let iterations = 0;

    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const;

    while (open.length > 0 && iterations < maxIterations) {
      iterations++;
      // Pop lowest f-score node
      let bestIdx = 0;
      for (let i = 1; i < open.length; i++) {
        if (open[i]!.f < open[bestIdx]!.f) bestIdx = i;
      }
      const current = open.splice(bestIdx, 1)[0]!;
      const curKey = keyOf(current.x, current.y, current.z);
      if (closed.has(curKey)) continue;
      closed.add(curKey);

      const h = heuristic(current);
      if (h < bestH) {
        bestH = h;
        bestNode = current;
      }

      if (h <= goalRadius) {
        return { found: true, path: reconstruct(current), iterations, partial: false };
      }

      for (const [dx, dz] of dirs) {
        const nx = current.x + dx;
        const nz = current.z + dz;

        if (options.maxDistance && Math.hypot(nx - start.x, nz - start.z) > options.maxDistance) {
          continue;
        }

        // Try same level, step up 1 (jump), or step down up to 3 blocks
        const candidates = [current.y, current.y + 1, current.y - 1, current.y - 2, current.y - 3];
        for (const ny of candidates) {
          const nk = keyOf(nx, ny, nz);
          if (closed.has(nk)) continue;
          if (this.isHazardAdjacent(lookup, nx, ny, nz)) continue;

          // Body and head must be passable
          if (!this.isPassable(lookup, nx, ny, nz, allowUnknown)) continue;
          if (!this.isPassable(lookup, nx, ny + 1, nz, allowUnknown)) continue;
          if (!this.isStandable(lookup, nx, ny, nz, allowUnknown)) continue;

          // When jumping up, head clearance above current position is required
          if (ny > current.y && !this.isPassable(lookup, current.x, current.y + 2, current.z, allowUnknown)) {
            continue;
          }

          const below = lookup.getBlock(nx, ny - 1, nz);
          const here = lookup.getBlock(nx, ny, nz);
          let stepCost = 1;
          if (ny > current.y) stepCost += 0.6; // jump cost
          if (ny < current.y) stepCost += 0.4 * (current.y - ny); // fall preference
          if (here?.liquid || below?.liquid) stepCost += 1.2; // swim penalty
          if (here?.climbable) stepCost += 0.3;

          const tentativeG = current.g + stepCost;
          const prevG = gScore.get(nk);
          if (prevG === undefined || tentativeG < prevG) {
            gScore.set(nk, tentativeG);
            open.push({
              x: nx,
              y: ny,
              z: nz,
              g: tentativeG,
              f: tentativeG + heuristic({ x: nx, y: ny, z: nz }),
              parent: current,
            });
          }
          break; // choose first valid elevation for this (nx, nz)
        }
      }
    }

    return {
      found: false,
      path: reconstruct(bestNode),
      iterations,
      partial: bestNode !== null && (bestNode.x !== start.x || bestNode.z !== start.z),
    };
  }
}

function reconstruct(node: Node): Vec3[] {
  const path: Vec3[] = [];
  let cur: Node | null = node;
  while (cur) {
    path.unshift({ x: cur.x + 0.5, y: cur.y, z: cur.z + 0.5 });
    cur = cur.parent;
  }
  return path;
}

/**
 * Tracks progress and detects when the bot is stuck trying to move.
 */
export class StuckDetector {
  private lastPos: Vec3 | null = null;
  private lastMovedAt = Date.now();

  constructor(
    private readonly stuckThresholdMs = 2500,
    private readonly minDisplacement = 0.25,
  ) {}

  reset(): void {
    this.lastPos = null;
    this.lastMovedAt = Date.now();
  }

  update(pos: Vec3): boolean {
    const now = Date.now();
    if (!this.lastPos || distanceVec3(this.lastPos, pos) >= this.minDisplacement) {
      this.lastPos = { ...pos };
      this.lastMovedAt = now;
      return false;
    }
    return now - this.lastMovedAt >= this.stuckThresholdMs;
  }
}

/**
 * Walks along a computed path deterministically using adapter movement inputs.
 */
export async function followPath(
  adapter: MinecraftAdapter,
  path: Vec3[],
  options: {
    signal?: AbortSignal;
    arrivalRadius?: number;
    sprint?: boolean;
    stepTimeoutMs?: number;
  } = {},
): Promise<{ reached: boolean; reason: string; stuckAt?: Vec3 }> {
  const arrivalRadius = options.arrivalRadius ?? 0.9;
  const stepTimeoutMs = options.stepTimeoutMs ?? 4500;
  const detector = new StuckDetector(2200, 0.2);

  try {
    for (const waypoint of path) {
      const start = Date.now();
      detector.reset();

      while (true) {
        if (options.signal?.aborted) {
          adapter.stopMovement();
          return { reached: false, reason: 'cancelled' };
        }

        const snap = adapter.getWorldSnapshot();
        const dist = distanceVec3(snap.position, waypoint);
        if (dist <= arrivalRadius) break;

        if (Date.now() - start > stepTimeoutMs) {
          adapter.stopMovement();
          return { reached: false, reason: 'step_timeout', stuckAt: snap.position };
        }

        if (detector.update(snap.position)) {
          adapter.stopMovement();
          return { reached: false, reason: 'stuck', stuckAt: snap.position };
        }

        const angles = computeLookAngles(snap.position, {
          x: waypoint.x,
          y: waypoint.y + 1.2,
          z: waypoint.z,
        });
        const needsJump = waypoint.y - snap.position.y > 0.45;
        adapter.setMovement({
          forward: true,
          jump: needsJump,
          sprint: Boolean(options.sprint && dist > 3),
          yaw: angles.yaw,
          pitch: angles.pitch,
        });

        await sleep(100, options.signal);
      }
    }

    adapter.stopMovement();
    return { reached: true, reason: 'arrived' };
  } catch {
    adapter.stopMovement();
    return { reached: false, reason: 'cancelled' };
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
