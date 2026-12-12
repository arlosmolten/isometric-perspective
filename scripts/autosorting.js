import {
  isometricModuleConfig,
  OCCLUSION_ELEVATION_OFFSET
} from "./consts.js";
import {
  toggleAnchorAxis,
  getMeshGeometry,
  meshOutlineStagePolygons,
  pointInPolygon,
  pointToSegmentDistance,
  polygonBounds
} from "./utils.js";
import { applyIsometricTransformation } from "./transform.js";

export function isoDepthSortTileMixin(Base) {
  return class DepthSortTile extends Base {

    // used to be in refreshState but caused too many updates and desync , see https://foundryvtt.com/api/v14/classes/foundry.canvas.interaction.RenderFlags.html
    applyRenderFlags(flags) {
      super.applyRenderFlags(flags);
      if (!this.mesh) return;
      applyIsometricTransformation(this, this.isSceneIsometric);
      if (this.isTileSortable && this.isDepthSortMethod) applyDepthSort();
    }

    _refreshState() {
      super._refreshState();
      if (!this.mesh) return;

      this.mesh.sortLayer = this.isTileSortable && this.isDepthSortMethod
        ? foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TOKENS
        : foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TILES;

      if (this.document.getFlag(isometricModuleConfig.MODULE_ID, "isoOffsetGizmoEnabled") === true) {
        toggleAnchorAxis(this.document, true);
      }
    }

    get isDepthSortMethod() {
      return game.settings.get(
        isometricModuleConfig.MODULE_ID, "spaceSimulationMethod"
      ) === "depthSort";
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
      this.sortTokens();
    }

    _refreshState() {
      super._refreshState();
      if (!this.mesh) return;
      this.sortTokens();
    }

    _onAnimationUpdate(changed, context) {
      super._onAnimationUpdate(changed, context);
      if (!this.mesh) return;
      if (changed.x || changed.y) {
        this.sortTokens();
      }
    }

    // Depth sort mode sorts tokens with tiles. Dynamic tiles
    // mode sorts tokens only, tiles keep dynamic behaviour.
    sortTokens() {
      const method = game.settings.get(
        isometricModuleConfig.MODULE_ID, "spaceSimulationMethod"
      );
      if (method === "depthSort") applyDepthSort();
      else if (method === "dynamicTiles") tokenSort();
    }

  };
}

// Sorts tokens only, by footprint centre iso depth: lower on
// screen in front, higher behind. Used in dynamic tiles
// mode, where tiles are not depth sorted.
// () -> void
export function tokenSort() {
  const tokens = canvas.tokens.placeables.filter((token) => token.mesh);
  const sortableByToken = new Map(
    tokens.map((token) => [token, new SortableSprite(token.mesh)])
  );
  tokens.sort((token, sibling) => sortableByToken.get(token)
    .sortByDepth(sortableByToken.get(sibling)));
  tokens.reverse();
  for (let index = 0; index < tokens.length; index++) {
    tokens[index].mesh.sort = index;
    tokens[index].mesh.zIndex = index;
    tokens[index].document.sort = index;
    // Selecting a token changes its mesh elevation in core
    // refresh, which outranks sort and shifts its order.
    // Keep elevation at the document value so sort decides.
    tokens[index].mesh.elevation = tokens[index].document.elevation;
  }
  canvas.primary.sortDirty = true;
}

export function applyDepthSort() {
  const sortList = sortPlaceableByPosition();
  sortList.reverse();

  const anyTokenControlled = canvas.tokens.controlled.length > 0;
  for (let index = 0; index < sortList.length; index++) {
    const currentSprite = sortList[index].object;
    currentSprite.mesh.sort = index;
    currentSprite.mesh.zIndex = index;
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

//sort sprites in a sortlayer by their anchor screen y depth , lower appear behind , higher appear in front.
export function sortPlaceableByPosition() {
  const placeableMeshLayer =
    foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TOKENS;
  const sortableSprites = canvas.primary.children
    .filter((sprite) => sprite.object?.mesh && sprite.object?.document && sprite.sortLayer === placeableMeshLayer)
    .map((sprite) => Object.assign({}, sprite));

  const sortableBySprite = new Map(
    sortableSprites.map((sprite) => [sprite, new SortableSprite(sprite)])
  );

  sortableSprites.sort((sprite, sibling) => {
    const currentSprite = sortableBySprite.get(sprite);
    const currentSibling = sortableBySprite.get(sibling);
    return currentSprite.sortByDepth(currentSibling);
  });

  return orderSpritesByRulingWeight(sortableSprites, sortableBySprite);
}

// Order sprites by weight rules, used for cases that requires
// more complex tests like multiple nearby placeables sprites
// that can also visually overlap. Keep a coherent ordering of
// sprites. Pairs that do not overlap on screen get no penalty:
// their relative order is invisible, and skipping them is what
// keeps large scenes fast.
function orderSpritesByRulingWeight(sprites, sortableBySprite) {
  const screenBoundsBySprite = new Map();
  for (const sprite of sprites) {
    const bounds = sortableBySprite.get(sprite).outlineBounds;
    if (!bounds) continue;
    const corners = [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY },
    ].map((corner) => canvas.stage.toGlobal(new PIXI.Point(corner.x, corner.y)));
    screenBoundsBySprite.set(sprite, polygonBounds(corners));
  }
  const overlapArea = (firstSprite, secondSprite) => {
    const firstBounds = screenBoundsBySprite.get(firstSprite);
    const secondBounds = screenBoundsBySprite.get(secondSprite);
    if (!firstBounds || !secondBounds) return 0;
    const overlapWidth = Math.min(firstBounds.maxX, secondBounds.maxX)
      - Math.max(firstBounds.minX, secondBounds.minX);
    const overlapHeight = Math.min(firstBounds.maxY, secondBounds.maxY)
      - Math.max(firstBounds.minY, secondBounds.minY);
    return Math.max(0, overlapWidth) * Math.max(0, overlapHeight);
  };

  // penalties[i][j]: penalty for putting sprite i behind
  // sprite j in front-to-back order. Plain arrays indexed by
  // position in the sprites list, so scoring a move is array
  // reads instead of map lookups.
  const penalties = sprites.map(() => new Float64Array(sprites.length));
  for (let index = 0; index < sprites.length; index++) {
    for (let siblingIndex = index + 1; siblingIndex < sprites.length; siblingIndex++) {
      const sprite = sprites[index];
      const sibling = sprites[siblingIndex];
      const currentSprite = sortableBySprite.get(sprite);
      const currentSibling = sortableBySprite.get(sibling);
      const tokenRuling = currentSprite.rulingAgainst(currentSibling);
      if (tokenRuling !== 0) {
        if (tokenRuling < 0) penalties[index][siblingIndex] += 10000;
        else penalties[siblingIndex][index] += 10000;
        continue;
      }
      const overlap = overlapArea(sprite, sibling);
      if (overlap === 0) continue;
      const depthOrder = currentSprite.sortByDepth(currentSibling);
      if (depthOrder === 0) continue;
      const weight = 1 + overlap / 10;
      if (depthOrder < 0) penalties[index][siblingIndex] += weight;
      else penalties[siblingIndex][index] += weight;
    }
  }

  // Score of an ordering: total penalty of the statements it
  // breaks. Lower is better; zero means every statement holds.
  // order holds sprite indexes, front to back.
  const orderingScore = (order) => {
    let total = 0;
    for (let index = 0; index < order.length; index++) {
      for (let siblingIndex = index + 1; siblingIndex < order.length; siblingIndex++) {
        total += penalties[order[siblingIndex]][order[index]];
      }
    }
    return total;
  };

  // How much the score changes when the sprite at index moves
  // to targetIndex. Only pairs involving the moved sprite and
  // the sprites it passes change their relative order, so only
  // those pairs are rescored instead of the whole list.
  const moveScoreChange = (order, index, targetIndex) => {
    const movedSprite = order[index];
    let change = 0;
    if (targetIndex > index) {
      for (let passedIndex = index + 1; passedIndex <= targetIndex; passedIndex++) {
        const passedSprite = order[passedIndex];
        change += penalties[movedSprite][passedSprite]
          - penalties[passedSprite][movedSprite];
      }
    } else {
      for (let passedIndex = targetIndex; passedIndex < index; passedIndex++) {
        const passedSprite = order[passedIndex];
        change += penalties[passedSprite][movedSprite]
          - penalties[movedSprite][passedSprite];
      }
    }
    return change;
  };

  // Try moving each sprite to every other position in the list.
  // Keep a move only when it lowers the score, and repeat until
  // no move lowers it. Whole moves are needed because a token
  // may have to pass two tiles to reach its correct position,
  // and passing only the first one raises the score on its own.
  const order = sprites.map((sprite, index) => index);
  let currentScore = orderingScore(order);
  let improved = true;
  while (improved) {
    improved = false;
    for (let index = 0; index < order.length; index++) {
      for (let targetIndex = 0; targetIndex < order.length; targetIndex++) {
        if (targetIndex === index) continue;
        const change = moveScoreChange(order, index, targetIndex);
        if (change < 0) {
          const [movedSprite] = order.splice(index, 1);
          order.splice(targetIndex, 0, movedSprite);
          currentScore += change;
          improved = true;
        }
      }
    }
  }
  return order.map((index) => sprites[index]);
}

export function sortTestOcclusion() {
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

// utility data class that group sortables properties in one bundle in order to avoid fetching different properties 
// scattered over document, meshes and flags tied to the same object.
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
    // carry their footprint base in stage coordinates, the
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

  // The token footprint in stage coordinates.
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
  rulingAgainst(sibling) {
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

// Diagnostic: window.__isometricSortDebug() logs, for the first
// controlled token, every nearby tile's ruling and sort values.
// Run it standing in a failing spot.
if (typeof window !== "undefined") {
  window.__isometricSortDebug = () => {
    const placeableMeshLayer =
      foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TOKENS;
    const sprites = canvas.primary.children
      .filter((sprite) => sprite.object?.mesh && sprite.object?.document && sprite.sortLayer === placeableMeshLayer);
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