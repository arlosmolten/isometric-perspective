import {
  isometricModuleConfig,
  TILE_FACINGS,
  DEFAULT_TILE_FACING,
} from "./consts.js";
import { applyIsometricTransformation } from "./transform.js";
import {
  adjustInputWithMouseDrag,
  parseNum,
  patchConfig,
  createAdjustableButton,
  toggleAnchorAxis,
  alignWallTileBottomAnchor,
  getTileGeometry,
  getMeshGeometry,
  meshOutlineStagePolygons,
  pointToSegmentDistance,
  isoToCartesian
} from "./utils.js";

export async function createTileIsometricTab(app, html, data) {
  const tileTabConfig = {
    moduleConfig: isometricModuleConfig,
    label: game.i18n.localize("isometric-perspective.tab_isometric_name"),
    tabGroup: "sheet",
    tabId: "isometric",
    icon: "fas fa-cube",
    templatePath: "modules/isometric-perspective/templates/tile-config.hbs",
  };

  // Tile config data
  const FoundryTileConfig = foundry.applications.sheets.TileConfig;
  const DefaultTileConfig = Object.values(CONFIG.Tile.sheetClasses.base).find(
    (d) => d.default,
  )?.cls;
  const TileConfig =
    DefaultTileConfig?.prototype instanceof FoundryTileConfig
      ? DefaultTileConfig
      : FoundryTileConfig;

  // const tileFacings = TILE_FACINGS.map((obj) => obj.facing);
  // const currentTileFacing =
  //   TileConfig.object?.getFlag(isometricModuleConfig.MODULE_ID, "tileFacing") ??
  //   DEFAULT_TILE_FACING;

  // const wallFacingConfig = {
  //   tileFacing: tileFacings,
  //   document: currentTileFacing,
  // };

  patchConfig(TileConfig, tileTabConfig);
  // patchConfig(TileConfig, tileTabConfig, wallFacingConfig);

  // set the depht sort settings to false by default on game ready ( prevent the toggled state to remain active on reload )
  game.settings.set(isometricModuleConfig.MODULE_ID,"depthSortActiveFlag",false);
}

export function initTileForm(app, html, context, options) {
  //Tile art offset
  createAdjustableButton({
    buttonElement: html.querySelector(".fine-adjust"),
    inputs: [
      html.querySelector('input[name="flags.isometric-perspective.offsetX"]'),
      html.querySelector('input[name="flags.isometric-perspective.offsetY"]'),
    ],
    adjustmentScale: [0.1, 0.1],
    roundingPrecision: 2,
  });

  const tile = canvas.tiles.get(context.document.id);

  //Dynamic tile and wall linking
  const selectWallButton = html.querySelector(".select-wall");
  const clearWallButton = html.querySelector(".clear-wall");
  const linkedWallsIdInput = html.querySelector(
    'input[name="flags.isometric-perspective.linkedWallIds"]',
  );
  const gizmoEnabledCheckbox = html.querySelector(
    'input[name="flags.isometric-perspective.isoOffsetGizmoEnabled"]',
  );

  // Initialize values
  const currentOffsetX = app.document.getFlag(
    isometricModuleConfig.MODULE_ID,
    "offsetX",
  );
  const currentOffsetY = app.document.getFlag(
    isometricModuleConfig.MODULE_ID,
    "offsetY",
  );
  const currentScale = app.document.getFlag(
    isometricModuleConfig.MODULE_ID,
    "scale",
  );

  // Art offset
  // since the introduction of placeable palettes tools , adding references to UI elements like this cause an error if there is no checker to see if the
  // ui element reference exist.
  if (gizmoEnabledCheckbox) {
    gizmoEnabledCheckbox.addEventListener("change", (event) => {
      const tileDocument = context.document;
      if (event.target.checked) {
        tileDocument.setFlag(
          isometricModuleConfig.MODULE_ID,
          "isoOffsetGizmoEnabled",
          true,
        );
        toggleAnchorAxis(tileDocument, true);
      } else {
        tileDocument.setFlag(
          isometricModuleConfig.MODULE_ID,
          "isoOffsetGizmoEnabled",
          false,
        );
        toggleAnchorAxis(tileDocument, false);
      }
    });
  }

  const inputOffsetX = html.querySelector(
    'input[name="flags.isometric-perspective.offsetX"]',
  );
  const inputOffsetY = html.querySelector(
    'input[name="flags.isometric-perspective.offsetY"]',
  );
  const inputScale = html.querySelector(
    'range-picker[name="flags.isometric-perspective.scale"]',
  );

  if (inputOffsetX) inputOffsetX.value = currentOffsetX ?? 0;
  if (inputOffsetY) inputOffsetY.value = currentOffsetY ?? 0;
  if (inputScale) inputScale.value = currentScale ?? 1;

  selectWallButton?.addEventListener("click", selectWall);
  clearWallButton?.addEventListener("click", clearWall);

  // Tile config data
  const FoundryTileConfig = foundry.applications.sheets.TileConfig;
  const DefaultTileConfig = Object.values(CONFIG.Tile.sheetClasses.base).find(
    (d) => d.default,
  )?.cls;
  const TileConfig =
    DefaultTileConfig?.prototype instanceof FoundryTileConfig
      ? DefaultTileConfig
      : FoundryTileConfig;

  function selectWall(event) {

    Object.values(ui.windows)
      .filter((w) => w instanceof TileConfig)
      .forEach((j) => j.minimize());
    canvas.walls.activate();

    Hooks.once("controlWall", async (wall) => {
      const selectedWallId = wall.id.toString();
      const flagIds =
        tile.document.getFlag("isometric-perspective", "linkedWallIds") || [];
      const currentWallIds = [].concat(flagIds);

      // Add the new ID only if it is not already in the list.
      if (!currentWallIds.includes(selectedWallId)) {
        const newWallIds = [...currentWallIds, selectedWallId];
        await app.document.setFlag(
          isometricModuleConfig.MODULE_ID,
          "linkedWallIds",
          newWallIds,
        );
      }

      // Returns the window to its original position and activates the TileLayer layer.
      Object.values(ui.windows)
        .filter((w) => w instanceof TileConfig)
        .forEach((j) => j.maximize());
      canvas.tiles.activate();
    });
  }

  async function clearWall() {
    await app.document.setFlag(
      isometricModuleConfig.MODULE_ID,
      "linkedWallIds",
      [],
    );
    if (linkedWallsIdInput) linkedWallsIdInput.value = "";
  }
}

export function closeConfig(app) {
  const tileDocument = app.options.document;
  if (
    tileDocument.getFlag(
      isometricModuleConfig.MODULE_ID,
      "isoOffsetGizmoEnabled",
    ) === true
  ) {
    tileDocument.setFlag(
      isometricModuleConfig.MODULE_ID,
      "isoOffsetGizmoEnabled",
      false,
    );
    toggleAnchorAxis(tileDocument, false);
  }
}

export function handleCreateTile(tileDocument) {
  const tile = canvas.tiles.get(tileDocument.id);
  if (!tile) return;
  const scene = tile.scene;
  const isSceneIsometric = scene.getFlag(
    isometricModuleConfig.MODULE_ID,
    "isometricEnabled",
  );

  const isDepthSortEnabled = game.settings.get(
    isometricModuleConfig.MODULE_ID,
    "depthSortActiveFlag",
  );

  requestAnimationFrame(() =>
    applyIsometricTransformation(tile, isSceneIsometric),
  );

  if (isDepthSortEnabled) {
    tile.document.setFlag(
      isometricModuleConfig.MODULE_ID,
      "isoTileAutoSortingEnabled",
      true,
    );

  requestAnimationFrame(async () => {
    
    const anchorPoint = getTileGeometry(tile.document).anchorPoint;

    // the point sorting judges this tile from:
    // the anchor on v14, the document's stored corner on v13
    const targetPoint = game.release.generation < 14
      ? { x: tile.document.x, y: tile.document.y }
      : anchorPoint;

    const autoOffset = alignWallTileBottomAnchor(tile, targetPoint, { x: 0, y: 0 });

    // the function measured its answer starting from the target point,
    // but the transform adds the offset flags starting from the anchor
    // point — so count the same distance over from the anchor instead
    const offsetFromAnchor = {
      x: autoOffset.offsetX + (targetPoint.x - anchorPoint.x),
      y: autoOffset.offsetY + (targetPoint.y - anchorPoint.y)
    };

    const offsetToSave = isoToCartesian(offsetFromAnchor.x, offsetFromAnchor.y);

    await tile.document.update({
      "flags.isometric-perspective.offsetX": offsetToSave.x,
      "flags.isometric-perspective.offsetY": offsetToSave.y,
      "flags.isometric-perspective.isoTileAutoOffsetEnabled": true,
    });

    // Wait one frame so the mesh transform reflects the new
    // offset before measuring the outline for wall placement.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await generateTileWalls(tile);
  });
  

  } else {
    tile.document.setFlag( isometricModuleConfig.MODULE_ID, "isoTileAutoSortingEnabled",false,);
  }
}

// Creates Foundry walls following a depth-sorted tile: one
// segment along the bottom edge for a wall tile, the closed
// footprint for a block tile. Only runs while the depth sort
// toggle is active, from handleCreateTile. Generated walls
// are tagged with the tile id and listed in the tile's
// generatedWallIds flag, separate from dynamic tiles'
// linkedWallIds.
// tile: Tile -> Promise<void>
async function generateTileWalls(tile) {
  const segments = tileWallSegments(tile);
  if (!segments.length) return;
  const wallData = segments.map((segment) => ({
    c: [segment.start.x, segment.start.y, segment.end.x, segment.end.y],
    flags: {
      [isometricModuleConfig.MODULE_ID]: {
        generatedForTile: tile.document.id,
      },
    },
  }));
  const walls = await tile.scene.createEmbeddedDocuments("Wall", wallData);
  await tile.document.setFlag(
    isometricModuleConfig.MODULE_ID,
    "generatedWallIds",
    walls.map((wall) => wall.id)
  );
}

// The wall segments for a tile, in document coordinates.
// The bottom chain of the art outline decides the shape: a
// wall outline bottom is one straight run, a block outline
// bottom turns a corner. Wall tiles get their baseline
// segment, block tiles get the two front footprint edges.
// tile: Tile -> { start: Point, end: Point }[]
function tileWallSegments(tile) {
  const footprint = getMeshGeometry(tile.mesh);
  if (outlineBottomTurnsCorner(tile)) {
    return [
      { start: footprint.leftPoint, end: footprint.bottomPoint },
      { start: footprint.bottomPoint, end: footprint.rightPoint },
    ];
  }
  const chain = outlineBottomChain(tile);
  if (chain.length < 2) return [];
  return [{
    start: chain[0],
    end: chain[chain.length - 1],
  }];
}

// True when the bottom chain of the art outline turns a
// corner, as block art does. Wall art bottom is one straight
// run along a single axis. The chain is the outline stretch
// between the westmost and eastmost points passing through
// the deepest point, in stage coordinates where document X
// and Y are the two axes.
// tile: Tile -> boolean
function outlineBottomTurnsCorner(tile) {
  const chain = outlineBottomChain(tile);
  if (chain.length < 3) return false;
  const depth = (point) => (point.y - point.x) * 0.5;
  const deepestPoint = chain.reduce(
    (deepest, point) => depth(point) > depth(deepest) ? point : deepest,
    chain[0]
  );
  const chainStart = chain[0];
  const chainEnd = chain[chain.length - 1];
  const bulge = pointToSegmentDistance(deepestPoint, chainStart, chainEnd);
  const chainLength = Math.hypot(
    chainEnd.x - chainStart.x,
    chainEnd.y - chainStart.y
  );
  return bulge > chainLength * 0.15;
}

// The bottom chain of the largest art outline polygon:
// westmost to eastmost passing through the deepest point,
// in stage coordinates.
// tile: Tile -> Point[]
function outlineBottomChain(tile) {
  const { polygons } = meshOutlineStagePolygons(tile.mesh);
  const polygon = polygons.reduce(
    (largest, candidate) => candidate.length > largest.length
      ? candidate
      : largest,
    []
  );
  if (polygon.length < 3) return [];
  const depth = (point) => (point.y - point.x) * 0.5;
  let westIndex = 0;
  let eastIndex = 0;
  let deepestIndex = 0;
  for (let index = 0; index < polygon.length; index++) {
    if (polygon[index].x + polygon[index].y
      < polygon[westIndex].x + polygon[westIndex].y) westIndex = index;
    if (polygon[index].x + polygon[index].y
      > polygon[eastIndex].x + polygon[eastIndex].y) eastIndex = index;
    if (depth(polygon[index]) > depth(polygon[deepestIndex])) {
      deepestIndex = index;
    }
  }
  return outlineChain(polygon, westIndex, eastIndex, deepestIndex);
}

// The outline stretch from startIndex to endIndex that passes
// through throughIndex, following polygon order either way.
// polygon: Point[], indexes: number -> Point[]
function outlineChain(polygon, startIndex, endIndex, throughIndex) {
  const forward = [];
  for (let index = startIndex; ; index = (index + 1) % polygon.length) {
    forward.push(polygon[index]);
    if (index === endIndex) break;
  }
  if (forward.includes(polygon[throughIndex])) return forward;
  const backward = [];
  for (let index = startIndex; ; index = (index - 1 + polygon.length) % polygon.length) {
    backward.push(polygon[index]);
    if (index === endIndex) break;
  }
  return backward;
}

// Deletes the walls generated for a tile when the tile is
// deleted. Only walls still tagged with this tile id are
// removed, so hand-placed walls are never touched.
// tileDocument: TileDocument -> Promise<void>
export async function handleDeleteTile(tileDocument) {
  const generatedWallIds = tileDocument.getFlag(
    isometricModuleConfig.MODULE_ID,
    "generatedWallIds"
  ) ?? [];
  if (!generatedWallIds.length) return;
  const scene = tileDocument.parent;
  const wallIdsToDelete = generatedWallIds.filter((wallId) => {
    const wall = scene.walls.get(wallId);
    return wall?.getFlag(
      isometricModuleConfig.MODULE_ID,
      "generatedForTile"
    ) === tileDocument.id;
  });
  if (wallIdsToDelete.length) {
    await scene.deleteEmbeddedDocuments("Wall", wallIdsToDelete);
  }
}

export function addDepthSortControls(controls) {
  controls.tiles.tools.toggleDephtSort = {
    name: "toggleDephtSort",
    title: "Toggle depth sort and auto offset for wall tiles",
    icon: "fa-solid fa-sort",
    order: Object.keys(controls.tiles.tools).length,
    toggle: true,
    visible: game.user.isGM,
    onChange: (event, toggled) => {
      game.settings.set(
        isometricModuleConfig.MODULE_ID,
        "depthSortActiveFlag",
        toggled,
      );
    },
  };
}

export function createTileIsometricPaletteConfig(app, html, data){
  
  const doc = app.document;
  const scope = isometricModuleConfig.MODULE_ID;
  const videoSection = html.querySelector('details[data-sync="details-video"]');
  if (!videoSection) return;
  
  // offsetX input config
  const offsetXInputLabel = document.createElement("label");
  offsetXInputLabel.innerHTML = '<label>X</label>'
  
  const offsetYInput = foundry.applications.fields.createNumberInput({
    name: `flags.${scope}.offsetY`, 
    value:doc.getFlag(scope, "offsetY") ?? 0 
  });

  // offsetY input config
  const offsetYInputLabel = document.createElement("label");
  offsetYInputLabel.innerHTML = '<label>Y</label>'

  const offsetXInput = foundry.applications.fields.createNumberInput({
    name:`flags.${scope}.offsetX`,
    value:doc.getFlag(scope, "offsetX") ?? 0 
  });

  // // tileFacing input config
  // const tileFacings = TILE_FACINGS.map((obj) => obj.facing);
  // const tileFacingsOptions = [];
  // tileFacings.map( facing => {
  //   tileFacingsOptions.push({
  //     label: facing,
  //     value: facing
  //   })
  // })
  
  // const tileFacinginput = foundry.applications.fields.createSelectInput({
  //   name: `flags.${scope}.tileFacing`,
  //   value: doc.getFlag(scope, "tileFacing" ?? DEFAULT_TILE_FACING),
  //   options: tileFacingsOptions,
  //   blank: ""
  // });

  const enableDepthSortCheckbox = foundry.applications.fields.createCheckboxInput({
    name: `flags.${scope}.isoTileAutoSortingEnabled`,
    value: doc.getFlag(scope, "isoTileAutoSortingEnabled" ?? false),
  });

  // form groups
  const offsetGroup = foundry.applications.fields.createFormGroup({ 
    input:[offsetYInputLabel,offsetXInput,offsetXInputLabel,offsetYInput,], 
    label: "isometric-perspective.tile_artOffset_name", 
    localize: true
  });

  const depthSortGroup = foundry.applications.fields.createFormGroup({ 
    input:[enableDepthSortCheckbox], 
    label: "isometric-perspective.tile_enableIsometric_sorting_name", 
    localize: true
  });

  // const facingGroup = foundry.applications.fields.createFormGroup({ 
  //   input:[tileFacinginput], 
  //   label: "isometric-perspective.tile_set_tile_facing", 
  //   localize: true
  // });

  // videoSection.insertAdjacentElement("afterend", facingGroup);
  videoSection.insertAdjacentElement("afterend", offsetGroup);
  videoSection.insertAdjacentElement("afterend", depthSortGroup);
  
}