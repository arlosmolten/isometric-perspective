// isometric-vision.js — cuts a hole in the fog for vision tiles,
// shaped by the tile's texture alpha. Overlay (roof) tiles always
// get a hole. Depth-sorted tiles get one only while a controlled
// token can see their test points (footprint centre and offset
// points along the wall for walls, anchor point for blocks),
// checked on every sight refresh.
// Install: save as scripts/isometric-vision.js, import
// registerIsometricVision in main.js, call it in init next to
// registerDynamicTileConfig(). Test as a player, not GM.
// Debug: window.__isometricVisionDebug(1) shows the hole outlines,
// (0) hides them, (2) logs which tiles got holes and why.

import {
  isometricModuleConfig,
  ISOMETRIC_VISION_CONFIG
} from "./consts.js";
import {
  getWallDimensions,
  getSpriteAnchorPoint,
  meshOutlineStagePolygons
} from "./utils.js";

// Module state: the mask layers (one per vision tile) and the
// last holes (for debug). A layer is { wrapper, mask }.
let maskLayers = [];
let debugGraphics = null;
let lastHoles = [];
let lastVerdicts = [];
let lastHoleSignature = null;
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

// Sight-refresh path: rebuilds only when the visible tile set or
// a hole polygon changed, so token movement does not redraw masks
// every frame. Polygon positions are part of the signature
// because a refresh can run before a tile mesh has its final
// isometric transform; the next sight refresh then corrects the
// hole instead of keeping the displaced one.
// () -> void
function refreshVisibilityGating() {
  if (!canvas.ready || !canvas.visibility) return;
  const entries = collectVisionEntries();
  const tileHoles = traceVisibleHoles(entries);
  if (holeSignature(entries, tileHoles) === lastHoleSignature) {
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
  applyVisionEntries(entries, tileHoles);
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
        facing: tileFacing(tile),
        ...(testPoints.length ? { testPoints } : {}),
        holes: 0,
      },
    };
  });
}

// Identifies the visible tiles and their hole positions, to
// detect sight-refresh changes.
// entries: { tile: Tile, visible: boolean }[],
// tileHoles: { polygons: Point[][] }[] -> string
function holeSignature(entries, tileHoles) {
  const visibleIds = entries
    .filter((entry) => entry.visible)
    .map((entry) => entry.tile.document.id)
    .join(",");
  const holePositions = tileHoles
    .flatMap((tileHole) => tileHole.polygons)
    .map((polygon) => polygon
      .map((point) => Math.round(point.x) + ":" + Math.round(point.y))
      .join(","))
    .join(";");
  return visibleIds + "|" + holePositions;
}

// Traces holes for the visible entries.
// entries: { tile: Tile, visible: boolean, verdict: object }[]
//   -> { entry: object, polygons: Point[][], fallback: string|null }[]
function traceVisibleHoles(entries) {
  return entries
    .filter((entry) => entry.visible)
    .map((entry) => ({ entry, ...meshOutlineStagePolygons(entry.tile.mesh) }));
}

// Redraws the mask chain from traced holes.
// entries: { tile: Tile, visible: boolean, verdict: object }[],
// tileHoles: traced holes, traced here when not supplied -> void
function applyVisionEntries(entries, tileHoles = traceVisibleHoles(entries)) {
  for (const { entry, polygons, fallback } of tileHoles) {
    entry.verdict.holes = polygons.length;
    if (fallback) entry.verdict.fallback = fallback;
  }
  lastHoles = tileHoles.flatMap((tileHole) => tileHole.polygons);
  lastVerdicts = entries.map((entry) => entry.verdict);
  lastHoleSignature = holeSignature(entries, tileHoles);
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
// with innerOutlinePadding of mask kept inside the hole edge.
// layer: { mask: PIXI.Graphics }, polygons: Point[][],
// innerOutlinePadding: number -> void
export function drawTileMask(layer, polygons, innerOutlinePadding = ISOMETRIC_VISION_CONFIG.innerOutlinePadding) {
  const mask = layer.mask;
  mask.clear();
  // The outer shape must fully contain every hole. Outline
  // points are stage-local, and the rotated stage puts parts
  // of the scene outside the plain scene rectangle, so the
  // rectangle is grown by the scene size in every direction.
  // A hole crossing the outer edge triangulates wrong and
  // only part of the tile is revealed.
  const margin = Math.max(canvas.dimensions.width, canvas.dimensions.height);
  mask.beginFill(0xffffff);
  mask.drawRect(
    -margin,
    -margin,
    canvas.dimensions.width + margin * 2,
    canvas.dimensions.height + margin * 2
  );
  for (const polygon of polygons) {
    mask.beginHole();
    mask.drawPolygon(polygon);
    mask.endHole();
  }
  mask.endFill();
  if (innerOutlinePadding > 0) {
    // A stroke is centred on the path, so twice the padding width
    // puts exactly innerOutlinePadding of mask back inside the hole.
    mask.lineStyle(innerOutlinePadding * 2, 0xffffff, 1);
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
function isVisionTile(tile) {
  if (!tile.mesh) return false;
  return isDepthSortedTile(tile) || isOverlayTile(tile);
}

// True when depth sorting is enabled for the tile.
// tile: Tile -> boolean
function isDepthSortedTile(tile) {
  return tile.document.getFlag(isometricModuleConfig.MODULE_ID, "isoTileAutoSortingEnabled") === true;
}

// True when the tile is a roof: elevated, with an overlay
// (occlusion) mode. Occlusion alone is not enough, because a
// depth-sorted wall can also have occlusion on so it fades for
// a token behind it; treating that wall as a roof gave it a
// fog hole everywhere, ignoring line of sight.
// tile: Tile -> boolean
function isOverlayTile(tile) {
  return typeof tile.mesh.occlusionMode === "number"
    && tile.mesh.occlusionMode !== 0
    && (tile.document.elevation ?? 0) > 0;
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
    point.visible = canvas.visibility.testVisibility(point, { tolerance: ISOMETRIC_VISION_CONFIG.visibilityTolerance }) === true;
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
      for (const fraction of ISOMETRIC_VISION_CONFIG.wallTestFractions) {
        const centrePoint = {
          x: startPoint.x + (endPoint.x - startPoint.x) * fraction,
          y: startPoint.y + (endPoint.y - startPoint.y) * fraction,
        };
        for (const side of [1, -1]) {
          points.push({
            x: centrePoint.x + normal.x * ISOMETRIC_VISION_CONFIG.wallTestSideOffset * side,
            y: centrePoint.y + normal.y * ISOMETRIC_VISION_CONFIG.wallTestSideOffset * side,
          });
        }
      }
      return points;
    }
  }
  return [getSpriteAnchorPoint(tile.mesh)];
}

// The tile's wall facing. Wall art is drawn facing south west
// by default, so a flipped texture faces south east. Returns
// null for blocks, which have no long base edge in their art
// outline and are tested at their anchor point instead.
// tile: Tile -> "south west"|"south east"|null
function tileFacing(tile) {
  if (!hasLongBaseEdge(tile)) return null;
  return isTileFlipped(tile) ? "south east" : "south west";
}

// True when the art outline is much longer than it is thick,
// which wall art is and block art is not.
// tile: Tile -> boolean
function hasLongBaseEdge(tile) {
  const { polygons } = meshOutlineStagePolygons(tile.mesh);
  const outlinePoints = polygons.flat();
  if (!outlinePoints.length) return false;
  const outlineWidth = Math.max(...outlinePoints.map((point) => point.x))
    - Math.min(...outlinePoints.map((point) => point.x));
  const outlineHeight = Math.max(...outlinePoints.map((point) => point.y))
    - Math.min(...outlinePoints.map((point) => point.y));
  return Math.max(outlineWidth, outlineHeight)
    >= 2 * Math.min(outlineWidth, outlineHeight);
}

// True when the tile art is mirrored, by flip or texture rotation.
// tile: Tile -> boolean
function isTileFlipped(tile) {
  return (tile.mesh.scale.x < 0) !== ((tile.mesh.texture?.rotate ?? 0) >= 8);
}

// The tile's fog holes, in stage-local coordinates. Falls back to
// the bounds rectangle when the texture cannot be traced.
// tile: Tile -> { polygons: Point[][], fallback: string|null }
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
  // One colour per hole polygon, so an outline can be matched to
  // the tile that produced it.
  const holeColours = [0xff0000, 0x00ffff, 0xff00ff, 0xffff00, 0x00ff00, 0xff8800];
  lastHoles.forEach((hole, holeIndex) => {
    const holeColour = holeColours[holeIndex % holeColours.length];
    debugGraphics.lineStyle(2, holeColour, 1);
    debugGraphics.beginFill(holeColour, 0.18);
    debugGraphics.drawPolygon(hole);
    debugGraphics.endFill();
  });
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