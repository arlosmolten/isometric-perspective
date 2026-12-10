import {
  isometricModuleConfig,
  OCCLUSION_ELEVATION_OFFSET
} from "./consts.js";
import {
  toggleAnchorAxis,
  getSpriteAnchorPoint,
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

// Sorts the sortable layer back to front. Tile against tile and
// token against token sort by iso depth. Token against tile uses
// outline containment: a token whose anchor point lies inside a
// tile's art outline is behind that tile, otherwise depth decides.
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

  // Second pass, stable: only token-against-tile pairs move, and
  // only when the token is behind the tile by outline containment.
  sortableSprites.sort((sprite, sibling) => {
    const currentSprite = sortableBySprite.get(sprite);
    const currentSibling = sortableBySprite.get(sibling);
    return currentSprite.sortByOutlineContainment(currentSibling);
  });

  return sortableSprites;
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
    this.anchorPoint = getSpriteAnchorPoint(this.mesh);
    this.isoDepth = (this.anchorPoint.y - this.anchorPoint.x) * 0.5;
    // Tiles carry their art outline for containment tests; tokens
    // carry their anchor point in stage coordinates, the same
    // space the outline polygons are in.
    this.outlinePolygons = this.isTile()
      ? meshOutlineStagePolygons(this.mesh).polygons
      : null;
    this.stageAnchorPoint = this.isToken()
      ? this.anchorPointToStage()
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

  // The token anchor point converted to stage coordinates.
  // () -> Point
  anchorPointToStage() {
    if (!this.mesh.parent) return this.anchorPoint;
    const globalPoint = this.mesh.parent.toGlobal(
      new PIXI.Point(this.anchorPoint.x, this.anchorPoint.y)
    );
    return canvas.stage.toLocal(globalPoint);
  }

  // True when this tile's art outline contains the token's anchor
  // point, meaning the tile covers the token: the token is behind
  // it. A token elevated above the tile is on top of it, not
  // behind it.
  // tokenSprite: SortableSprite -> boolean
  containsTokenAnchor(tokenSprite) {
    if (tokenSprite.elevation > this.elevation) return false;
    return this.outlinePolygons.some(
      (polygon) => pointInPolygon(tokenSprite.stageAnchorPoint, polygon)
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
  // contained token sorts behind its tile; every other pair keeps
  // the depth order from the first pass.
  // sibling: SortableSprite -> number
  sortByOutlineContainment(sibling) {
    if (this.isTile() && sibling.isToken() && this.containsTokenAnchor(sibling)) {
      return -1;
    }
    if (this.isToken() && sibling.isTile() && sibling.containsTokenAnchor(this)) {
      return 1;
    }
    return 0;
  }
}
