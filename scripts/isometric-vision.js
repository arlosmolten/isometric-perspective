import { isometricModuleConfig, DEFAULT_TILE_FACING } from "./consts.js";
import { getWallDimensions, getSpriteAnchorPoint } from "./utils.js";

// Alpha above this counts as solid art when tracing an outline.
const ALPHA_THRESHOLD = 32;
// Longest side, in pixels, when sampling a texture to trace it.
const SAMPLE_CAP = 256;
// Outline simplification tolerance, in sample pixels.
const SIMPLIFY_TOLERANCE = 1.0;
// Simplification tolerance cap, so the point cap cannot run away.
const MAX_SIMPLIFY_TOLERANCE = 12;
// Most points kept per traced outline.
const MAX_OUTLINE_POINTS = 96;
// Most separate outlines traced per texture.
const MAX_OUTLINE_LOOPS = 4;
// testVisibility tolerance, same value canTokenSeeWall uses.
const VISIBILITY_TOLERANCE = 2;
// Wall test points along the wall, as fractions of its length:
// centre, then 15% either side. Wide enough for a wall seen at
// a shallow angle down a corridor, narrow enough that a point
// does not peek around an intersecting wall at a corner.
const WALL_TEST_FRACTIONS = [0.5, 0.35, 0.65];
// How far each wall test point sits off the centre line, on both
// sides along the facing normal. The wall's own Foundry segment
// can sit on the centre line and block points exactly on it;
// offset points clear it whichever side the segment falls on.
const WALL_TEST_SIDE_OFFSET = 10;
// Pixels shaved off every fog hole edge, so no thin sliver of
// revealed fog shows past the art. Stage units, roughly document
// pixels. Zero disables the shrink.
const HOLE_SHRINK_PIXELS = 2;

// Neighbour offsets, clockwise from east, for the outline walk.
const TRACE_DIRECTIONS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

// PIXI GroupD8 axes: how a rotated texture's pixels map to the
// orientation the mesh displays (a flipped wall has rotate 12).
const GROUP_D8_UX = [1, 1, 0, -1, -1, -1, 0, 1, 1, 1, 0, -1, -1, -1, 0, 1];
const GROUP_D8_UY = [0, 1, 1, 1, 0, -1, -1, -1, 0, 1, 1, 1, 0, -1, -1, -1];
const GROUP_D8_VX = [0, -1, -1, -1, 0, 1, 1, 1, 0, 1, 1, 1, 0, -1, -1, -1];
const GROUP_D8_VY = [1, 1, 0, -1, -1, -1, 0, 1, -1, -1, 0, 1, 1, 1, 0, -1];

// Module state: the mask layers (one per vision tile) and the
// last holes (for debug). A layer is { wrapper, mask }.
let maskLayers = [];
let debugGraphics = null;
let lastHoles = [];
let lastVerdicts = [];
let lastVisibleSignature = null;
const outlineCache = new WeakMap();
const warned = new Set();

// Registers the refresh hooks. Isometric scenes only.
// () -> void
export function registerIsometricVision() {
  const isometric = game.settings.get(isometricModuleConfig.MODULE_ID, "worldIsometricFlag");
  if (!isometric) return;
  for (const hook of ["canvasReady", "refreshTile", "createTile", "updateTile", "deleteTile"]) {
    Hooks.on(hook, () => refreshIsometricVision());
  }
  for (const hook of ["sightRefresh", "controlToken"]) {
    Hooks.on(hook, () => refreshVisibilityGating());
  }
}

// Rebuilds the fog masks: one mask layer per visible vision tile,
// so overlapping tile outlines never share a mask shape.
// () -> void
function refreshIsometricVision() {
  if (!canvas.ready || !canvas.visibility) return;
  applyVisionEntries(collectVisionEntries());
}

// Sight-refresh path: rebuilds only when the visible tile set
// changed, so token movement does not redraw masks every frame.
// () -> void
function refreshVisibilityGating() {
  if (!canvas.ready || !canvas.visibility) return;
  const entries = collectVisionEntries();
  if (visibleSignature(entries) === lastVisibleSignature) {
    // Keep hole counts from the last full refresh; this path does
    // not retrace, so fresh verdicts would report zero holes.
    const previousById = new Map(lastVerdicts.map((verdict) => [verdict.id, verdict]));
    for (const entry of entries) {
      const previous = previousById.get(entry.verdict.id);
      if (previous) {
        entry.verdict.holes = previous.holes;
        if (previous.fallback) entry.verdict.fallback = previous.fallback;
      }
    }
    lastVerdicts = entries.map((entry) => entry.verdict);
    if (debugGraphics?.renderable) drawDebugOverlay();
    return;
  }
  applyVisionEntries(entries);
}

// Every vision tile with its visibility verdict for this client.
// () -> { tile: Tile, visible: boolean, verdict: object }[]
function collectVisionEntries() {
  return findVisionTiles().map((tile) => {
    const { visible, reason, testPoints } = tileVisibility(tile);
    return {
      tile,
      visible,
      verdict: {
        tile: tile.document.name,
        id: tile.document.id,
        visible,
        reason,
        ...(testPoints.length ? { testPoints } : {}),
        holes: 0,
      },
    };
  });
}

// Identifies the visible tile set, to detect sight-refresh changes.
// entries: { tile: Tile, visible: boolean }[] -> string
function visibleSignature(entries) {
  return entries.filter((entry) => entry.visible).map((entry) => entry.tile.document.id).join(",");
}

// Traces holes for the visible entries and redraws the mask chain.
// entries: { tile: Tile, visible: boolean, verdict: object }[] -> void
function applyVisionEntries(entries) {
  const visibleEntries = entries.filter((entry) => entry.visible);
  const tileHoles = visibleEntries.map((entry) => ({ entry, ...tileToStageHoles(entry.tile) }));
  for (const { entry, polygons, fallback } of tileHoles) {
    entry.verdict.holes = polygons.length;
    if (fallback) entry.verdict.fallback = fallback;
  }
  lastHoles = tileHoles.flatMap((tileHole) => tileHole.polygons);
  lastVerdicts = entries.map((entry) => entry.verdict);
  lastVisibleSignature = visibleSignature(entries);
  if (ensureMaskChain(tileHoles.length)) {
    tileHoles.forEach((tileHole, index) => drawTileMask(maskLayers[index], tileHole.polygons));
  }
  if (debugGraphics?.renderable) drawDebugOverlay();
}

// Keeps one mask layer per vision tile wrapped around the vision
// layer. Returns false when the vision layer cannot be wrapped.
// tileCount: number -> boolean
function ensureMaskChain(tileCount) {
  if (tileCount === 0) {
    teardownMaskChain();
    return true;
  }
  const innermost = maskLayers[maskLayers.length - 1]?.wrapper;
  if (maskLayers.length === tileCount && canvas.visibility.parent === innermost) {
    for (const layer of maskLayers) ensureMaskOnStage(layer);
    return true;
  }
  return buildMaskChain(tileCount);
}

// (Re)builds the wrapper chain around the vision layer.
// tileCount: number -> boolean
function buildMaskChain(tileCount) {
  const group = chainGroup();
  if (!group) return false;
  const index = group.getChildIndex(chainRoot());
  teardownMaskChain();
  maskLayers = Array.from({ length: tileCount }, createMaskLayer);
  for (let i = 0; i < maskLayers.length - 1; i++) {
    maskLayers[i].wrapper.addChild(maskLayers[i + 1].wrapper);
  }
  group.addChildAt(maskLayers[0].wrapper, index);
  maskLayers[maskLayers.length - 1].wrapper.addChild(canvas.visibility);
  for (const layer of maskLayers) ensureMaskOnStage(layer);
  return true;
}

// Removes the wrapper chain, restoring the vision layer to its group.
// () -> void
function teardownMaskChain() {
  if (maskLayers.length === 0) return;
  const innermost = maskLayers[maskLayers.length - 1].wrapper;
  if (canvas.visibility.parent === innermost) {
    const group = maskLayers[0].wrapper.parent;
    const index = group ? group.getChildIndex(maskLayers[0].wrapper) : -1;
    innermost.removeChild(canvas.visibility);
    if (group) group.addChildAt(canvas.visibility, index);
  }
  for (const layer of maskLayers) {
    layer.wrapper.parent?.removeChild(layer.wrapper);
    layer.wrapper.destroy({ children: false });
    layer.mask.parent?.removeChild(layer.mask);
    layer.mask.destroy();
  }
  maskLayers = [];
}

// The object in the vision layer's slot: our outermost wrapper,
// or the vision layer itself when unwrapped.
// () -> PIXI.Container
function chainRoot() {
  const innermost = maskLayers[maskLayers.length - 1]?.wrapper;
  if (innermost && canvas.visibility.parent === innermost) return maskLayers[0].wrapper;
  return canvas.visibility;
}

// The vision layer's parent group, or null when it cannot be wrapped.
// () -> PIXI.Container|null
function chainGroup() {
  const root = chainRoot();
  const group = root.parent;
  if (!group) {
    warnOnce("vision layer is not parented yet; leaving it alone");
    return null;
  }
  if (root === canvas.visibility && group.isIsometricVisionWrapper) {
    warnOnce("vision layer is already wrapped by another copy; leaving it alone");
    return null;
  }
  return group;
}

// One mask layer: a plain wrapper plus its mask graphics. The mask
// sits on the wrapper; on the filtered vision layer it cuts nothing.
// () -> { wrapper: PIXI.Container, mask: PIXI.Graphics }
function createMaskLayer() {
  const wrapper = new PIXI.Container();
  wrapper.isIsometricVisionWrapper = true;
  const mask = new PIXI.Graphics();
  mask.renderable = false;
  wrapper.mask = mask;
  return { wrapper, mask };
}

// Keeps a layer's mask graphics on the stage, hidden.
// layer: { mask: PIXI.Graphics } -> void
function ensureMaskOnStage(layer) {
  if (layer.mask.parent !== canvas.stage) canvas.stage.addChild(layer.mask);
}

// Draws one tile's mask: scene rectangle minus the tile's outlines,
// shrunk by shrinkPixels so the hole edge sits inside the art.
// layer: { mask: PIXI.Graphics }, polygons: Point[][], shrinkPixels: number -> void
export function drawTileMask(layer, polygons, shrinkPixels = HOLE_SHRINK_PIXELS) {
  const mask = layer.mask;
  mask.clear();
  mask.beginFill(0xffffff);
  mask.drawRect(0, 0, canvas.dimensions.width, canvas.dimensions.height);
  for (const polygon of polygons) {
    mask.beginHole();
    mask.drawPolygon(polygon);
    mask.endHole();
  }
  mask.endFill();
  if (shrinkPixels > 0) {
    // A stroke is centred on the path, so twice the shrink width
    // puts exactly shrinkPixels of mask back inside the hole.
    mask.lineStyle(shrinkPixels * 2, 0xffffff, 1);
    for (const polygon of polygons) mask.drawPolygon(polygon);
    mask.lineStyle(0);
  }
}

// The tiles that get a fog hole: depth-sorted or overlay tiles.
// () -> Tile[]
function findVisionTiles() {
  return canvas.tiles.placeables.filter(isVisionTile);
}

// True when the tile is depth-sorted or has an overlay mode.
// tile: Tile -> boolean
export function isVisionTile(tile) {
  if (!tile.mesh) return false;
  return isDepthSortedTile(tile) || isOverlayTile(tile);
}

// True when depth sorting is enabled for the tile.
// tile: Tile -> boolean
function isDepthSortedTile(tile) {
  return tile.document.getFlag(isometricModuleConfig.MODULE_ID, "isoTileAutoSortingEnabled") === true;
}

// True when the tile has an overlay (occlusion) mode: a roof.
// tile: Tile -> boolean
function isOverlayTile(tile) {
  return typeof tile.mesh.occlusionMode === "number" && tile.mesh.occlusionMode !== 0;
}

// Whether the tile gets a fog hole for this client right now.
// Roofs always do; other tiles need a controlled token to see
// one of their test points. testVisibility is the union of
// controlled tokens, so any one of them seeing a point is enough.
// tile: Tile -> { visible: boolean, reason: string, testPoints: Point[] }
function tileVisibility(tile) {
  if (isOverlayTile(tile)) {
    return { visible: true, reason: "overlay tile, always visible", testPoints: [] };
  }
  if (controlledTokenCount() === 0) {
    return { visible: false, reason: "no controlled token", testPoints: [] };
  }
  const testPoints = tileTestPoints(tile);
  if (typeof canvas.visibility.testVisibility !== "function") {
    return { visible: true, reason: "testVisibility unavailable, shown", testPoints };
  }
  for (const point of testPoints) {
    point.visible = canvas.visibility.testVisibility(point, { tolerance: VISIBILITY_TOLERANCE }) === true;
  }
  const visible = testPoints.some((point) => point.visible);
  return { visible, reason: visible ? "test point visible" : "test point not visible", testPoints };
}

// How many tokens this client currently controls.
// () -> number
function controlledTokenCount() {
  return canvas.tokens?.controlled?.length ?? 0;
}

// The points tested for line of sight: footprint centre and
// offset points along the wall for wall tiles, anchor point for
// blocks. Any one visible point is enough. Document coordinates.
// Wall points sit along the startPoint-endPoint centre line
// through anchorPoint, offset to both sides of it, not on the
// baseline footprint edge, which sits half a footprint depth
// away from the art base.
// tile: Tile -> Point[]
function tileTestPoints(tile) {
  const facing = tileFacing(tile);
  if (facing) {
    const wallDimensions = getWallDimensions(tile.mesh, facing);
    if (wallDimensions) {
      const { startPoint, endPoint, normal } = wallDimensions;
      const points = [];
      for (const fraction of WALL_TEST_FRACTIONS) {
        const centrePoint = {
          x: startPoint.x + (endPoint.x - startPoint.x) * fraction,
          y: startPoint.y + (endPoint.y - startPoint.y) * fraction,
        };
        for (const side of [1, -1]) {
          points.push({
            x: centrePoint.x + normal.x * WALL_TEST_SIDE_OFFSET * side,
            y: centrePoint.y + normal.y * WALL_TEST_SIDE_OFFSET * side,
          });
        }
      }
      return points;
    }
  }
  return [getSpriteAnchorPoint(tile.mesh)];
}

// The tile's wall facing, flip applied, or null for blocks.
// Mirrors SortableSprite.isFacing in autosorting.js.
// tile: Tile -> "south west"|"south east"|null
function tileFacing(tile) {
  const facingConfig = tile.document.getFlag(isometricModuleConfig.MODULE_ID, "tileFacing")
    ?? DEFAULT_TILE_FACING;
  if (facingConfig !== "south west" && facingConfig !== "south east") return null;
  if (!isTileFlipped(tile)) return facingConfig;
  return facingConfig === "south west" ? "south east" : "south west";
}

// True when the tile art is mirrored, by flip or texture rotation.
// tile: Tile -> boolean
function isTileFlipped(tile) {
  return (tile.mesh.scale.x < 0) !== ((tile.mesh.texture?.rotate ?? 0) >= 8);
}

// The tile's fog holes, in stage-local coordinates. Falls back to
// the bounds rectangle when the texture cannot be traced.
// tile: Tile -> { polygons: Point[][], fallback: string|null }
function tileToStageHoles(tile) {
  const outline = traceTextureOutline(tile.mesh.texture);
  if (!outline.loops) return { polygons: [boundsToStagePolygon(tile.mesh)], fallback: outline.reason };
  const anchor = tile.mesh.anchor ?? { x: 0.5, y: 0.5 };
  const polygons = outline.loops.map((loop) => loop.map((point) => {
    const local = new PIXI.Point(point.x - anchor.x * outline.width, point.y - anchor.y * outline.height);
    return canvas.stage.toLocal(tile.mesh.toGlobal(local));
  }));
  return { polygons, fallback: null };
}

// The mesh's world bounds as one stage-local polygon (the fallback hole).
// mesh: PIXI.Sprite -> Point[]
function boundsToStagePolygon(mesh) {
  const bounds = mesh.getBounds();
  const corners = [
    new PIXI.Point(bounds.x, bounds.y),
    new PIXI.Point(bounds.x + bounds.width, bounds.y),
    new PIXI.Point(bounds.x + bounds.width, bounds.y + bounds.height),
    new PIXI.Point(bounds.x, bounds.y + bounds.height),
  ];
  return corners.map((corner) => canvas.stage.toLocal(corner));
}

// Traces a texture's solid outline, in displayed-frame pixels.
// texture: PIXI.Texture -> { loops: Point[][]|null, width: number, height: number, reason: string|null }
export function traceTextureOutline(texture) {
  const fail = (reason) => ({ loops: null, width: 0, height: 0, reason });
  if (!texture?.baseTexture) return fail("no baseTexture");
  if (texture.trim) return fail("trimmed texture");
  const baseTexture = texture.baseTexture;
  const cached = outlineCache.get(texture);
  if (cached && cached.baseWidth === baseTexture.width && cached.baseHeight === baseTexture.height) {
    return { loops: cached.loops, width: cached.width, height: cached.height, reason: null };
  }
  const read = readTextureAlpha(texture);
  if (!read.alpha) return fail(read.reason);
  const oriented = orientAlphaGrid(read.alpha, read.width, read.height, texture.rotate);
  if (!oriented) return fail("unsupported texture rotation " + texture.rotate);
  const traced = traceAlphaOutline(oriented.alpha, oriented.width, oriented.height);
  if (traced.length === 0) return fail("no opaque pixels");
  const swaps = texture.rotate ? GROUP_D8_UX[texture.rotate] === 0 : false;
  const width = swaps ? texture.frame.height : texture.frame.width;
  const height = swaps ? texture.frame.width : texture.frame.height;
  const scaleX = width / oriented.width;
  const scaleY = height / oriented.height;
  const loops = traced.map((loop) => simplifyLoop(loop).map((point) => new PIXI.Point(point.x * scaleX, point.y * scaleY)));
  outlineCache.set(texture, { loops, width, height, baseWidth: baseTexture.width, baseHeight: baseTexture.height });
  return { loops, width, height, reason: null };
}

// Reads a texture's alpha channel into a sampled grid.
// texture: PIXI.Texture -> { alpha: Uint8Array|null, width: number, height: number, reason: string|null }
function readTextureAlpha(texture) {
  const fail = (reason) => ({ alpha: null, width: 0, height: 0, reason });
  try {
    const source = texture.baseTexture.resource?.source;
    if (!source || source.complete === false) return fail("image not loaded");
    const frame = texture.frame;
    const scale = Math.min(1, SAMPLE_CAP / Math.max(frame.width, frame.height));
    const width = Math.max(1, Math.round(frame.width * scale));
    const height = Math.max(1, Math.round(frame.height * scale));
    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = width;
    sampleCanvas.height = height;
    const context = sampleCanvas.getContext("2d");
    if (!context) return fail("no 2d canvas");
    context.drawImage(source, frame.x, frame.y, frame.width, frame.height, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    const alpha = new Uint8Array(width * height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4 + 3];
    return { alpha, width, height, reason: null };
  } catch (e) {
    return fail("pixel read failed");
  }
}

// Re-orients a sampled alpha grid into displayed orientation.
// alpha: Uint8Array, width/height/rotate: number -> { alpha, width, height }|null
export function orientAlphaGrid(alpha, width, height, rotate) {
  if (!rotate) return { alpha, width, height };
  if (!Number.isInteger(rotate) || rotate < 0 || rotate > 15 || rotate % 2 !== 0) return null;
  const uX = GROUP_D8_UX[rotate], uY = GROUP_D8_UY[rotate];
  const vX = GROUP_D8_VX[rotate], vY = GROUP_D8_VY[rotate];
  const swaps = uX === 0;
  const outWidth = swaps ? height : width;
  const outHeight = swaps ? width : height;
  const offsetX = (uX < 0 ? outWidth - 1 : 0) + (vX < 0 ? outHeight - 1 : 0);
  const offsetY = (uY < 0 ? outWidth - 1 : 0) + (vY < 0 ? outHeight - 1 : 0);
  const out = new Uint8Array(outWidth * outHeight);
  for (let v = 0; v < outHeight; v++) {
    for (let u = 0; u < outWidth; u++) {
      const x = u * uX + v * vX + offsetX;
      const y = u * uY + v * vY + offsetY;
      out[v * outWidth + u] = alpha[y * width + x];
    }
  }
  return { alpha: out, width: outWidth, height: outHeight };
}

// Traces the outer outline of each solid region in an alpha grid.
// alpha: Uint8Array, width/height: number -> Point[][]
export function traceAlphaOutline(alpha, width, height) {
  const grid = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) grid[i] = alpha[i] > ALPHA_THRESHOLD ? 1 : 0;
  const done = new Uint8Array(width * height);
  const loops = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!grid[y * width + x] || done[y * width + x]) continue;
      if (!isBoundaryPixel(grid, width, height, x, y)) continue;
      const loop = traceOneBoundaryLoop(grid, width, height, x, y);
      markComponentDone(grid, width, height, x, y, done);
      if (loop.length >= 3) loops.push(loop);
      if (loops.length >= MAX_OUTLINE_LOOPS) return loops;
    }
  }
  return loops;
}

// True when a solid pixel touches background or the image edge.
// grid: Uint8Array, width/height/x/y: number -> boolean
function isBoundaryPixel(grid, width, height, x, y) {
  for (const [dx, dy] of TRACE_DIRECTIONS) {
    const nx = x + dx;
    const ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height || !grid[ny * width + nx]) return true;
  }
  return false;
}

// Walks one solid region's boundary, clockwise (Moore neighbours).
// grid: Uint8Array, width/height/startX/startY: number -> Point[]
function traceOneBoundaryLoop(grid, width, height, startX, startY) {
  const loop = [{ x: startX, y: startY }];
  let x = startX;
  let y = startY;
  let backDirection = 4; // entered the start pixel from the west
  let firstNext = null;
  const maxSteps = width * height * 4 + 100; // safety cap, the walk closes long before this
  for (let step = 0; step < maxSteps; step++) {
    const found = nextBoundaryPixel(grid, width, height, x, y, backDirection);
    if (!found) break;
    if (x === startX && y === startY && firstNext && found.x === firstNext.x && found.y === firstNext.y) break;
    if (x === startX && y === startY && !firstNext) firstNext = found;
    loop.push(found);
    backDirection = (found.direction + 4) % 8;
    x = found.x;
    y = found.y;
  }
  if (loop.length > 1 && loop[loop.length - 1].x === startX && loop[loop.length - 1].y === startY) loop.pop();
  return loop;
}

// The next solid neighbour, scanning clockwise from the backtrack.
// grid: Uint8Array, width/height/x/y/backDirection: number -> { x, y, direction }|null
function nextBoundaryPixel(grid, width, height, x, y, backDirection) {
  for (let i = 1; i <= 8; i++) {
    const direction = (backDirection + i) % 8;
    const nx = x + TRACE_DIRECTIONS[direction][0];
    const ny = y + TRACE_DIRECTIONS[direction][1];
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (!grid[ny * width + nx]) continue;
    return { x: nx, y: ny, direction };
  }
  return null;
}

// Marks a whole solid region as done (flood fill), so it traces once.
// grid/done: Uint8Array, width/height/startX/startY: number -> void
function markComponentDone(grid, width, height, startX, startY, done) {
  const stack = [[startX, startY]];
  done[startY * width + startX] = 1;
  while (stack.length) {
    const [x, y] = stack.pop();
    for (const [dx, dy] of TRACE_DIRECTIONS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const index = ny * width + nx;
      if (!grid[index] || done[index]) continue;
      done[index] = 1;
      stack.push([nx, ny]);
    }
  }
}

// Simplifies a closed outline loop, capping its point count.
// loop: Point[] -> Point[]
export function simplifyLoop(loop) {
  if (loop.length <= 2) return loop.slice();
  const closed = loop.concat([loop[0]]);
  let tolerance = SIMPLIFY_TOLERANCE;
  let simplified = fitCurve(closed, tolerance);
  while (simplified.length > MAX_OUTLINE_POINTS && tolerance < MAX_SIMPLIFY_TOLERANCE) {
    tolerance *= 2;
    simplified = fitCurve(closed, tolerance);
  }
  simplified.pop();
  return simplified;
}

// Douglas-Peucker: keeps the points that hold the line's shape.
// points: Point[], tolerance: number -> Point[]

// based on the Ramer–Douglas–Peucker algorithm : https://en.wikipedia.org/wiki/Ramer%E2%80%93Douglas%E2%80%93Peucker_algorithm
// serve to approximate a vector shape to match the contour of something as accurately as possible using the least amount of points possible.

function fitCurve(points, tolerance) {
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let maxDistance = 0;
    let maxIndex = -1;
    for (let i = a + 1; i < b; i++) {
      const distance = pointToSegmentDistance(points[i], points[a], points[b]);
      if (distance > maxDistance) { maxDistance = distance; maxIndex = i; }
    }
    if (maxDistance > tolerance && maxIndex > 0) {
      keep[maxIndex] = 1;
      stack.push([a, maxIndex], [maxIndex, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// Distance from a point to the closest point on a segment.
// point/segStart/segEnd: Point -> number
function pointToSegmentDistance(point, segStart, segEnd) {
  const dx = segEnd.x - segStart.x;
  const dy = segEnd.y - segStart.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(point.x - segStart.x, point.y - segStart.y);
  let t = ((point.x - segStart.x) * dx + (point.y - segStart.y) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(point.x - (segStart.x + t * dx), point.y - (segStart.y + t * dy));
}

// Logs a warning the first time each message is seen.
// message: string -> void
function warnOnce(message) {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn("IsometricVision: " + message);
}

// Redraws the debug overlay: red outlines around every hole, plus
// a dot per test point, green when that point tested visible and
// yellow when it did not. Outlines only — a filled sheet would
// break where holes overlap.
// () -> void
function drawDebugOverlay() {
  if (!canvas.dimensions) return;
  if (!debugGraphics || debugGraphics.destroyed) {
    debugGraphics = new PIXI.Graphics();
    debugGraphics.eventMode = "none";
  }
  if (debugGraphics.parent !== canvas.stage) canvas.stage.addChild(debugGraphics);
  debugGraphics.clear();
  debugGraphics.lineStyle(2, 0xff0000, 1);
  for (const hole of lastHoles) debugGraphics.drawPolygon(hole);
  debugGraphics.lineStyle(0);
  for (const verdict of lastVerdicts) {
    for (const point of verdict.testPoints ?? []) {
      debugGraphics.beginFill(point.visible ? 0x00ff00 : 0xffff00, 1);
      debugGraphics.drawCircle(point.x, point.y, 6);
      debugGraphics.endFill();
    }
  }
}

// Debug handle: 1 shows the hole outlines, 0 hides, 2 logs verdicts.
window.__isometricVisionDebug = (mode) => {
  if (mode === 1) {
    refreshIsometricVision();
    drawDebugOverlay();
    debugGraphics.renderable = true;
    console.log("IsometricVision: debug overlay visible — red hole outlines. Mode 0 hides it.");
  } else if (mode === 0) {
    if (debugGraphics) debugGraphics.renderable = false;
  } else if (mode === 2) {
    console.log(`IsometricVision: mask layers = ${maskLayers.length}, holes = ${lastHoles.length}`, lastVerdicts);
  }
};