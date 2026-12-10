import {
  isometricModuleConfig,
  OCCLUSION_ELEVATION_OFFSET
} from "./consts.js";
import {
  toggleAnchorAxis,
  getMeshGeometry,
  meshOutlineStagePolygons,
  pointInPolygon
} from "./utils.js";
import { applyIsometricTransformation } from "./transform.js";

export function isoDepthSortTileMixin(Base) {
  return class DepthSortTile extends Base {

    // used to be in refreshState but caused too many updates and desync , see https://foundryvtt.com/api/v14/classes/foundry.canvas.interaction.RenderFlags.html
    applyRenderFlags(flags) {
      super.applyRenderFlags(flags);
      if (!this.mesh) return;
      applyIsometricTransformation(this, this.isSceneIsometric);
      if (this.isTileSortable) applyDepthSort();
    }

    _refreshState() {
      super._refreshState();
      if (!this.mesh) return;

      this.mesh.sortLayer = this.isTileSortable
        ? foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TOKENS
        : foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TILES;

      if (this.document.getFlag(isometricModuleConfig.MODULE_ID, "isoOffsetGizmoEnabled") === true) {
        toggleAnchorAxis(this.document, true);
      }
    }

    get isTileSortable() {
      return (this.document.getFlag(isometricModuleConfig.MODULE_ID, "isoTileAutoSortingEnabled") || false);
    }

    get isSceneIsometric() {
      return (this.scene.getFlag(isometricModuleConfig.MODULE_ID, "isometricEnabled"));
    }

  };
}

export function isoDepthSortTokenMixin(Base) {
  return class DepthSortPlaceable extends Base {

    applyRenderFlags(flags) {
      super.applyRenderFlags(flags);
      if (!this.mesh) return;
      applyDepthSort();
    }

    _onAnimationUpdate(changed, context) {
      super._onAnimationUpdate(changed, context);
      if (!this.mesh) return;
      if (changed.x || changed.y) {
        applyDepthSort();
      }
    }

  };
}

export function applyDepthSort() {
  const sortList = sortPlaceableByPosition();
  sortList.reverse();

  const anyTokenControlled = canvas.tokens.controlled.length > 0;
  for (let index = 0; index < sortList.length; index++) {
    const currentSprite = sortList[index].object;
    currentSprite.mesh.sort = index;
    currentSprite.document.sort = index;
    if (currentSprite.mesh) {
      // Keeping tile sort order uniform while a token is controlled
      // lets occlusion trigger without visual glitches.
      currentSprite.mesh.elevation = anyTokenControlled
        ? currentSprite.document.elevation + OCCLUSION_ELEVATION_OFFSET
        : currentSprite.document.elevation;
    }
  }

  canvas.primary.sortDirty = true;
}

// Sorts the sortable layer back to front. Tile-tile and
// token-token sort by iso depth of footprint centre. A token
// near a tile is ruled locally against that tile's art outline:
// centre inside the outline is behind; centre outside compares
// depth against the outline point nearest the token, so a long
// wall's far end cannot rule a token at its near end. Centre
// depth, not anchor depth: a large tile's footprint bottom
// point sits far southwest of its art, so anchor depth ruled
// tokens in front of the rock as behind it.
// () -> sprite[]
export function sortPlaceableByPosition() {
  const placeableMeshLayer =
    foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TOKENS;
  const sortableSprites = canvas.primary.children
    .filter((sprite) => sprite.sortLayer === placeableMeshLayer)
    .map((sprite) => Object.assign({}, sprite));

  const sortableBySprite = new Map(
    sortableSprites.map((sprite) => [sprite, new SortableSprite(sprite)])
  );

  sortableSprites.sort((sprite, sibling) => {
    const currentSprite = sortableBySprite.get(sprite);
    const currentSibling = sortableBySprite.get(sibling);
    return currentSprite.sortByDepth(currentSibling);
  });

  return orderByConstraints(sortableSprites, sortableBySprite);
}

// Orders sprites by minimizing violated pairwise rulings.
// Hard constraints cannot all hold at an intersection: token
// behind one wall, in front of the next, walls depth-ordered
// the other way is a cycle, and any total order breaks one
// ruling. So rulings are weighted wishes, not constraints:
// token-against-tile wishes weigh most, tile-tile depth wishes
// weigh by how much the tiles overlap on screen, and the order
// starts at depth order and improves by adjacent swaps while
// any swap reduces the total violated weight. The paradox
// becomes a choice of which ruling is cheapest to break, and
// that choice is made by weight, not by graph accident.
// sprites: sprite[], sortableBySprite: Map -> sprite[]
function orderByConstraints(sprites, sortableBySprite) {
  const screenBounds = (bounds) => {
    if (!bounds) return null;
    const corners = [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ].map((corner) => canvas.stage.toGlobal(new PIXI.Point(corner.x, corner.y)));
    return polygonBounds(corners);
  };
  const overlapArea = (firstSprite, secondSprite) => {
    const firstBounds = screenBounds(firstSprite.outlineBounds);
    const secondBounds = screenBounds(secondSprite.outlineBounds);
    if (!firstBounds || !secondBounds) return 0;
    const overlapWidth = Math.min(firstBounds.maxX, secondBounds.maxX)
      - Math.max(firstBounds.minX, secondBounds.minX);
    const overlapHeight = Math.min(firstBounds.maxY, secondBounds.maxY)
      - Math.max(firstBounds.minY, secondBounds.minY);
    return Math.max(0, overlapWidth) * Math.max(0, overlapHeight);
  };

  // wishes: Map sprite -> Map sprite -> weight for "key sprite
  // comes before value sprite" in front-to-back order.
  const wishes = new Map(sprites.map((sprite) => [sprite, new Map()]));
  const addWish = (earlierSprite, laterSprite, weight) => {
    const earlierWishes = wishes.get(earlierSprite);
    earlierWishes.set(laterSprite, (earlierWishes.get(laterSprite) ?? 0) + weight);
  };
  for (let index = 0; index < sprites.length; index++) {
    for (let siblingIndex = index + 1; siblingIndex < sprites.length; siblingIndex++) {
      const sprite = sprites[index];
      const sibling = sprites[siblingIndex];
      const currentSprite = sortableBySprite.get(sprite);
      const currentSibling = sortableBySprite.get(sibling);
      const containmentOrder = currentSprite.sortByOutlineContainment(currentSibling);
      if (containmentOrder !== 0) {
        const earlierSprite = containmentOrder < 0 ? sprite : sibling;
        const laterSprite = containmentOrder < 0 ? sibling : sprite;
        addWish(earlierSprite, laterSprite, 10000);
      } else {
        const depthOrder = currentSprite.sortByDepth(currentSibling);
        if (depthOrder === 0) continue;
        const earlierSprite = depthOrder < 0 ? sprite : sibling;
        const laterSprite = depthOrder < 0 ? sibling : sprite;
        addWish(earlierSprite, laterSprite,
          1 + overlapArea(currentSprite, currentSibling) / 10);
      }
    }
  }

  const violatedWeight = (orderedSprites) => {
    const position = new Map(
      orderedSprites.map((sprite, index) => [sprite, index])
    );
    let total = 0;
    for (const [earlierSprite, earlierWishes] of wishes) {
      for (const [laterSprite, weight] of earlierWishes) {
        if (position.get(earlierSprite) > position.get(laterSprite)) {
          total += weight;
        }
      }
    }
    return total;
  };

  // Improvement by insertion moves, not adjacent swaps: a token
  // that must cross two tiles to satisfy its ruling cannot get
  // there by adjacent swaps, because the first swap alone only
  // breaks a depth wish and scores worse. Moving one sprite to
  // a new position in one step crosses that valley.
  let orderedSprites = [...sprites];
  let currentWeight = violatedWeight(orderedSprites);
  let improved = true;
  while (improved) {
    improved = false;
    for (let index = 0; index < orderedSprites.length; index++) {
      for (let targetIndex = 0; targetIndex < orderedSprites.length; targetIndex++) {
        if (targetIndex === index) continue;
        const movedSprites = [...orderedSprites];
        const [movedSprite] = movedSprites.splice(index, 1);
        movedSprites.splice(targetIndex, 0, movedSprite);
        const movedWeight = violatedWeight(movedSprites);
        if (movedWeight < currentWeight) {
          orderedSprites = movedSprites;
          currentWeight = movedWeight;
          improved = true;
        }
      }
    }
  }
  return orderedSprites;
}

export function wrapTileTestOcclusion() {
  const PrimarySpriteMesh = foundry.canvas.primary.PrimarySpriteMesh;
  const originalTestOcclusion = PrimarySpriteMesh.prototype.testOcclusion;

  PrimarySpriteMesh.prototype.testOcclusion = function (token, options) {
    const tileDocument = this.object?.document;
    const isSortableTile =
      tileDocument instanceof CONFIG.Tile.documentClass &&
      this.occlusionMode !== 0 &&
      tileDocument.getFlag(
        isometricModuleConfig.MODULE_ID,
        "isoTileAutoSortingEnabled",
      );

    if (!isSortableTile) {
      return originalTestOcclusion.call(this, token, options);
    }
    // Occlusion only triggers for a controlled token sorted behind
    // the tile.
    if (!token.controlled || !token.mesh) return false;
    if (token.mesh.sort >= this.sort) return false;
    return originalTestOcclusion.call(this, token, options);
  };
}

// The sorting facts about one placeable, gathered once per sort so
// comparisons do not repeat document and geometry lookups.
export class SortableSprite {
  constructor(placeable) {
    if (!placeable) {
      this.isNull = true;
      return;
    }
    this.mesh = placeable.object.mesh;
    this.id = placeable.object.document.id;
    this.type = placeable.object.document.documentName;
    this.name = placeable.object.document.name || "no name";
    this.elevation = placeable.object.document.elevation ?? 0;
    this.footprintCentre = getMeshGeometry(this.mesh).centerPoint;
    this.isoDepth = (this.footprintCentre.y - this.footprintCentre.x) * 0.5;
    // Tiles carry their art outline for containment tests; tokens
    // carry their footprint diamond in stage coordinates, the
    // same space the outline polygons are in.
    this.outlinePolygons = this.isTile()
      ? meshOutlineStagePolygons(this.mesh).polygons
      : null;
    this.outlineBounds = this.isTile()
      ? polygonBounds(this.outlinePolygons.flat())
      : null;
    this.stageFootprint = this.isToken()
      ? this.footprintToStage()
      : null;
  }

  isTile() {
    return this.type === "Tile";
  }

  isToken() {
    return this.type === "Token";
  }

  isNotNull() {
    return !this.isNull;
  }

  // The token footprint in stage coordinates: bounds for the
  // near test, centre for the containment test.
  // () -> { centre: Point, bounds: object }
  footprintToStage() {
    const footprint = getMeshGeometry(this.mesh);
    const toStage = (point) => {
      if (!this.mesh.parent) return point;
      const globalPoint = this.mesh.parent.toGlobal(
        new PIXI.Point(point.x, point.y)
      );
      return canvas.stage.toLocal(globalPoint);
    };
    return {
      centre: toStage(footprint.centerPoint),
      bounds: polygonBounds(footprint.points.map(toStage)),
    };
  }

  // True when this tile's art outline contains the token's
  // footprint centre. A token elevated above the tile is on
  // top of it, not behind it.
  // tokenSprite: SortableSprite -> boolean
  containsToken(tokenSprite) {
    if (tokenSprite.elevation > this.elevation) return false;
    return this.outlinePolygons.some(
      (polygon) => pointInPolygon(tokenSprite.stageFootprint.centre, polygon)
    );
  }

  // Depth order by iso depth, with a total-order tiebreak so equal
  // depths cannot flicker between sorts.
  // sibling: SortableSprite -> number
  sortByDepth(sibling) {
    const depthDifference = sibling.isoDepth - this.isoDepth;
    if (depthDifference !== 0) return depthDifference;
    if (this.isTile() && sibling.isToken()) return 1;
    if (this.isToken() && sibling.isTile()) return -1;
    return this.id < sibling.id ? 1 : -1;
  }

  // Outline containment order for token-against-tile pairs. A
  // contained token sorts behind its tile; a token no outline
  // contains sorts in front of the tile. Other pairs keep the
  // depth order from the first pass. The list is reversed before
  // sort values are assigned, so behind means earlier here.
  // sibling: SortableSprite -> number
  sortByOutlineContainment(sibling) {
    if (this.isTile() && sibling.isToken() && this.isNearToken(sibling)) {
      return this.tokenOrder(sibling);
    }
    if (this.isToken() && sibling.isTile() && sibling.isNearToken(this)) {
      return -sibling.tokenOrder(this);
    }
    return 0;
  }

  // Order of a nearby token against this tile, from this tile's
  // side: -1 token behind, 1 token in front. Behind when the
  // footprint centre is inside the outline, or on the inner
  // side of the nearest base edge. Side of the base edge, not
  // depth: in front of a south-east wall is east, where depth
  // decreases, so a depth comparison inverts on that facing.
  // tokenSprite: SortableSprite -> number
  tokenOrder(tokenSprite) {
    if (tokenSprite.elevation > this.elevation) return 1;
    // No containment override: a tall wall's art band covers the
    // footprint centre of a token standing in front of it, in
    // stage coordinates, so centre-inside-outline ruled front
    // tokens as behind and forced the tile past its neighbours.
    // The base edge side is the physical test.
    const centre = tokenSprite.stageFootprint.centre;
    const nearestBase = nearestBaseSegment(this.outlinePolygons, centre);
    // No axis-aligned base edge (a block outline): depth decides.
    if (!nearestBase) return tokenSprite.isoDepth < this.isoDepth ? -1 : 1;
    const centreFromBase = {
      x: centre.x - nearestBase.point.x,
      y: centre.y - nearestBase.point.y,
    };
    const outwardSide = centreFromBase.x * nearestBase.outwardVector.x
      + centreFromBase.y * nearestBase.outwardVector.y;
    return outwardSide > 0 ? 1 : -1;
  }

  // True when the token centre is inside this tile's outline or
  // within a short distance of it. Distance to the outline
  // itself, not bounds overlap: a generous bounds margin ruled
  // the token against distant walls it never overlaps on
  // screen, and those rulings forced tiles past their depth
  // neighbours at intersections. A token nowhere near a tile
  // gets no ruling against it; depth decides.
  // tokenSprite: SortableSprite -> boolean
  isNearToken(tokenSprite) {
    const nearDistance = 120;
    const centre = tokenSprite.stageFootprint.centre;
    return this.outlinePolygons.some((polygon) => {
      if (pointInPolygon(centre, polygon)) return true;
      for (let index = 0, previousIndex = polygon.length - 1;
        index < polygon.length;
        previousIndex = index++) {
        if (pointToSegmentDistance(centre, polygon[previousIndex], polygon[index])
          <= nearDistance) return true;
      }
      return false;
    });
  }
}

// Axis-aligned bounds of a point list.
// points: Point[] -> { minX, maxX, minY, maxY }
function polygonBounds(points) {
  const bounds = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
  };
  for (const point of points) {
    bounds.minX = Math.min(bounds.minX, point.x);
    bounds.maxX = Math.max(bounds.maxX, point.x);
    bounds.minY = Math.min(bounds.minY, point.y);
    bounds.maxY = Math.max(bounds.maxY, point.y);
  }
  return bounds;
}

// The outline base edge nearest a given point, with the nearest
// point on it and its outward direction:
// the edges on the south side of the outline, where depth is
// greater than at its centre. The whole outline is the wrong
// reference, because near one half of a wall the nearest
// outline point sits on the top edge or an end, and its depth
// flips the ruling. South side by depth, not by polygon
// winding: a flipped tile's outline winds the other way.
// polygons: Point[][], point: Point
//   -> { point: Point, outwardVector: Point }
function nearestBaseSegment(polygons, point) {
  let nearestBase = null;
  let nearestDistance = Infinity;
  for (const polygon of polygons) {
    const centreDepth = polygon.reduce(
      (sum, polygonPoint) => sum + (polygonPoint.y - polygonPoint.x) * 0.5,
      0
    ) / polygon.length;
    for (let index = 0, previousIndex = polygon.length - 1;
      index < polygon.length;
      previousIndex = index++) {
      const segmentStart = polygon[previousIndex];
      const segmentEnd = polygon[index];
      const segmentMidpointDepth = (
        (segmentStart.y + segmentEnd.y) - (segmentStart.x + segmentEnd.x)
      ) * 0.25;
      if (segmentMidpointDepth <= centreDepth) continue;
      // Base edges run along a document axis; end caps run
      // diagonally. An end cap as nearest segment flips the
      // ruling for a token past the wall end.
      const segmentAxisRatio = Math.max(
        Math.abs(segmentEnd.x - segmentStart.x),
        Math.abs(segmentEnd.y - segmentStart.y)
      ) / Math.max(1, Math.min(
        Math.abs(segmentEnd.x - segmentStart.x),
        Math.abs(segmentEnd.y - segmentStart.y)
      ));
      if (segmentAxisRatio < 3) continue;
      const segmentVector = {
        x: segmentEnd.x - segmentStart.x,
        y: segmentEnd.y - segmentStart.y,
      };
      const segmentLengthSquared = segmentVector.x ** 2 + segmentVector.y ** 2;
      const segmentFraction = segmentLengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
        ((point.x - segmentStart.x) * segmentVector.x
          + (point.y - segmentStart.y) * segmentVector.y)
        / segmentLengthSquared
      ));
      const candidatePoint = {
        x: segmentStart.x + segmentFraction * segmentVector.x,
        y: segmentStart.y + segmentFraction * segmentVector.y,
      };
      const candidateDistance = Math.hypot(
        point.x - candidatePoint.x,
        point.y - candidatePoint.y
      );
      if (candidateDistance < nearestDistance) {
        nearestDistance = candidateDistance;
        // Outward is the segment normal pointing away from the
        // outline centre: the front side of the art. Not the
        // centre-to-midpoint vector, which carries a large
        // along-wall component on a long wall and flips the
        // ruling on one half of it.
        const polygonCentre = {
          x: polygon.reduce((sum, polygonPoint) => sum + polygonPoint.x, 0) / polygon.length,
          y: polygon.reduce((sum, polygonPoint) => sum + polygonPoint.y, 0) / polygon.length,
        };
        const segmentMidpoint = {
          x: (segmentStart.x + segmentEnd.x) / 2,
          y: (segmentStart.y + segmentEnd.y) / 2,
        };
        const segmentNormal = {
          x: -segmentVector.y,
          y: segmentVector.x,
        };
        const normalSign = Math.sign(
          segmentNormal.x * (segmentMidpoint.x - polygonCentre.x)
          + segmentNormal.y * (segmentMidpoint.y - polygonCentre.y)
        ) || 1;
        nearestBase = {
          point: candidatePoint,
          outwardVector: {
            x: normalSign * segmentNormal.x,
            y: normalSign * segmentNormal.y,
          },
        };
      }
    }
  }
  return nearestBase;
}

// Distance from a point to the nearest point on a segment.
// point, segmentStart, segmentEnd: Point -> number
function pointToSegmentDistance(point, segmentStart, segmentEnd) {
  const segmentVector = {
    x: segmentEnd.x - segmentStart.x,
    y: segmentEnd.y - segmentStart.y,
  };
  const segmentLengthSquared = segmentVector.x ** 2 + segmentVector.y ** 2;
  const segmentFraction = segmentLengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
    ((point.x - segmentStart.x) * segmentVector.x
      + (point.y - segmentStart.y) * segmentVector.y)
    / segmentLengthSquared
  ));
  return Math.hypot(
    point.x - (segmentStart.x + segmentFraction * segmentVector.x),
    point.y - (segmentStart.y + segmentFraction * segmentVector.y)
  );
}

// Diagnostic: window.__isometricSortDebug() logs, for the first
// controlled token, every nearby tile's ruling and sort values.
// Run it standing in a failing spot.
if (typeof window !== "undefined") {
  window.__isometricSortDebug = () => {
    const placeableMeshLayer =
      foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TOKENS;
    const sprites = canvas.primary.children
      .filter((sprite) => sprite.sortLayer === placeableMeshLayer);
    const sortableSprites = sprites.map(
      (sprite) => new SortableSprite(Object.assign({}, sprite))
    );
    const tokenSprite = sortableSprites.find(
      (sprite) => sprite.isToken() && sprite.mesh.object?.controlled
    ) ?? sortableSprites.find((sprite) => sprite.isToken());
    if (!tokenSprite) return "no token";
    console.log("token isoDepth", tokenSprite.isoDepth);
    console.log("token", tokenSprite.id, tokenSprite.name,
      "controlled", tokenSprite.mesh.object?.controlled,
      "centre", tokenSprite.stageFootprint.centre,
      "bounds", tokenSprite.stageFootprint.bounds);
    const rows = sortableSprites
      .filter((sprite) => sprite.isTile())
      .map((tileSprite) => ({
        tile: tileSprite.id.slice(0, 6),
        name: tileSprite.name,
        near: tileSprite.isNearToken(tokenSprite),
        containsCentre: tileSprite.containsToken(tokenSprite),
        ruling: tileSprite.tokenOrder(tokenSprite) < 0 ? "behind" : "in front",
        isoDepth: tileSprite.isoDepth,
        footprintCentre: tileSprite.footprintCentre,
        tileSort: tileSprite.mesh.sort,
        tokenSort: tokenSprite.mesh.sort,
        outlineBounds: tileSprite.outlineBounds,
      }));
    console.table(rows);
    return rows;
  };
}
