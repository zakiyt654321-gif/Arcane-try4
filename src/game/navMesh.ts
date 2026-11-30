// ============================================================================
// ARCANE ROYALE — QUADTREE NAVIGATION MESH & A* PATHFINDING ENGINE
// ============================================================================
// Pure, deterministic, zero-GC-in-hot-loop TypeScript module providing:
//   1. Adaptive Quadtree Convex Rectangular Navigation Mesh (NavMesh) over the
//      20,000 × 20,000 arena with agent-radius inflation across static rects,
//      2.5D island static circular props, solid water moats, and walkable bridges.
//   2. O(N) Quadtree-accelerated Portal Adjacency Graph construction.
//   3. Zero-allocation Binary-Heap A* pathfinder with stamped visited buffers,
//      dynamic destructible cost penalties, and graceful partial-path fallback.
//   4. Simple Stupid Funnel (string-pulling) path smoother with corner inset
//      clearance + O(log N) quadtree Line-of-Sight (LOS) fast path.
//   5. Frame-budgeted BotNavAgent controller with waypoint lookahead & stuck
//      detection so 49 bots navigate smoothly at 60 FPS on 4 GB RAM mobile.
// ============================================================================

export interface NavPoint {
  x: number;
  y: number;
}

export interface NavRectObstacle {
  id?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  type?: string;
  solid?: boolean;
}

export interface NavCircleObstacle {
  id?: string;
  x: number;
  y: number;
  radius?: number;
  collisionRadius?: number;
  active?: boolean;
}

export interface NavWaterRect {
  id?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  solid?: boolean;
}

export interface NavBridgeRect {
  id?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NavMeshBuildConfig {
  worldWidth: number;
  worldHeight: number;
  agentRadius?: number;
  minCellSize?: number;
  maxCellSize?: number;
  minPortalWidth?: number;
  rectObstacles?: ReadonlyArray<NavRectObstacle>;
  circleObstacles?: ReadonlyArray<NavCircleObstacle>;
  waterRects?: ReadonlyArray<NavWaterRect>;
  bridgeRects?: ReadonlyArray<NavBridgeRect>;
}

export interface NavPortal {
  neighborId: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  midX: number;
  midY: number;
  cost: number;
}

export interface NavPoly {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  portals: NavPortal[];
  costMultiplier: number;
}

export interface NavPathOptions {
  maxExpansions?: number;
  smooth?: boolean;
  cornerInset?: number;
}

export interface NavPathResult {
  found: boolean;
  partial: boolean;
  waypoints: NavPoint[];
  polyIds: number[];
  cost: number;
  nodesExpanded: number;
}

export interface BotNavAgent {
  waypoints: NavPoint[];
  waypointIdx: number;
  goalX: number;
  goalY: number;
  repathAt: number;
  lastCheckX: number;
  lastCheckY: number;
  lastCheckTime: number;
  stuckCount: number;
}

export interface BotNavStepOptions {
  repathInterval?: number;
  goalShiftThreshold?: number;
  waypointReachRadius?: number;
  canReplan?: boolean;
  maxExpansions?: number;
}

export interface BotNavStepResult {
  moveX: number;
  moveY: number;
  usedPath: boolean;
  replanned: boolean;
  waypointX: number;
  waypointY: number;
}

interface InflatedRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  isWater: boolean;
}

interface InflatedCircle {
  x: number;
  y: number;
  r: number;
  r2: number;
}

interface QuadNode {
  x: number;
  y: number;
  w: number;
  h: number;
  /** -1 = internal branch, -2 = blocked leaf, >= 0 = walkable NavPoly id */
  polyId: number;
  children: [QuadNode, QuadNode, QuadNode, QuadNode] | null;
}

interface ActiveDynamicCircle {
  x: number;
  y: number;
  r: number;
  r2: number;
}

const EPS = 1e-4;

function rectIntersectsRect(
  ax1: number,
  ay1: number,
  ax2: number,
  ay2: number,
  bx1: number,
  by1: number,
  bx2: number,
  by2: number
): boolean {
  return ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1;
}

function rectContainsRect(
  outerX1: number,
  outerY1: number,
  outerX2: number,
  outerY2: number,
  innerX1: number,
  innerY1: number,
  innerX2: number,
  innerY2: number
): boolean {
  return outerX1 <= innerX1 && outerY1 <= innerY1 && outerX2 >= innerX2 && outerY2 >= innerY2;
}

function circleIntersectsRect(
  cx: number,
  cy: number,
  r2: number,
  rx1: number,
  ry1: number,
  rx2: number,
  ry2: number
): boolean {
  const closestX = Math.max(rx1, Math.min(cx, rx2));
  const closestY = Math.max(ry1, Math.min(cy, ry2));
  const dx = cx - closestX;
  const dy = cy - closestY;
  return dx * dx + dy * dy < r2;
}

function circleContainsRect(
  cx: number,
  cy: number,
  r2: number,
  rx1: number,
  ry1: number,
  rx2: number,
  ry2: number
): boolean {
  const dx = Math.max(Math.abs(cx - rx1), Math.abs(cx - rx2));
  const dy = Math.max(Math.abs(cy - ry1), Math.abs(cy - ry2));
  return dx * dx + dy * dy <= r2;
}

/** Liang-Barsky slab intersection between segment (x1,y1)->(x2,y2) and AABB */
function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;

  const checks: [number, number][] = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];

  for (let i = 0; i < 4; i++) {
    const p = checks[i][0];
    const q = checks[i][1];
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

function segmentIntersectsCircle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
  r2: number
): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) {
    const px = cx - x1;
    const py = cy - y1;
    return px * px + py * py < r2;
  }
  let t = ((cx - x1) * dx + (cy - y1) * dy) / len2;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const nearX = x1 + t * dx;
  const nearY = y1 + t * dy;
  const ex = cx - nearX;
  const ey = cy - nearY;
  return ex * ex + ey * ey < r2;
}

/** Twice signed area of triangle (a, b, c). Positive = CCW (c is left of a->b in Y-up, right in Y-down) */
function triArea2(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointsClose(ax: number, ay: number, bx: number, by: number, tol2 = 1e-2): boolean {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy <= tol2;
}

/**
 * Simple Stupid Funnel Algorithm (string-pulling) across an ordered list of
 * oriented portals (left/right endpoints) from `start` to `goal`.
 */
export function smoothPathFunnel(
  start: NavPoint,
  goal: NavPoint,
  portals: ReadonlyArray<{ left: NavPoint; right: NavPoint }>
): NavPoint[] {
  const result: NavPoint[] = [];
  if (portals.length === 0) {
    if (!pointsClose(start.x, start.y, goal.x, goal.y, 1)) {
      result.push({ x: goal.x, y: goal.y });
    }
    return result;
  }

  // Append degenerate goal portal at the end so funnel always terminates cleanly at goal
  const totalPortals = portals.length + 1;
  const getLeft = (idx: number): NavPoint => (idx < portals.length ? portals[idx].left : goal);
  const getRight = (idx: number): NavPoint => (idx < portals.length ? portals[idx].right : goal);

  let apexX = start.x;
  let apexY = start.y;
  let leftX = start.x;
  let leftY = start.y;
  let rightX = start.x;
  let rightY = start.y;
  let apexIdx = 0;
  let leftIdx = 0;
  let rightIdx = 0;

  for (let i = 0; i < totalPortals; i++) {
    const pLeft = getLeft(i);
    const pRight = getRight(i);

    // Update right side of funnel
    if (triArea2(apexX, apexY, rightX, rightY, pRight.x, pRight.y) <= 0) {
      if (
        pointsClose(apexX, apexY, rightX, rightY) ||
        triArea2(apexX, apexY, leftX, leftY, pRight.x, pRight.y) > 0
      ) {
        rightX = pRight.x;
        rightY = pRight.y;
        rightIdx = i;
      } else {
        // Right crossed over left -> commit left as new apex
        if (result.length === 0 || !pointsClose(result[result.length - 1].x, result[result.length - 1].y, leftX, leftY, 64)) {
          result.push({ x: leftX, y: leftY });
        }
        apexX = leftX;
        apexY = leftY;
        apexIdx = leftIdx;
        leftX = apexX;
        leftY = apexY;
        rightX = apexX;
        rightY = apexY;
        leftIdx = apexIdx;
        rightIdx = apexIdx;
        i = apexIdx;
        continue;
      }
    }

    // Update left side of funnel
    if (triArea2(apexX, apexY, leftX, leftY, pLeft.x, pLeft.y) >= 0) {
      if (
        pointsClose(apexX, apexY, leftX, leftY) ||
        triArea2(apexX, apexY, rightX, rightY, pLeft.x, pLeft.y) < 0
      ) {
        leftX = pLeft.x;
        leftY = pLeft.y;
        leftIdx = i;
      } else {
        // Left crossed over right -> commit right as new apex
        if (result.length === 0 || !pointsClose(result[result.length - 1].x, result[result.length - 1].y, rightX, rightY, 64)) {
          result.push({ x: rightX, y: rightY });
        }
        apexX = rightX;
        apexY = rightY;
        apexIdx = rightIdx;
        leftX = apexX;
        leftY = apexY;
        rightX = apexX;
        rightY = apexY;
        leftIdx = apexIdx;
        rightIdx = apexIdx;
        i = apexIdx;
        continue;
      }
    }
  }

  if (result.length === 0 || !pointsClose(result[result.length - 1].x, result[result.length - 1].y, goal.x, goal.y, 16)) {
    result.push({ x: goal.x, y: goal.y });
  }
  return result;
}

export function createBotNavAgent(): BotNavAgent {
  return {
    waypoints: [],
    waypointIdx: 0,
    goalX: NaN,
    goalY: NaN,
    repathAt: 0,
    lastCheckX: NaN,
    lastCheckY: NaN,
    lastCheckTime: 0,
    stuckCount: 0,
  };
}

export class NavMesh {
  public readonly worldWidth: number;
  public readonly worldHeight: number;
  public readonly agentRadius: number;
  public readonly minCellSize: number;
  public readonly maxCellSize: number;
  public readonly minPortalWidth: number;
  public readonly polys: NavPoly[] = [];

  private root: QuadNode;
  private dynamicCircles: ActiveDynamicCircle[] = [];
  private penalizedPolyIds: number[] = [];

  // Pre-allocated zero-GC A* scratch buffers
  private gScore: Float32Array;
  private cameFrom: Int32Array;
  private camePortalIdx: Int32Array;
  private openStamp: Uint32Array;
  private closedStamp: Uint32Array;
  private heapNodes: Int32Array;
  private heapF: Float32Array;
  private searchStamp = 1;

  constructor(config: NavMeshBuildConfig) {
    this.worldWidth = Math.max(64, Number(config.worldWidth) || 20000);
    this.worldHeight = Math.max(64, Number(config.worldHeight) || 20000);
    this.agentRadius = Math.max(4, Number(config.agentRadius ?? 22));
    this.minCellSize = Math.max(16, Number(config.minCellSize ?? 64));
    this.maxCellSize = Math.max(this.minCellSize, Number(config.maxCellSize ?? 625));
    this.minPortalWidth = Math.max(4, Number(config.minPortalWidth ?? 18));

    const r = this.agentRadius;
    const bridges: NavBridgeRect[] = [];
    if (config.bridgeRects) {
      for (let i = 0; i < config.bridgeRects.length; i++) {
        const b = config.bridgeRects[i];
        if (b && b.w > 0 && b.h > 0) bridges.push(b);
      }
    }

    const rects: InflatedRect[] = [];
    if (config.rectObstacles) {
      for (let i = 0; i < config.rectObstacles.length; i++) {
        const o = config.rectObstacles[i];
        if (!o || o.type === 'bush' || o.solid === false || o.w <= 0 || o.h <= 0) continue;
        rects.push({
          minX: o.x - r,
          minY: o.y - r,
          maxX: o.x + o.w + r,
          maxY: o.y + o.h + r,
          isWater: false,
        });
      }
    }
    if (config.waterRects) {
      for (let i = 0; i < config.waterRects.length; i++) {
        const w = config.waterRects[i];
        if (!w || w.solid === false || w.w <= 0 || w.h <= 0) continue;
        const effR = Math.max(2, r - 2);
        rects.push({
          minX: w.x - effR,
          minY: w.y - effR,
          maxX: w.x + w.w + effR,
          maxY: w.y + w.h + effR,
          isWater: true,
        });
      }
    }

    const circles: InflatedCircle[] = [];
    if (config.circleObstacles) {
      for (let i = 0; i < config.circleObstacles.length; i++) {
        const c = config.circleObstacles[i];
        if (!c || c.active === false) continue;
        const baseR = Number(c.collisionRadius ?? c.radius ?? 0);
        if (baseR <= 0) continue;
        const ir = baseR + r;
        circles.push({ x: c.x, y: c.y, r: ir, r2: ir * ir });
      }
    }

    this.root = this.buildQuadNode(0, 0, this.worldWidth, this.worldHeight, rects, circles, bridges);
    this.linkPortals();

    const n = Math.max(1, this.polys.length);
    this.gScore = new Float32Array(n);
    this.cameFrom = new Int32Array(n);
    this.camePortalIdx = new Int32Array(n);
    this.openStamp = new Uint32Array(n);
    this.closedStamp = new Uint32Array(n);
    // Heap capacity allows duplicate push entries without resize during A*
    const heapCap = Math.max(256, n * 4);
    this.heapNodes = new Int32Array(heapCap);
    this.heapF = new Float32Array(heapCap);
  }

  private isPointSupportedByBridge(x: number, y: number, bridges: ReadonlyArray<NavBridgeRect>): boolean {
    const inset = this.agentRadius * 0.45;
    for (let i = 0; i < bridges.length; i++) {
      const b = bridges[i];
      if (b.w < b.h) {
        if (x - inset >= b.x && x + inset <= b.x + b.w && y >= b.y - this.agentRadius && y <= b.y + b.h + this.agentRadius) {
          return true;
        }
      } else {
        if (y - inset >= b.y && y + inset <= b.y + b.h && x >= b.x - this.agentRadius && x <= b.x + b.w + this.agentRadius) {
          return true;
        }
      }
    }
    return false;
  }

  private isRectFullySupportedByBridge(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    bridges: ReadonlyArray<NavBridgeRect>
  ): boolean {
    const inset = this.agentRadius * 0.45;
    for (let i = 0; i < bridges.length; i++) {
      const b = bridges[i];
      if (b.w < b.h) {
        if (x1 - inset >= b.x && x2 + inset <= b.x + b.w && y1 >= b.y && y2 <= b.y + b.h) return true;
      } else {
        if (y1 - inset >= b.y && y2 + inset <= b.y + b.h && x1 >= b.x && x2 <= b.x + b.w) return true;
      }
    }
    return false;
  }

  private isPointBlockedByObstacles(
    x: number,
    y: number,
    rects: ReadonlyArray<InflatedRect>,
    circles: ReadonlyArray<InflatedCircle>,
    bridges: ReadonlyArray<NavBridgeRect>
  ): boolean {
    const onBridge = bridges.length > 0 && this.isPointSupportedByBridge(x, y, bridges);
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.isWater && onBridge) continue;
      if (x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY) return true;
    }
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      const dx = x - c.x;
      const dy = y - c.y;
      if (dx * dx + dy * dy < c.r2) return true;
    }
    return false;
  }

  private buildQuadNode(
    x: number,
    y: number,
    w: number,
    h: number,
    parentRects: ReadonlyArray<InflatedRect>,
    parentCircles: ReadonlyArray<InflatedCircle>,
    parentBridges: ReadonlyArray<NavBridgeRect>
  ): QuadNode {
    const x2 = x + w;
    const y2 = y + h;

    const localBridges: NavBridgeRect[] = [];
    for (let i = 0; i < parentBridges.length; i++) {
      const b = parentBridges[i];
      if (rectIntersectsRect(x, y, x2, y2, b.x - this.agentRadius, b.y - this.agentRadius, b.x + b.w + this.agentRadius, b.y + b.h + this.agentRadius)) {
        localBridges.push(b);
      }
    }

    const localRects: InflatedRect[] = [];
    let completelyBlocked = false;

    for (let i = 0; i < parentRects.length; i++) {
      const r = parentRects[i];
      if (!rectIntersectsRect(x, y, x2, y2, r.minX, r.minY, r.maxX, r.maxY)) continue;
      if (r.isWater && localBridges.length > 0 && this.isRectFullySupportedByBridge(x, y, x2, y2, localBridges)) {
        continue;
      }
      if (rectContainsRect(r.minX, r.minY, r.maxX, r.maxY, x, y, x2, y2)) {
        if (!r.isWater || localBridges.length === 0) {
          completelyBlocked = true;
          break;
        }
      }
      localRects.push(r);
    }

    if (completelyBlocked) {
      return { x, y, w, h, polyId: -2, children: null };
    }

    const localCircles: InflatedCircle[] = [];
    for (let i = 0; i < parentCircles.length; i++) {
      const c = parentCircles[i];
      if (!circleIntersectsRect(c.x, c.y, c.r2, x, y, x2, y2)) continue;
      if (circleContainsRect(c.x, c.y, c.r2, x, y, x2, y2)) {
        return { x, y, w, h, polyId: -2, children: null };
      }
      localCircles.push(c);
    }

    const hasObstacleOverlap = localRects.length > 0 || localCircles.length > 0;
    const canSubdivide = w * 0.5 >= this.minCellSize - EPS && h * 0.5 >= this.minCellSize - EPS;

    // Subdivide when obstacles overlap OR cell exceeds maxCellSize
    if ((hasObstacleOverlap && canSubdivide) || (w > this.maxCellSize + EPS && canSubdivide)) {
      const hw = w * 0.5;
      const hh = h * 0.5;
      const nw = this.buildQuadNode(x, y, hw, hh, localRects, localCircles, localBridges);
      const ne = this.buildQuadNode(x + hw, y, hw, hh, localRects, localCircles, localBridges);
      const sw = this.buildQuadNode(x, y + hh, hw, hh, localRects, localCircles, localBridges);
      const se = this.buildQuadNode(x + hw, y + hh, hw, hh, localRects, localCircles, localBridges);

      // Collapse uniform blocked subtrees to keep the tree compact
      if (nw.polyId === -2 && ne.polyId === -2 && sw.polyId === -2 && se.polyId === -2) {
        return { x, y, w, h, polyId: -2, children: null };
      }
      return { x, y, w, h, polyId: -1, children: [nw, ne, sw, se] };
    }

    // Leaf reached at minCellSize while still partially overlapping an obstacle:
    // test center & inner quadrant samples to decide whether leaf is passable.
    if (hasObstacleOverlap) {
      const cx = x + w * 0.5;
      const cy = y + h * 0.5;
      const ox = w * 0.25;
      const oy = h * 0.25;
      const centerBlocked = this.isPointBlockedByObstacles(cx, cy, localRects, localCircles, localBridges);
      if (centerBlocked) {
        return { x, y, w, h, polyId: -2, children: null };
      }
      let blockedSamples = 0;
      if (this.isPointBlockedByObstacles(cx - ox, cy - oy, localRects, localCircles, localBridges)) blockedSamples++;
      if (this.isPointBlockedByObstacles(cx + ox, cy - oy, localRects, localCircles, localBridges)) blockedSamples++;
      if (this.isPointBlockedByObstacles(cx - ox, cy + oy, localRects, localCircles, localBridges)) blockedSamples++;
      if (this.isPointBlockedByObstacles(cx + ox, cy + oy, localRects, localCircles, localBridges)) blockedSamples++;
      if (blockedSamples >= 2) {
        return { x, y, w, h, polyId: -2, children: null };
      }
    }

    const id = this.polys.length;
    this.polys.push({
      id,
      x,
      y,
      w,
      h,
      cx: x + w * 0.5,
      cy: y + h * 0.5,
      portals: [],
      costMultiplier: 1.0,
    });
    return { x, y, w, h, polyId: id, children: null };
  }

  private collectWalkableInRect(
    node: QuadNode,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    out: number[]
  ): void {
    if (!rectIntersectsRect(node.x, node.y, node.x + node.w, node.y + node.h, minX, minY, maxX, maxY)) {
      return;
    }
    if (node.polyId >= 0) {
      out.push(node.polyId);
      return;
    }
    if (node.children) {
      this.collectWalkableInRect(node.children[0], minX, minY, maxX, maxY, out);
      this.collectWalkableInRect(node.children[1], minX, minY, maxX, maxY, out);
      this.collectWalkableInRect(node.children[2], minX, minY, maxX, maxY, out);
      this.collectWalkableInRect(node.children[3], minX, minY, maxX, maxY, out);
    }
  }

  private linkPortals(): void {
    const neighborScratch: number[] = [];
    const probeThickness = 1.0;

    for (let i = 0; i < this.polys.length; i++) {
      const p = this.polys[i];
      const px2 = p.x + p.w;
      const py2 = p.y + p.h;

      // 1. East border neighbors (shared vertical edge at x = px2)
      if (px2 < this.worldWidth - EPS) {
        neighborScratch.length = 0;
        this.collectWalkableInRect(this.root, px2, p.y, px2 + probeThickness, py2, neighborScratch);
        for (let k = 0; k < neighborScratch.length; k++) {
          const nid = neighborScratch[k];
          if (nid === p.id) continue;
          const q = this.polys[nid];
          if (Math.abs(q.x - px2) > 1.5) continue;
          const y1 = Math.max(p.y, q.y);
          const y2 = Math.min(py2, q.y + q.h);
          if (y2 - y1 < this.minPortalWidth) continue;
          const midX = px2;
          const midY = (y1 + y2) * 0.5;
          const cost = Math.hypot(q.cx - p.cx, q.cy - p.cy);
          p.portals.push({ neighborId: q.id, x1: px2, y1, x2: px2, y2, midX, midY, cost });
          q.portals.push({ neighborId: p.id, x1: px2, y1, x2: px2, y2, midX, midY, cost });
        }
      }

      // 2. South border neighbors (shared horizontal edge at y = py2)
      if (py2 < this.worldHeight - EPS) {
        neighborScratch.length = 0;
        this.collectWalkableInRect(this.root, p.x, py2, px2, py2 + probeThickness, neighborScratch);
        for (let k = 0; k < neighborScratch.length; k++) {
          const nid = neighborScratch[k];
          if (nid === p.id) continue;
          const q = this.polys[nid];
          if (Math.abs(q.y - py2) > 1.5) continue;
          const x1 = Math.max(p.x, q.x);
          const x2 = Math.min(px2, q.x + q.w);
          if (x2 - x1 < this.minPortalWidth) continue;
          const midX = (x1 + x2) * 0.5;
          const midY = py2;
          const cost = Math.hypot(q.cx - p.cx, q.cy - p.cy);
          p.portals.push({ neighborId: q.id, x1, y1: py2, x2, y2: py2, midX, midY, cost });
          q.portals.push({ neighborId: p.id, x1, y1: py2, x2, y2: py2, midX, midY, cost });
        }
      }
    }
  }

  /** O(log N) exact lookup of the walkable NavPoly containing world point (x, y) */
  public findPolygonAt(x: number, y: number): NavPoly | null {
    if (x < 0 || y < 0 || x > this.worldWidth || y > this.worldHeight) return null;
    let node: QuadNode | null = this.root;
    while (node) {
      if (node.polyId >= 0) return this.polys[node.polyId];
      if (node.polyId === -2 || !node.children) return null;
      const midX: number = node.x + node.w * 0.5;
      const midY: number = node.y + node.h * 0.5;
      const idx: number = (x >= midX ? 1 : 0) + (y >= midY ? 2 : 0);
      node = node.children[idx];
    }
    return null;
  }

  /** Snaps an arbitrary point (even inside an obstacle) to the closest walkable NavPoly */
  public findNearestWalkablePolygon(x: number, y: number, maxSearchRadius = 1200): NavPoly | null {
    const cx = Math.max(0, Math.min(this.worldWidth - EPS, x));
    const cy = Math.max(0, Math.min(this.worldHeight - EPS, y));
    const direct = this.findPolygonAt(cx, cy);
    if (direct) return direct;

    const candidates: number[] = [];
    const radii = [160, 380, 760, maxSearchRadius];
    for (let ri = 0; ri < radii.length; ri++) {
      const rad = radii[ri];
      candidates.length = 0;
      this.collectWalkableInRect(this.root, cx - rad, cy - rad, cx + rad, cy + rad, candidates);
      if (candidates.length > 0) {
        let bestPoly: NavPoly | null = null;
        let bestDist2 = Infinity;
        for (let i = 0; i < candidates.length; i++) {
          const poly = this.polys[candidates[i]];
          const nearX = Math.max(poly.x, Math.min(cx, poly.x + poly.w));
          const nearY = Math.max(poly.y, Math.min(cy, poly.y + poly.h));
          const dx = cx - nearX;
          const dy = cy - nearY;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDist2) {
            bestDist2 = d2;
            bestPoly = poly;
          }
        }
        if (bestPoly) return bestPoly;
      }
    }
    return null;
  }

  public clampPointToPoly(x: number, y: number, poly: NavPoly, margin = 4): NavPoint {
    const mx = Math.min(margin, poly.w * 0.25);
    const my = Math.min(margin, poly.h * 0.25);
    return {
      x: Math.max(poly.x + mx, Math.min(poly.x + poly.w - mx, x)),
      y: Math.max(poly.y + my, Math.min(poly.y + poly.h - my, y)),
    };
  }

  /**
   * Synchronize active dynamic destructible obstacles (e.g. Crystal Pillars,
   * Crates, Barrels). Penalizes overlapping NavPolys so A* prefers detouring
   * around intact props and immediately opens routes when props are destroyed.
   */
  public syncDynamicObstacles(circles: ReadonlyArray<NavCircleObstacle>, penaltyMultiplier = 6.5): void {
    for (let i = 0; i < this.penalizedPolyIds.length; i++) {
      const pid = this.penalizedPolyIds[i];
      if (this.polys[pid]) this.polys[pid].costMultiplier = 1.0;
    }
    this.penalizedPolyIds.length = 0;
    this.dynamicCircles.length = 0;

    if (!circles || circles.length === 0) return;

    const hitIds: number[] = [];
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      if (!c || c.active === false) continue;
      const baseR = Number(c.collisionRadius ?? c.radius ?? 0);
      if (baseR <= 0) continue;
      const effR = baseR + this.agentRadius * 0.85;
      this.dynamicCircles.push({ x: c.x, y: c.y, r: effR, r2: effR * effR });

      hitIds.length = 0;
      this.collectWalkableInRect(this.root, c.x - effR, c.y - effR, c.x + effR, c.y + effR, hitIds);
      for (let j = 0; j < hitIds.length; j++) {
        const pid = hitIds[j];
        const poly = this.polys[pid];
        if (poly && poly.costMultiplier === 1.0) {
          poly.costMultiplier = penaltyMultiplier;
          this.penalizedPolyIds.push(pid);
        }
      }
    }
  }

  private segmentHitsBlockedQuad(
    node: QuadNode,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    segMinX: number,
    segMinY: number,
    segMaxX: number,
    segMaxY: number
  ): boolean {
    if (segMaxX < node.x || segMinX > node.x + node.w || segMaxY < node.y || segMinY > node.y + node.h) {
      return false;
    }
    if (!segmentIntersectsRect(x1, y1, x2, y2, node.x, node.y, node.x + node.w, node.y + node.h)) {
      return false;
    }
    if (node.polyId === -2) return true;
    if (node.polyId >= 0) return false;
    if (!node.children) return false;
    return (
      this.segmentHitsBlockedQuad(node.children[0], x1, y1, x2, y2, segMinX, segMinY, segMaxX, segMaxY) ||
      this.segmentHitsBlockedQuad(node.children[1], x1, y1, x2, y2, segMinX, segMinY, segMaxX, segMaxY) ||
      this.segmentHitsBlockedQuad(node.children[2], x1, y1, x2, y2, segMinX, segMinY, segMaxX, segMaxY) ||
      this.segmentHitsBlockedQuad(node.children[3], x1, y1, x2, y2, segMinX, segMinY, segMaxX, segMaxY)
    );
  }

  /** O(log N) exact line-of-sight test against blocked NavMesh geometry & active dynamic obstacles */
  public hasLineOfSight(x1: number, y1: number, x2: number, y2: number, checkDynamic = true): boolean {
    const segMinX = Math.min(x1, x2);
    const segMinY = Math.min(y1, y2);
    const segMaxX = Math.max(x1, x2);
    const segMaxY = Math.max(y1, y2);

    if (segMinX < 0 || segMinY < 0 || segMaxX > this.worldWidth || segMaxY > this.worldHeight) {
      return false;
    }
    if (this.segmentHitsBlockedQuad(this.root, x1, y1, x2, y2, segMinX, segMinY, segMaxX, segMaxY)) {
      return false;
    }
    if (checkDynamic && this.dynamicCircles.length > 0) {
      for (let i = 0; i < this.dynamicCircles.length; i++) {
        const dc = this.dynamicCircles[i];
        if (dc.x + dc.r < segMinX || dc.x - dc.r > segMaxX || dc.y + dc.r < segMinY || dc.y - dc.r > segMaxY) {
          continue;
        }
        if (segmentIntersectsCircle(x1, y1, x2, y2, dc.x, dc.y, dc.r2)) {
          return false;
        }
      }
    }
    return true;
  }

  private bumpSearchStamp(): number {
    this.searchStamp += 1;
    if (this.searchStamp >= 0xffffffef) {
      this.openStamp.fill(0);
      this.closedStamp.fill(0);
      this.searchStamp = 1;
    }
    return this.searchStamp;
  }

  /**
   * Binary-heap A* search across the NavMesh portal graph, followed by
   * Simple Stupid Funnel string-pulling to produce crisp, natural waypoints.
   */
  public findPath(
    startX: number,
    startY: number,
    goalX: number,
    goalY: number,
    options: NavPathOptions = {}
  ): NavPathResult {
    const maxExpansions = Math.max(32, Math.floor(options.maxExpansions ?? 900));
    const smooth = options.smooth !== false;
    const cornerInset = Math.max(0, Number(options.cornerInset ?? this.agentRadius * 0.35));

    const startPoly = this.findNearestWalkablePolygon(startX, startY);
    const goalPoly = this.findNearestWalkablePolygon(goalX, goalY);
    if (!startPoly || !goalPoly) {
      return { found: false, partial: false, waypoints: [], polyIds: [], cost: 0, nodesExpanded: 0 };
    }

    const snappedStart = this.clampPointToPoly(startX, startY, startPoly, 2);
    const snappedGoal = this.clampPointToPoly(goalX, goalY, goalPoly, 2);

    if (startPoly.id === goalPoly.id) {
      const dist = Math.hypot(snappedGoal.x - snappedStart.x, snappedGoal.y - snappedStart.y);
      return {
        found: true,
        partial: false,
        waypoints: dist > 2 ? [snappedGoal] : [],
        polyIds: [startPoly.id],
        cost: dist,
        nodesExpanded: 1,
      };
    }

    // Fast path: unobstructed straight line across NavMesh
    if (this.hasLineOfSight(snappedStart.x, snappedStart.y, snappedGoal.x, snappedGoal.y, true)) {
      const dist = Math.hypot(snappedGoal.x - snappedStart.x, snappedGoal.y - snappedStart.y);
      return {
        found: true,
        partial: false,
        waypoints: [snappedGoal],
        polyIds: [startPoly.id, goalPoly.id],
        cost: dist,
        nodesExpanded: 1,
      };
    }

    const stamp = this.bumpSearchStamp();
    const gScore = this.gScore;
    const cameFrom = this.cameFrom;
    const camePortalIdx = this.camePortalIdx;
    const openStamp = this.openStamp;
    const closedStamp = this.closedStamp;
    const heapNodes = this.heapNodes;
    const heapF = this.heapF;
    const heapCap = heapNodes.length;
    let heapSize = 0;

    const pushHeap = (nodeId: number, fVal: number) => {
      if (heapSize >= heapCap) return;
      let idx = heapSize++;
      heapNodes[idx] = nodeId;
      heapF[idx] = fVal;
      while (idx > 0) {
        const parent = (idx - 1) >> 1;
        if (heapF[parent] <= fVal) break;
        heapNodes[idx] = heapNodes[parent];
        heapF[idx] = heapF[parent];
        idx = parent;
      }
      heapNodes[idx] = nodeId;
      heapF[idx] = fVal;
    };

    const popHeap = (): number => {
      const top = heapNodes[0];
      heapSize--;
      if (heapSize > 0) {
        const lastNode = heapNodes[heapSize];
        const lastF = heapF[heapSize];
        let idx = 0;
        while (true) {
          const left = (idx << 1) + 1;
          const right = left + 1;
          let smallest = idx;
          let smallestF = lastF;
          if (left < heapSize && heapF[left] < smallestF) {
            smallest = left;
            smallestF = heapF[left];
          }
          if (right < heapSize && heapF[right] < smallestF) {
            smallest = right;
          }
          if (smallest === idx) break;
          heapNodes[idx] = heapNodes[smallest];
          heapF[idx] = heapF[smallest];
          idx = smallest;
        }
        heapNodes[idx] = lastNode;
        heapF[idx] = lastF;
      }
      return top;
    };

    const startId = startPoly.id;
    const goalId = goalPoly.id;
    const startH = Math.hypot(snappedGoal.x - startPoly.cx, snappedGoal.y - startPoly.cy);

    gScore[startId] = 0;
    cameFrom[startId] = -1;
    camePortalIdx[startId] = -1;
    openStamp[startId] = stamp;
    pushHeap(startId, startH);

    let bestNode = startId;
    let bestH = startH;
    let nodesExpanded = 0;
    let reachedGoal = false;

    while (heapSize > 0 && nodesExpanded < maxExpansions) {
      const curId = popHeap();
      if (closedStamp[curId] === stamp) continue;
      closedStamp[curId] = stamp;
      nodesExpanded++;

      if (curId === goalId) {
        reachedGoal = true;
        bestNode = goalId;
        break;
      }

      const curPoly = this.polys[curId];
      const curG = gScore[curId];
      const portals = curPoly.portals;

      for (let i = 0; i < portals.length; i++) {
        const portal = portals[i];
        const nbId = portal.neighborId;
        if (closedStamp[nbId] === stamp) continue;
        const nbPoly = this.polys[nbId];

        const tentativeG = curG + portal.cost * nbPoly.costMultiplier;
        if (openStamp[nbId] !== stamp || tentativeG < gScore[nbId]) {
          openStamp[nbId] = stamp;
          gScore[nbId] = tentativeG;
          cameFrom[nbId] = curId;
          camePortalIdx[nbId] = i;

          const hVal = Math.hypot(snappedGoal.x - nbPoly.cx, snappedGoal.y - nbPoly.cy);
          if (hVal < bestH) {
            bestH = hVal;
            bestNode = nbId;
          }
          pushHeap(nbId, tentativeG + hVal);
        }
      }
    }

    // Reconstruct polygon chain from startId -> endId
    const endId = reachedGoal ? goalId : bestNode;
    if (endId === startId && !reachedGoal) {
      return { found: false, partial: false, waypoints: [], polyIds: [startId], cost: 0, nodesExpanded };
    }

    const revPolys: number[] = [];
    const revPortalIndices: number[] = [];
    let trace = endId;
    while (trace !== -1) {
      revPolys.push(trace);
      revPortalIndices.push(camePortalIdx[trace]);
      if (trace === startId) break;
      trace = cameFrom[trace];
    }
    revPolys.reverse();
    revPortalIndices.reverse();

    const finalTarget: NavPoint = reachedGoal
      ? snappedGoal
      : { x: this.polys[endId].cx, y: this.polys[endId].cy };

    let waypoints: NavPoint[];
    if (smooth) {
      const funnelPortals: { left: NavPoint; right: NavPoint }[] = [];
      for (let i = 1; i < revPolys.length; i++) {
        const fromPoly = this.polys[revPolys[i - 1]];
        const toPoly = this.polys[revPolys[i]];
        const pIdx = revPortalIndices[i];
        const portal = fromPoly.portals[pIdx];
        if (!portal) continue;

        // Inset endpoints slightly inward so string-pulled turns hug corners safely
        let ax = portal.x1;
        let ay = portal.y1;
        let bx = portal.x2;
        let by = portal.y2;
        const edgeDx = bx - ax;
        const edgeDy = by - ay;
        const edgeLen = Math.hypot(edgeDx, edgeDy);
        if (edgeLen > 1 && cornerInset > 0) {
          const inset = Math.min(cornerInset, edgeLen * 0.35);
          const ux = edgeDx / edgeLen;
          const uy = edgeDy / edgeLen;
          ax += ux * inset;
          ay += uy * inset;
          bx -= ux * inset;
          by -= uy * inset;
        }

        // Orient (left, right) using the exact outward cardinal normal from fromPoly -> toPoly
        // so mismatched quadtree cell sizes (e.g. 625u next to 64u) never invert funnel winding.
        const isVerticalPortal = Math.abs(portal.x1 - portal.x2) < 1e-3;
        const nx = isVerticalPortal ? (toPoly.cx >= fromPoly.cx ? 1 : -1) : 0;
        const ny = isVerticalPortal ? 0 : (toPoly.cy >= fromPoly.cy ? 1 : -1);
        const crossAB = nx * (by - ay) - ny * (bx - ax);
        if (crossAB >= 0) {
          funnelPortals.push({
            left: { x: ax, y: ay },
            right: { x: bx, y: by },
          });
        } else {
          funnelPortals.push({
            left: { x: bx, y: by },
            right: { x: ax, y: ay },
          });
        }
      }
      waypoints = smoothPathFunnel(snappedStart, finalTarget, funnelPortals);
    } else {
      waypoints = [];
      for (let i = 1; i < revPolys.length; i++) {
        const fromPoly = this.polys[revPolys[i - 1]];
        const portal = fromPoly.portals[revPortalIndices[i]];
        if (portal) waypoints.push({ x: portal.midX, y: portal.midY });
      }
      waypoints.push(finalTarget);
    }

    return {
      found: reachedGoal,
      partial: !reachedGoal && waypoints.length > 0,
      waypoints,
      polyIds: revPolys,
      cost: gScore[endId],
      nodesExpanded,
    };
  }

  /**
   * High-level per-bot navigation step:
   * - Uses direct LOS when unobstructed (zero A* overhead).
   * - Caches A* + funnel-smoothed waypoints per bot and replans only when goal
   *   shifts, path expires, or stuck detection triggers (respecting frame budget).
   */
  public stepBotAgent(
    agent: BotNavAgent,
    botX: number,
    botY: number,
    goalX: number,
    goalY: number,
    gameTime: number,
    options: BotNavStepOptions = {}
  ): BotNavStepResult {
    const repathInterval = options.repathInterval ?? 0.48;
    const goalShiftThreshold = options.goalShiftThreshold ?? 96;
    const reachRadius = options.waypointReachRadius ?? 36;
    const canReplan = options.canReplan !== false;

    const clampedGoalX = Math.max(this.agentRadius, Math.min(this.worldWidth - this.agentRadius, goalX));
    const clampedGoalY = Math.max(this.agentRadius, Math.min(this.worldHeight - this.agentRadius, goalY));

    const directDx = clampedGoalX - botX;
    const directDy = clampedGoalY - botY;
    const directDist = Math.hypot(directDx, directDy);

    if (directDist < 6) {
      agent.waypoints.length = 0;
      agent.waypointIdx = 0;
      return { moveX: 0, moveY: 0, usedPath: false, replanned: false, waypointX: clampedGoalX, waypointY: clampedGoalY };
    }

    // 1. Direct LOS fast-path (skips A* completely when nothing blocks the path!)
    if (this.hasLineOfSight(botX, botY, clampedGoalX, clampedGoalY, true)) {
      agent.waypoints.length = 0;
      agent.waypointIdx = 0;
      agent.goalX = clampedGoalX;
      agent.goalY = clampedGoalY;
      agent.stuckCount = 0;
      return {
        moveX: directDx / directDist,
        moveY: directDy / directDist,
        usedPath: false,
        replanned: false,
        waypointX: clampedGoalX,
        waypointY: clampedGoalY,
      };
    }

    // 2. Stuck detector (if bot moved < 14u over 0.45s, force fresh A* replan)
    let isStuck = false;
    if (!Number.isFinite(agent.lastCheckX) || gameTime - agent.lastCheckTime >= 0.45) {
      if (Number.isFinite(agent.lastCheckX)) {
        const moved = Math.hypot(botX - agent.lastCheckX, botY - agent.lastCheckY);
        if (moved < 14) {
          agent.stuckCount++;
          isStuck = true;
        } else {
          agent.stuckCount = 0;
        }
      }
      agent.lastCheckX = botX;
      agent.lastCheckY = botY;
      agent.lastCheckTime = gameTime;
    }

    // 3. Advance through reached or LOS-skippable waypoints without cutting obstructed corners
    while (agent.waypointIdx < agent.waypoints.length) {
      const wp = agent.waypoints[agent.waypointIdx];
      const distToWp = Math.hypot(wp.x - botX, wp.y - botY);
      const isLast = agent.waypointIdx + 1 >= agent.waypoints.length;
      if (isLast) {
        if (distToWp <= reachRadius) {
          agent.waypointIdx++;
          continue;
        }
        break;
      }
      const nextWp = agent.waypoints[agent.waypointIdx + 1];
      if (this.hasLineOfSight(botX, botY, nextWp.x, nextWp.y, true)) {
        agent.waypointIdx++;
        continue;
      }
      // Only advance an obstructed corner waypoint once physically on top of it
      if (distToWp <= Math.min(12, reachRadius * 0.35)) {
        agent.waypointIdx++;
        continue;
      }
      break;
    }

    const hasActivePath = agent.waypointIdx < agent.waypoints.length;
    const goalShifted =
      !Number.isFinite(agent.goalX) ||
      Math.hypot(clampedGoalX - agent.goalX, clampedGoalY - agent.goalY) > goalShiftThreshold;
    const needsReplan = !hasActivePath || isStuck || (goalShifted && gameTime >= agent.repathAt - repathInterval * 0.4) || gameTime >= agent.repathAt;

    let replanned = false;
    if (needsReplan && canReplan) {
      const pathRes = this.findPath(botX, botY, clampedGoalX, clampedGoalY, {
        maxExpansions: options.maxExpansions ?? 850,
        smooth: true,
      });
      replanned = true;
      agent.goalX = clampedGoalX;
      agent.goalY = clampedGoalY;
      agent.repathAt = gameTime + repathInterval;
      if (pathRes.waypoints.length > 0) {
        agent.waypoints = pathRes.waypoints;
        agent.waypointIdx = 0;
        // Skip first waypoint if already sitting on top of it
        while (
          agent.waypointIdx < agent.waypoints.length - 1 &&
          Math.hypot(agent.waypoints[agent.waypointIdx].x - botX, agent.waypoints[agent.waypointIdx].y - botY) <= reachRadius * 0.75
        ) {
          agent.waypointIdx++;
        }
      } else {
        agent.waypoints = [];
        agent.waypointIdx = 0;
      }
    }

    if (agent.waypointIdx < agent.waypoints.length) {
      const wp = agent.waypoints[agent.waypointIdx];
      const wdx = wp.x - botX;
      const wdy = wp.y - botY;
      const wdist = Math.hypot(wdx, wdy);
      if (wdist > 0.5) {
        return {
          moveX: wdx / wdist,
          moveY: wdy / wdist,
          usedPath: true,
          replanned,
          waypointX: wp.x,
          waypointY: wp.y,
        };
      }
    }

    return {
      moveX: directDx / directDist,
      moveY: directDy / directDist,
      usedPath: false,
      replanned,
      waypointX: clampedGoalX,
      waypointY: clampedGoalY,
    };
  }

  public getStats(): {
    polyCount: number;
    portalCount: number;
    dynamicObstacleCount: number;
    penalizedPolyCount: number;
  } {
    let portalCount = 0;
    for (let i = 0; i < this.polys.length; i++) {
      portalCount += this.polys[i].portals.length;
    }
    return {
      polyCount: this.polys.length,
      portalCount: portalCount >> 1,
      dynamicObstacleCount: this.dynamicCircles.length,
      penalizedPolyCount: this.penalizedPolyIds.length,
    };
  }
}

export function buildNavMesh(config: NavMeshBuildConfig): NavMesh {
  return new NavMesh(config);
}

// ============================================================================
// WINDOW BRIDGE FOR ARCANE ROYALE ENGINE (index.html)
// ============================================================================
export const NavMeshBridge = {
  NavMesh,
  buildNavMesh,
  createBotNavAgent,
  smoothPathFunnel,
};

if (typeof window !== 'undefined') {
  (window as unknown as { __AR_NAVMESH__?: typeof NavMeshBridge }).__AR_NAVMESH__ = NavMeshBridge;
  window.dispatchEvent(new CustomEvent('ar:navmesh-ready', { detail: NavMeshBridge }));
}
