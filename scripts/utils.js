import {
  ISOMETRIC_CONST,
  OUTLINE_TRACE_CONFIG,
  BOUNDARY_WALK_DIRECTIONS,
  TEXTURE_ORIENTATION_AXES
} from "./consts.js";

// Função auxiliar para converter coordenadas isométricas para cartesianas
export function isoToCartesian(isoX, isoY) {
  const angle = Math.PI / 4; // 45 graus em radianos
  return {
    x: isoX * Math.cos(angle) - isoY * Math.sin(angle),
    y: isoX * Math.sin(angle) + isoY * Math.cos(angle),
  };
}

// Função auxiliar para converter coordenadas cartesianas para isométricas
export function cartesianToIso(isoX, isoY) {
  const angle = Math.PI / 4; // 45 graus em radianos
  return {
    x: isoX * Math.cos(-angle) - isoY * Math.sin(-angle),
    y: isoX * Math.sin(-angle) + isoY * Math.cos(-angle),
  };
}

// Função auxiliar para calcular a menor diagonal do losango (distância vertical entre vértices)
export function calculateIsometricVerticalDistance(width, height) {
  // Em uma projeção isométrica com rotação de 45°, a distância vertical
  // entre os vértices é a altura do losango formado
  return Math.sqrt(2) * Math.min(width, height);
}

// a simple utility function that can pop the last part of a "." separated string and retrieve the last part of it
// used to get "offsetX" from "flags.isometric-perspective.offsetX"
export function getFlagName(str) {
  const parts = str.split(".");
  return parts.pop();
}

// adjust the input values in real time when the mosue is moving
export function adjustInputWithMouseDrag(event, config) {
  if (config.isDragging) {
    event.preventDefault();
    const deltaX = event.clientX - config.dragStartX;
    const deltaY = event.clientY - config.dragStartY;
    const finalValueX = roundToPrecision(
      config.originalX - deltaY * config.adjustmentX,
      getDecimalPrecision(config.adjustmentX),
    );
    const finalValueY = roundToPrecision(
      config.originalY + deltaX * config.adjustmentY,
      getDecimalPrecision(config.adjustmentY),
    );
    config.inputX.value = finalValueX;
    config.inputY.value = finalValueY;
    config.inputX.dispatchEvent(new Event("change", { bubbles: true }));
    config.inputY.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

export function parseNum(input) {
  return parseFloat(input.value) || 0;
}

export function roundToPrecision(num, precision) {
  if (precision <= 0) {
    return Math.round(num);
  }
  const factor = Math.pow(10, precision);
  return Math.round(num * factor) / factor;
}

function getDecimalPrecision(step) {
  if (step === 0 || step === 1) return 0;
  const stepStr = step.toString();
  if (stepStr.includes(".")) {
    return stepStr.split(".")[1].length;
  }
  return 0;
}

export function patchConfig(documentSheet, config, args) {
  if (!documentSheet) return;
  // Check if already patched
  if (documentSheet.TABS?.sheet?.tabs?.some((tab) => tab.id === config.tabId))
    return;
  // Adding the isometric tab data to the config parts
  if (documentSheet.TABS?.sheet?.tabs) {
    documentSheet.TABS.sheet.tabs.push({
      id: config.tabId,
      group: config.tabGroup,
      label: config.label,
      icon: config.icon,
    });
  }
  // Adding the part template
  if (documentSheet.PARTS) {
    documentSheet.PARTS.isometric = { template: config.templatePath };
    // Re-order footer to be last
    if (documentSheet.PARTS.footer) {
      const footerPart = documentSheet.PARTS.footer;
      delete documentSheet.PARTS.footer;
      documentSheet.PARTS.footer = footerPart;
    }
  }

  // Override part context to include the config data
  const defaultRenderPartContext = documentSheet.prototype._preparePartContext;
  documentSheet.prototype._preparePartContext = async function (
    partId,
    context,
    options,
  ) {
    if (partId === "isometric") {
      // Handle both 'document' and 'token' properties for compatibility
      const doc = this.document || this.token;
      if (!doc) {
        console.warn("Isometric Perspective: Unable to access token document");
        return { tab: context.tabs?.[partId] };
      }
      const flags = doc.flags?.[config.moduleConfig.MODULE_ID] ?? {};
      return {
        ...flags,
        ...args,
        document: doc,
        tab: context.tabs?.[partId],
      };
    }
    return defaultRenderPartContext?.call(this, partId, context, options) || {};
  };
}

// Generic function to create adjustable buttons with drag functionality
export function createAdjustableButton(options) {
  // Destructure configuration options with default values
  const {
    buttonElement, // Button element to attach listener to
    inputs, // Array of input elements to update [InputX, InputY]
    adjustmentScale = 0.1, // Scale factor or Function returning [scaleX, scaleY]
    valueConstraints = null, // Optional min/max constraints {min, max}
    roundingPrecision = 0, // Number of decimal places
    onInputCallback = null, // Optional callback after input update
    onDragStart = null, // Optional callback on drag start
    onDragEnd = null, // Optional callback on drag end
  } = options;

  if (!buttonElement) return;

  // Apply basic styling if needed
  buttonElement.style.cursor = "pointer";

  // Apply derived step attribute
  const step = Math.pow(10, -roundingPrecision);
  inputs.forEach((input) => {
    if (input) input.step = step;
  });

  // State variables
  let isAdjusting = false;
  let startX = 0;
  let startY = 0;
  let originalValues = [0, 0];

  const applyAdjustment = (e) => {
    if (!isAdjusting) return;

    // Isometric Logic:
    // Mouse Vertical (DeltaY) affects Input X (index 0)
    // Mouse Horizontal (DeltaX) affects Input Y (index 1)
    const moveY = e.clientY;
    const moveX = e.clientX;

    const deltaScreenX = moveX - startX;
    const deltaScreenY = moveY - startY;

    // Determine current scales
    let scales = [0.1, 0.1];
    if (typeof adjustmentScale === "function") {
      scales = adjustmentScale(); // Expects [scaleX, scaleY]
    } else if (Array.isArray(adjustmentScale)) {
      scales = adjustmentScale;
    } else {
      scales = [adjustmentScale, adjustmentScale];
    }

    // Axis Swap for Isometric:
    // Input 0 (X) <--- Screen Y (Inverted: Up adds, Down subtracts for originalX logic? No, check original logic)
    // Original logic: finalValueX = originalX - (deltaY * adj). DeltaY = clientY - startY. (Drag Down = Pos Delta).
    // So Drag Down (Pos Delta) -> Subtracts X. Drag UP (Neg Delta) -> Adds X.
    // My code below use -deltaScreenY. If Drag Down (Pos), -Pos is Neg. Adds negative -> Subtracts. Correct.

    const adjustments = [-deltaScreenY * scales[0], deltaScreenX * scales[1]];

    // Update inputs
    inputs.forEach((input, index) => {
      if (!input) return;

      let newValue = originalValues[index] + adjustments[index];

      // Constraints
      if (valueConstraints) {
        newValue = Math.max(
          valueConstraints.min,
          Math.min(valueConstraints.max, newValue),
        );
      }

      // Rounding
      const factor = Math.pow(10, roundingPrecision);
      newValue = Math.round(newValue * factor) / factor;

      input.value = newValue;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });

    if (onInputCallback) onInputCallback();
  };

  const onMouseDown = (e) => {
    e.preventDefault();
    isAdjusting = true;
    startX = e.clientX;
    startY = e.clientY;

    // Capture original values
    originalValues = inputs.map((input) =>
      input ? parseFloat(input.value) || 0 : 0,
    );

    if (onDragStart) onDragStart();

    window.addEventListener("mousemove", applyAdjustment);
    window.addEventListener("mouseup", onMouseUp);
  };

  const onMouseUp = (e) => {
    isAdjusting = false;
    window.removeEventListener("mousemove", applyAdjustment);
    window.removeEventListener("mouseup", onMouseUp);

    if (onDragEnd) onDragEnd();
  };

  buttonElement.addEventListener("mousedown", onMouseDown);

  // Prevent form submission on click
  buttonElement.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
}

export function toggleAnchorAxis(object, toggle) {
  cleanupNamedLines("anchorLine");
  if (toggle) {
    drawTileAnchorLines(object);
  }
}

// dont know yet if should be moved in SortableSprite , keeping it external for now
// used to debug visually a point on the tile selection box's footprint but its bugged, should fix later
// IMPROVEMENT: draw the gizmo in a way to indicate which axis a tile is facing
// other improvement : instead of a drop down, two floating arrow buttons setting the facing that appear when the tile is controlled
function drawTileAnchorLines(objectAnchor) {
  // Removes existing lines
  cleanupNamedLines("anchorLine");

  // Create container for the lines
  const xAxisLine = new PIXI.Graphics();
  xAxisLine.name = "anchorLine";
  xAxisLine.lineStyle(2, 0x0000ff, 0.75); // line width, color, opacity

  const yAxisLine = new PIXI.Graphics();
  yAxisLine.name = "anchorLine";
  yAxisLine.lineStyle(2, 0xff0000, 0.75); // line width, color, opacity

  const zAxisLine = new PIXI.Graphics();
  zAxisLine.name = "anchorLine";
  zAxisLine.lineStyle(2, 0x00ff00, 0.75); // line width, color, opacity

  // Calculate diagonal length
  const canvasWidth = canvas.dimensions.width;
  const canvasHeight = canvas.dimensions.height;
  const diagonalLength = Math.sqrt(
    Math.pow(canvasWidth, 2) + Math.pow(canvasHeight, 2),
  );

  //horizontal lines
  xAxisLine.moveTo(objectAnchor.x, objectAnchor.y - diagonalLength / 2);
  xAxisLine.lineTo(objectAnchor.x, objectAnchor.y + diagonalLength / 2);
  yAxisLine.moveTo(objectAnchor.x - diagonalLength / 2, objectAnchor.y);
  yAxisLine.lineTo(objectAnchor.x + diagonalLength / 2, objectAnchor.y);

  // vertical line
  zAxisLine.moveTo(objectAnchor.x, objectAnchor.y);
  zAxisLine.lineTo(
    objectAnchor.x + diagonalLength / 2,
    objectAnchor.y - diagonalLength / 2,
  );

  // Add on canvas
  canvas.stage.addChild(xAxisLine);
  canvas.stage.addChild(yAxisLine);
  canvas.stage.addChild(zAxisLine);
}

// remove pixi.drawings lines by name
function cleanupNamedLines(name) {
  const existingLines = canvas.stage.children.filter(
    (child) => child.name === name,
  );
  existingLines.forEach((line) => line.destroy());
}

export function getTileGeometry(tileDocument) {
  const width = tileDocument.width;
  const height = tileDocument.height;

  let anchorPoint; // the canvas point that document.x/y refers to
  let anchor;      // anchor fractions, 0..1 (0.5/0.5 = middle)

  if (tileDocument.shape) {
    // v14: foundry added a shape property to the tileDocument model, if that property exist then the world at least exist on v14+
    anchorPoint = { x: tileDocument.shape.x, y: tileDocument.shape.y };
    anchor = { x: tileDocument.shape.anchorX ?? 0.5, y: tileDocument.shape.anchorY ?? 0.5 };
  } else {
    // v13: x/y is the top-left corner. The anchor point is that corner plus the anchor fraction of the tile's size.
    anchor = { x: tileDocument.texture?.anchorX ?? 0.5, y: tileDocument.texture?.anchorY ?? 0.5 };
    anchorPoint = { x: tileDocument.x + anchor.x * width, y: tileDocument.y + anchor.y * height };
  }

  const topLeft = { x: anchorPoint.x - anchor.x * width, y: anchorPoint.y - anchor.y * height };
  const center  = { x: topLeft.x + width / 2, y: topLeft.y + height / 2 };
  return { anchorPoint, anchor, width, height, topLeft, center, rotation: tileDocument.rotation ?? 0 };
}

// used to auto adjust a tile offset to its anchor point, this is very approximative
export function alignWallTileBottomAnchor(object, anchorPoint, isoOffsets) {
  
  const texture = object.texture;
  const mesh = object.mesh;
  const slopeDrop = texture.width / ISOMETRIC_CONST.ratio;

  // find the approximative bottom middle point of a tile 
  const basePointInImage = {
    x: texture.width / 2,
    y: texture.height - slopeDrop / 2
  };

  const basePointFromAnchor = new PIXI.Point(
    basePointInImage.x - mesh.anchor.x * texture.width,
    basePointInImage.y - mesh.anchor.y * texture.height
  );

  // weird PIXI magic happens here ... mostly used to avoid rewriting math functions again ( and apparently its faster! )
  // see more at : https://pixijs.download/v7.x/docs/PIXI.Matrix.html#setTransform
  const meshMatrix = new PIXI.Matrix();
  meshMatrix.setTransform(
    0, 0, 0, 0,
    mesh.scale.x, mesh.scale.y,
    mesh.rotation, mesh.skew.x, mesh.skew.y
  );

  // see more at : https://pixijs.download/v7.x/docs/PIXI.Matrix.html#apply
  const baseOffsetFromMeshPosition = meshMatrix.apply(basePointFromAnchor);

  object.mesh.position.set(
    anchorPoint.x - baseOffsetFromMeshPosition.x,
    anchorPoint.y - baseOffsetFromMeshPosition.y
  );

  // preview the changes but does not save them
  object.mesh.position.x += isoOffsets.x;
  object.mesh.position.y += isoOffsets.y;

  return {
    offsetX: isoOffsets.x - baseOffsetFromMeshPosition.x,
    offsetY: isoOffsets.y - baseOffsetFromMeshPosition.y
  };

}

// a bit more pixi magic to get more accurate measurements for depth sorting.
export function getMeshGeometry(mesh) {
  const textureWidth = mesh.texture.width;
  const textureHeight = mesh.texture.height;
  const rhombusHeight = textureWidth / ISOMETRIC_CONST.ratio;

  const centerInImage = {
    x: textureWidth / 2,
    y: textureHeight - rhombusHeight / 2,
  };

  const verticesInImage = {
    topPoint:    { x: textureWidth / 2, y: textureHeight - rhombusHeight },
    rightPoint:  { x: textureWidth,     y: centerInImage.y },
    bottomPoint: { x: textureWidth / 2, y: textureHeight },
    leftPoint:   { x: 0,                y: centerInImage.y },
    centerPoint: centerInImage,
  };

  const meshMatrix = new PIXI.Matrix();
  meshMatrix.setTransform(0, 0, 0, 0,
    mesh.scale.x, mesh.scale.y, mesh.rotation, mesh.skew.x, mesh.skew.y);
  // the image point that sits exactly on mesh.position
  const anchorInImage = {
    x: mesh.anchor.x * textureWidth,
    y: mesh.anchor.y * textureHeight,
  };

  // wall tiles generally take the shape of a skewed rectangle, or parallelogram to be exact semantically ... the footprint of a wall 
  // take its center line from the bottom of that wall's bottom edge length and extend in both direction on its width equal to that wall's height
  const parallelogram = {};
  for (const [name, pointInImage] of Object.entries(verticesInImage)) {
    const offsetFromAnchor = meshMatrix.apply({
      x: pointInImage.x - anchorInImage.x,
      y: pointInImage.y - anchorInImage.y,
    });
    parallelogram[name] = {
      x: mesh.position.x + offsetFromAnchor.x,
      y: mesh.position.y + offsetFromAnchor.y,
    };
  }
  parallelogram.points = [
    parallelogram.topPoint,
    parallelogram.rightPoint,
    parallelogram.bottomPoint,
    parallelogram.leftPoint,
  ];
  return parallelogram;
}

// utility function for a tile that is wall shaped.
export function getWallDimensions(mesh, facing) {
  const geometry = getMeshGeometry(mesh);

  let smallestX = geometry.topPoint.x;
  let largestX = geometry.topPoint.x;
  let smallestY = geometry.topPoint.y;
  let largestY = geometry.topPoint.y;
  for (const point of geometry.points) {
    if (point.x < smallestX) smallestX = point.x;
    if (point.x > largestX) largestX = point.x;
    if (point.y < smallestY) smallestY = point.y;
    if (point.y > largestY) largestY = point.y;
  }

  // center of the footprint and used to compare depth, 
  const anchorPoint = geometry.centerPoint;

  // a baseline is the middle line that cut the footprint half along the length and going through the anchor point.
  const baselineStartPoint = geometry.bottomPoint;
  let baselineEndPoint;
  if (facing === "south east") {
    baselineEndPoint =
      Math.abs(geometry.rightPoint.x - geometry.bottomPoint.x) >=
      Math.abs(geometry.leftPoint.x - geometry.bottomPoint.x)
        ? geometry.rightPoint
        : geometry.leftPoint;
  } else if (facing === "south west") {
    baselineEndPoint =
      Math.abs(geometry.rightPoint.y - geometry.bottomPoint.y) >=
      Math.abs(geometry.leftPoint.y - geometry.bottomPoint.y)
        ? geometry.rightPoint
        : geometry.leftPoint;
  } else {
    return undefined;
  }

  // the back edge is the parallelogram edge opposite the baseline: it starts
  // at the bottom vertex's other neighbour and ends at the top vertex
  const backStartPoint =
    baselineEndPoint === geometry.rightPoint
      ? geometry.leftPoint
      : geometry.rightPoint;
  const backEndPoint = geometry.topPoint;

  // the vector from the baseline to the back edge carries the parallelogram's
  // height, slant included
  const backShift = {
    x: backStartPoint.x - baselineStartPoint.x,
    y: backStartPoint.y - baselineStartPoint.y,
  };

  const length = Math.hypot(
    baselineEndPoint.x - baselineStartPoint.x,
    baselineEndPoint.y - baselineStartPoint.y
  );
  const baselineUnit = {
    x: (baselineEndPoint.x - baselineStartPoint.x) / length,
    y: (baselineEndPoint.y - baselineStartPoint.y) / length,
  };

  const depth = Math.abs(
    backShift.x * baselineUnit.y - backShift.y * baselineUnit.x
  );

  const runExtension = {
    x: baselineUnit.x * (depth / 2),
    y: baselineUnit.y * (depth / 2),
  };

  // the det  ection area serves as a boundary to limit where depth sorting happens to avoid sorting placeables nowhere close to each others when its not required
  const detectionArea = [
    { // top right 
      x: backStartPoint.x - runExtension.x,
      y: backStartPoint.y - runExtension.y,
    },
    { // top left 
      x: backEndPoint.x + runExtension.x,
      y: backEndPoint.y + runExtension.y,
    },
    { // bottom left 
      x: baselineEndPoint.x + runExtension.x,
      y: baselineEndPoint.y + runExtension.y,
    },
    { // bottom right
      x: baselineStartPoint.x - runExtension.x,
      y: baselineStartPoint.y - runExtension.y,
    },
  ];

  // top point 
  const detectionMidlineStartPoint = {
    x: (detectionArea[0].x + detectionArea[3].x) / 2,
    y: (detectionArea[0].y + detectionArea[3].y) / 2,
  };

  // bottom point
  const detectionMidlineEndPoint = {
    x: (detectionArea[1].x + detectionArea[2].x) / 2,
    y: (detectionArea[1].y + detectionArea[2].y) / 2,
  };

  // show which direction the tile is facing away from its anchor point
  const facingIndicator = {
    x: anchorPoint.x - backShift.x * 0.5,
    y: anchorPoint.y - backShift.y * 0.5,
  };

  let normal;
  let startPoint;
  let endPoint;
  if (facing === "south east") {
    normal = { x: 0, y: 1 };
    startPoint = { x: smallestX, y: anchorPoint.y };
    endPoint = { x: largestX, y: anchorPoint.y };
  } else {
    normal = { x: -1, y: 0 };
    startPoint = { x: anchorPoint.x, y: smallestY };
    endPoint = { x: anchorPoint.x, y: largestY };
  }

  return {
    length,
    depth,
    anchorPoint,
    startPoint,
    endPoint,
    normal,
    baselineStartPoint,
    baselineEndPoint,
    backStartPoint,
    backEndPoint,
    detectionArea,
    detectionMidlineStartPoint,
    detectionMidlineEndPoint,
    facingIndicator,
  };
}

// return the approximative visual anchor point of a placeable mesh , different from the document anchor point.
export function getSpriteAnchorPoint(mesh) {
  const footprint = getMeshGeometry(mesh);
  return footprint.bottomPoint;
}

// draw mesh height axis line
function getMeshRiseVector(mesh) {
  const meshMatrix = new PIXI.Matrix();
  meshMatrix.setTransform(0, 0, 0, 0,
    mesh.scale.x, mesh.scale.y, mesh.rotation, mesh.skew.x, mesh.skew.y);
  return meshMatrix.apply({ x: 0, y: -mesh.texture.height });
}

//draw a box containing a sprite mesh with variable height ( tokens or block shaped tiles )
export function drawBlockBoundaries(object) {
  cleanupNamedLines("blockBoundaryLine");
  cleanupNamedLines("boundaryLine");
  if (!object?.mesh?.texture) return;
  const rhombus = getMeshGeometry(object.mesh);
  const riseVector = getMeshRiseVector(object.mesh);

  const boundaries = new PIXI.Graphics();
  boundaries.name = "blockBoundaryLine";

  drawRhombusEdges(boundaries, rhombus, { x: 0, y: 0 }, 0.9);

  boundaries.lineStyle(2, 0x00ff00, 0.9);
  for (const point of [rhombus.topPoint, rhombus.rightPoint, rhombus.bottomPoint, rhombus.leftPoint]) {
    boundaries.moveTo(point.x, point.y);
    boundaries.lineTo(point.x + riseVector.x, point.y + riseVector.y);
  }

  drawRhombusEdges(boundaries, rhombus, riseVector, 0.45);
  drawAnchorPoint(boundaries, rhombus.bottomPoint);

  canvas.stage.addChild(boundaries);
}

// draw an iso box footprint 
function drawRhombusEdges(boundaries, rhombus, riseVector, alpha) {
  const topPoint = { x: rhombus.topPoint.x + riseVector.x, y: rhombus.topPoint.y + riseVector.y };
  const rightPoint = { x: rhombus.rightPoint.x + riseVector.x, y: rhombus.rightPoint.y + riseVector.y };
  const bottomPoint = { x: rhombus.bottomPoint.x + riseVector.x, y: rhombus.bottomPoint.y + riseVector.y };
  const leftPoint = { x: rhombus.leftPoint.x + riseVector.x, y: rhombus.leftPoint.y + riseVector.y };
  boundaries.lineStyle(2, 0xff0000, alpha);
  boundaries.moveTo(rightPoint.x, rightPoint.y);
  boundaries.lineTo(bottomPoint.x, bottomPoint.y);
  boundaries.moveTo(topPoint.x, topPoint.y);
  boundaries.lineTo(leftPoint.x, leftPoint.y);
  boundaries.lineStyle(2, 0x0000ff, alpha);
  boundaries.moveTo(topPoint.x, topPoint.y);
  boundaries.lineTo(rightPoint.x, rightPoint.y);
  boundaries.moveTo(leftPoint.x, leftPoint.y);
  boundaries.lineTo(bottomPoint.x, bottomPoint.y);
}

// draw anchor dot
function drawAnchorPoint(boundaries, anchorPoint) {
  boundaries.lineStyle(2, 0xff69b4, 1);
  boundaries.beginFill(0xff69b4);
  boundaries.drawCircle(anchorPoint.x, anchorPoint.y, 7);
  boundaries.endFill();
}

// return an array of objects containing instructions that can be iterated over for drawPlaceableGeometry() , used together to draw 
// debug boxes around placeables , or visual UI elements to help users configure depth sortable placeables on the canvas.
export function getPlaceableGeometry(mesh, shape, facing) {
  const GREEN = 0x00ff00;

  // action models: each returns one drawing step for drawPlaceableGeometry()
  const lineStyle = (width, alpha) => ({ action: "lineStyle", width, color: GREEN, alpha });
  const beginFill = (alpha) => ({ action: "beginFill", color: GREEN, alpha });
  const endFill = () => ({ action: "endFill" });
  const moveTo = (point) => ({ action: "moveTo", point });
  const lineTo = (point) => ({ action: "lineTo", point });
  const closePath = () => ({ action: "closePath" });
  const drawCircle = (point, radius) => ({ action: "drawCircle", point, radius });

  // small composers built from the action models
  const tracePath = (points, width, alpha) => {
    const steps = [lineStyle(width, alpha), moveTo(points[0])];
    for (const point of points.slice(1)) steps.push(lineTo(point));
    steps.push(closePath());
    return steps;
  };
  const drawLine = (fromPoint, toPoint, width, alpha) => [
    lineStyle(width, alpha),
    moveTo(fromPoint),
    lineTo(toPoint),
  ];
  const drawAnchorDot = (point) => [
    lineStyle(2, 1),
    beginFill(1),
    drawCircle(point, 7),
    endFill(),
  ];

  const parallelogram = getMeshGeometry(mesh);
  const parallelogramPoints = parallelogram.points;

  // for placables with a facing value , a tile that represent a wall in game
  if (shape === "wall") {
    const dimensions = getWallDimensions(mesh, facing);
    if (dimensions) {
      return [
        lineStyle(2, 0.9),
        beginFill(0.08),
        moveTo(dimensions.detectionArea[0]), // top right corner
        lineTo(dimensions.detectionArea[1]), // top left corner
        lineTo(dimensions.detectionArea[2]), // bottom left corner
        lineTo(dimensions.detectionArea[3]), // bottom right corner
        closePath(),
        endFill(),
        ...drawLine(dimensions.detectionMidlineStartPoint, dimensions.detectionMidlineEndPoint, 2, 0.4),
        ...drawLine(dimensions.anchorPoint, dimensions.facingIndicator, 2, 0.4),
        ...drawAnchorDot(dimensions.anchorPoint),
      ];
    }
  }

  // for for everything else, its simply a box 
  const riseVector = getMeshRiseVector(mesh);
  const risenPoints = parallelogramPoints.map((point) => ({
    x: point.x + riseVector.x,
    y: point.y + riseVector.y,
  }));

  const steps = [...tracePath(parallelogramPoints, 2, 0.9)];
  for (let i = 0; i < parallelogramPoints.length; i++) {
    steps.push(...drawLine(parallelogramPoints[i], risenPoints[i], 2, 0.9));
  }
  steps.push(...tracePath(risenPoints, 2, 0.45));
  steps.push(...drawAnchorDot(parallelogram.bottomPoint));
  return steps;
}

// iterate over the an array of istructuctions provided by getPlaceableGeometry() , create a shape and return it to be used by renderPlaceableGeometry()
export function drawPlaceableGeometry(steps) {
  const shape = new PIXI.Graphics();
  for (const step of steps) {
    switch (step.action) {
      case "lineStyle":
        shape.lineStyle(step.width, step.color, step.alpha);
        break;
      case "beginFill":
        shape.beginFill(step.color, step.alpha);
        break;
      case "endFill":
        shape.endFill();
        break;
      case "moveTo":
        shape.moveTo(step.point.x, step.point.y);
        break;
      case "lineTo":
        shape.lineTo(step.point.x, step.point.y);
        break;
      case "closePath":
        shape.closePath();
        break;
      case "drawCircle":
        shape.drawCircle(step.point.x, step.point.y, step.radius);
        break;
      default:
        console.warn(`drawPlaceableGeometry: unknown action "${step.action}"`);
    }
  }
  return shape;
}

let placeableShapeList = [];

// take an array of sortableSprites, and render boxes or walls footprints if the sortableSprites have a facing value , otherwise draw a box around them
export function renderPlaceableGeometry(sortableSprites) {
  clearPlaceableGeometry();
  for (const sprite of sortableSprites) {
    if (!sprite?.mesh?.texture) continue;
    const facing = sprite.isFacing();
    const shape =
      facing === "south west" || facing === "south east" ? "wall" : "box";
    const steps = getPlaceableGeometry(sprite.mesh, shape, facing);
    const drawnShape = drawPlaceableGeometry(steps);
    drawnShape.name = sprite.id;
    canvas.stage.addChild(drawnShape);
    placeableShapeList.push(drawnShape);
  }
}

// clear all the pixi drawings in placeableShapeList
export function clearPlaceableGeometry() {
  for (const shape of placeableShapeList) {
    if (!shape.destroyed) shape.destroy();
  }
  placeableShapeList = [];
}

// window.getWallDimensions = getWallDimensions;
// window.getMeshGeometry = getMeshGeometry;
// ------------------------------------------------------------------
// Texture outline tracing.
//
// Reads a texture's alpha channel, traces the outline of its solid
// art, and simplifies that outline into polygons. Used by the fog
// holes in isometric-vision.js; the same polygons are the basis
// for polygon-containment depth sorting.
// ------------------------------------------------------------------

// Traced outlines, cached per texture so each texture traces once.
const outlineCache = new WeakMap();

// A mesh's art outline as stage-local polygons. Falls back to the
// mesh bounds rectangle when the texture cannot be traced, with
// the reason in fallback.
// mesh: PIXI.Sprite -> { polygons: Point[][], fallback: string|null }
export function meshOutlineStagePolygons(mesh) {
  const outline = traceTextureOutline(mesh.texture);
  if (!outline.loops) return { polygons: [meshBoundsStagePolygon(mesh)], fallback: outline.reason };
  const anchor = mesh.anchor ?? { x: 0.5, y: 0.5 };
  const polygons = outline.loops.map((loop) => loop.map((point) => {
    const localPoint = new PIXI.Point(
      point.x - anchor.x * outline.width,
      point.y - anchor.y * outline.height
    );
    return canvas.stage.toLocal(mesh.toGlobal(localPoint));
  }));
  return { polygons, fallback: null };
}

// The mesh's world bounds as one stage-local polygon.
// mesh: PIXI.Sprite -> Point[]
function meshBoundsStagePolygon(mesh) {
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
  const cachedOutline = outlineCache.get(texture);
  if (cachedOutline
    && cachedOutline.baseWidth === baseTexture.width
    && cachedOutline.baseHeight === baseTexture.height
    && cachedOutline.rotate === texture.rotate) {
    return { loops: cachedOutline.loops, width: cachedOutline.width, height: cachedOutline.height, reason: null };
  }
  const alphaGrid = readTextureAlpha(texture);
  if (!alphaGrid.alpha) return fail(alphaGrid.reason);
  const orientedGrid = orientAlphaGrid(alphaGrid, texture.rotate);
  if (!orientedGrid) return fail("unsupported texture rotation " + texture.rotate);
  const tracedLoops = traceAlphaOutline(orientedGrid);
  if (tracedLoops.length === 0) return fail("no opaque pixels");
  const swapsAxes = texture.rotate
    ? TEXTURE_ORIENTATION_AXES[texture.rotate].horizontalAxis.x === 0
    : false;
  const frameSize = {
    width: swapsAxes ? texture.frame.height : texture.frame.width,
    height: swapsAxes ? texture.frame.width : texture.frame.height,
  };
  const pointScale = {
    x: frameSize.width / orientedGrid.width,
    y: frameSize.height / orientedGrid.height,
  };
  const loops = tracedLoops.map((loop) => simplifyOutlineLoop(loop)
    .map((point) => new PIXI.Point(point.x * pointScale.x, point.y * pointScale.y)));
  outlineCache.set(texture, {
    loops,
    width: frameSize.width,
    height: frameSize.height,
    baseWidth: baseTexture.width,
    baseHeight: baseTexture.height,
    rotate: texture.rotate,
  });
  return { loops, width: frameSize.width, height: frameSize.height, reason: null };
}

// Reads a texture's alpha channel into a sampled grid.
// texture: PIXI.Texture -> { alpha: Uint8Array|null, width: number, height: number, reason: string|null }
function readTextureAlpha(texture) {
  const fail = (reason) => ({ alpha: null, width: 0, height: 0, reason });
  try {
    const source = texture.baseTexture.resource?.source;
    if (!source || source.complete === false) return fail("image not loaded");
    const frame = texture.frame;
    const sampleScale = Math.min(1, OUTLINE_TRACE_CONFIG.sampleCap / Math.max(frame.width, frame.height));
    const gridSize = {
      width: Math.max(1, Math.round(frame.width * sampleScale)),
      height: Math.max(1, Math.round(frame.height * sampleScale)),
    };
    const sampleCanvas = document.createElement("canvas");
    sampleCanvas.width = gridSize.width;
    sampleCanvas.height = gridSize.height;
    const context = sampleCanvas.getContext("2d");
    if (!context) return fail("no 2d canvas");
    context.drawImage(source, frame.x, frame.y, frame.width, frame.height, 0, 0, gridSize.width, gridSize.height);
    const pixels = context.getImageData(0, 0, gridSize.width, gridSize.height).data;
    const alpha = new Uint8Array(gridSize.width * gridSize.height);
    for (let index = 0; index < alpha.length; index++) alpha[index] = pixels[index * 4 + 3];
    return { alpha, width: gridSize.width, height: gridSize.height, reason: null };
  } catch (error) {
    return fail("pixel read failed");
  }
}

// Re-orients a sampled alpha grid into displayed orientation.
// alphaGrid: { alpha: Uint8Array, width: number, height: number },
// rotate: number -> { alpha: Uint8Array, width: number, height: number }|null
export function orientAlphaGrid(alphaGrid, rotate) {
  if (!rotate) return alphaGrid;
  if (!Number.isInteger(rotate) || rotate < 0 || rotate > 15 || rotate % 2 !== 0) return null;
  const orientationAxes = TEXTURE_ORIENTATION_AXES[rotate];
  const swapsAxes = orientationAxes.horizontalAxis.x === 0;
  const orientedGrid = {
    width: swapsAxes ? alphaGrid.height : alphaGrid.width,
    height: swapsAxes ? alphaGrid.width : alphaGrid.height,
    alpha: null,
  };
  orientedGrid.alpha = new Uint8Array(orientedGrid.width * orientedGrid.height);
  const sourceOffset = {
    x: (orientationAxes.horizontalAxis.x < 0 ? orientedGrid.width - 1 : 0)
      + (orientationAxes.verticalAxis.x < 0 ? orientedGrid.height - 1 : 0),
    y: (orientationAxes.horizontalAxis.y < 0 ? orientedGrid.width - 1 : 0)
      + (orientationAxes.verticalAxis.y < 0 ? orientedGrid.height - 1 : 0),
  };
  for (let displayedY = 0; displayedY < orientedGrid.height; displayedY++) {
    for (let displayedX = 0; displayedX < orientedGrid.width; displayedX++) {
      const sourcePoint = {
        x: displayedX * orientationAxes.horizontalAxis.x
          + displayedY * orientationAxes.verticalAxis.x
          + sourceOffset.x,
        y: displayedX * orientationAxes.horizontalAxis.y
          + displayedY * orientationAxes.verticalAxis.y
          + sourceOffset.y,
      };
      orientedGrid.alpha[displayedY * orientedGrid.width + displayedX] =
        alphaGrid.alpha[sourcePoint.y * alphaGrid.width + sourcePoint.x];
    }
  }
  return orientedGrid;
}

// Traces the outer outline of each solid region in an alpha grid.
// alphaGrid: { alpha: Uint8Array, width: number, height: number } -> Point[][]
export function traceAlphaOutline(alphaGrid) {
  const solidGrid = new Uint8Array(alphaGrid.width * alphaGrid.height);
  for (let index = 0; index < alphaGrid.alpha.length; index++) {
    solidGrid[index] = alphaGrid.alpha[index] > OUTLINE_TRACE_CONFIG.alphaThreshold ? 1 : 0;
  }
  const doneGrid = new Uint8Array(alphaGrid.width * alphaGrid.height);
  const loops = [];
  for (let y = 0; y < alphaGrid.height; y++) {
    for (let x = 0; x < alphaGrid.width; x++) {
      if (!solidGrid[y * alphaGrid.width + x] || doneGrid[y * alphaGrid.width + x]) continue;
      if (!isBoundaryPixel(solidGrid, alphaGrid, x, y)) continue;
      const loop = traceOneBoundaryLoop(solidGrid, alphaGrid, x, y);
      markComponentDone(solidGrid, alphaGrid, x, y, doneGrid);
      if (loop.length >= 3) loops.push(loop);
      if (loops.length >= OUTLINE_TRACE_CONFIG.maxOutlineLoops) return loops;
    }
  }
  return loops;
}

// True when a solid pixel touches background or the image edge.
// solidGrid: Uint8Array, gridSize: { width, height }, x/y: number -> boolean
function isBoundaryPixel(solidGrid, gridSize, x, y) {
  for (const direction of BOUNDARY_WALK_DIRECTIONS) {
    const neighbourPoint = { x: x + direction.x, y: y + direction.y };
    if (neighbourPoint.x < 0 || neighbourPoint.y < 0
      || neighbourPoint.x >= gridSize.width || neighbourPoint.y >= gridSize.height
      || !solidGrid[neighbourPoint.y * gridSize.width + neighbourPoint.x]) return true;
  }
  return false;
}

// Walks one solid region's boundary, clockwise (Moore neighbours).
// solidGrid: Uint8Array, gridSize: { width, height },
// startX/startY: number -> Point[]
function traceOneBoundaryLoop(solidGrid, gridSize, startX, startY) {
  const loop = [{ x: startX, y: startY }];
  const currentPoint = { x: startX, y: startY };
  let backDirection = 4; // entered the start pixel from the west
  let firstNextPoint = null;
  const maxSteps = gridSize.width * gridSize.height * 4 + 100; // safety cap
  for (let step = 0; step < maxSteps; step++) {
    const nextPoint = nextBoundaryPixel(solidGrid, gridSize, currentPoint, backDirection);
    if (!nextPoint) break;
    const backAtStart = currentPoint.x === startX && currentPoint.y === startY;
    if (backAtStart && firstNextPoint
      && nextPoint.x === firstNextPoint.x && nextPoint.y === firstNextPoint.y) break;
    if (backAtStart && !firstNextPoint) firstNextPoint = nextPoint;
    loop.push(nextPoint);
    backDirection = (nextPoint.direction + 4) % 8;
    currentPoint.x = nextPoint.x;
    currentPoint.y = nextPoint.y;
  }
  const lastPoint = loop[loop.length - 1];
  if (loop.length > 1 && lastPoint.x === startX && lastPoint.y === startY) loop.pop();
  return loop;
}

// The next solid neighbour, scanning clockwise from the backtrack.
// solidGrid: Uint8Array, gridSize: { width, height },
// currentPoint: Point, backDirection: number -> { x, y, direction }|null
function nextBoundaryPixel(solidGrid, gridSize, currentPoint, backDirection) {
  for (let step = 1; step <= 8; step++) {
    const direction = (backDirection + step) % 8;
    const neighbourPoint = {
      x: currentPoint.x + BOUNDARY_WALK_DIRECTIONS[direction].x,
      y: currentPoint.y + BOUNDARY_WALK_DIRECTIONS[direction].y,
    };
    if (neighbourPoint.x < 0 || neighbourPoint.y < 0
      || neighbourPoint.x >= gridSize.width || neighbourPoint.y >= gridSize.height) continue;
    if (!solidGrid[neighbourPoint.y * gridSize.width + neighbourPoint.x]) continue;
    return { x: neighbourPoint.x, y: neighbourPoint.y, direction };
  }
  return null;
}

// Marks a whole solid region as done (flood fill), so it traces once.
// solidGrid/doneGrid: Uint8Array, gridSize: { width, height },
// startX/startY: number -> void
function markComponentDone(solidGrid, gridSize, startX, startY, doneGrid) {
  const stack = [{ x: startX, y: startY }];
  doneGrid[startY * gridSize.width + startX] = 1;
  while (stack.length) {
    const currentPoint = stack.pop();
    for (const direction of BOUNDARY_WALK_DIRECTIONS) {
      const neighbourPoint = {
        x: currentPoint.x + direction.x,
        y: currentPoint.y + direction.y,
      };
      if (neighbourPoint.x < 0 || neighbourPoint.y < 0
        || neighbourPoint.x >= gridSize.width || neighbourPoint.y >= gridSize.height) continue;
      const neighbourIndex = neighbourPoint.y * gridSize.width + neighbourPoint.x;
      if (!solidGrid[neighbourIndex] || doneGrid[neighbourIndex]) continue;
      doneGrid[neighbourIndex] = 1;
      stack.push(neighbourPoint);
    }
  }
}

// Simplifies a closed outline loop, capping its point count.
// loop: Point[] -> Point[]
export function simplifyOutlineLoop(loop) {
  if (loop.length <= 2) return loop.slice();
  const closedLoop = loop.concat([loop[0]]);
  let tolerance = OUTLINE_TRACE_CONFIG.simplifyTolerance;
  let simplifiedLoop = fitCurve(closedLoop, tolerance);
  while (simplifiedLoop.length > OUTLINE_TRACE_CONFIG.maxOutlinePoints
    && tolerance < OUTLINE_TRACE_CONFIG.maxSimplifyTolerance) {
    tolerance *= 2;
    simplifiedLoop = fitCurve(closedLoop, tolerance);
  }
  simplifiedLoop.pop();
  return simplifiedLoop;
}

// Fits a simpler curve to a point list: keeps the points that
// hold the line's shape, drops points within tolerance of a
// straight line. (The Ramer-Douglas-Peucker algorithm.)
// points: Point[], tolerance: number -> Point[]
function fitCurve(points, tolerance) {
  const keepPoint = new Uint8Array(points.length);
  keepPoint[0] = 1;
  keepPoint[points.length - 1] = 1;
  const segmentStack = [{ startIndex: 0, endIndex: points.length - 1 }];
  while (segmentStack.length) {
    const segment = segmentStack.pop();
    let maxDistance = 0;
    let maxDistanceIndex = -1;
    for (let index = segment.startIndex + 1; index < segment.endIndex; index++) {
      const distance = pointToSegmentDistance(
        points[index], points[segment.startIndex], points[segment.endIndex]
      );
      if (distance > maxDistance) {
        maxDistance = distance;
        maxDistanceIndex = index;
      }
    }
    if (maxDistance > tolerance && maxDistanceIndex > 0) {
      keepPoint[maxDistanceIndex] = 1;
      segmentStack.push(
        { startIndex: segment.startIndex, endIndex: maxDistanceIndex },
        { startIndex: maxDistanceIndex, endIndex: segment.endIndex }
      );
    }
  }
  return points.filter((point, index) => keepPoint[index]);
}

// Distance from a point to the closest point on a segment.
// point/segmentStart/segmentEnd: Point -> number
export function pointToSegmentDistance(point, segmentStart, segmentEnd) {
  const segmentVector = {
    x: segmentEnd.x - segmentStart.x,
    y: segmentEnd.y - segmentStart.y,
  };
  const lengthSquared = segmentVector.x * segmentVector.x
    + segmentVector.y * segmentVector.y;
  if (lengthSquared === 0) {
    return Math.hypot(point.x - segmentStart.x, point.y - segmentStart.y);
  }
  let segmentFraction = ((point.x - segmentStart.x) * segmentVector.x
    + (point.y - segmentStart.y) * segmentVector.y) / lengthSquared;
  segmentFraction = Math.max(0, Math.min(1, segmentFraction));
  const closestPoint = {
    x: segmentStart.x + segmentFraction * segmentVector.x,
    y: segmentStart.y + segmentFraction * segmentVector.y,
  };
  return Math.hypot(point.x - closestPoint.x, point.y - closestPoint.y);
}

// True when a point lies inside a polygon (ray casting: count how
// many polygon edges a ray from the point crosses; odd is inside).
// point: Point, polygon: Point[] -> boolean
export function pointInPolygon(point, polygon) {
  let inside = false;
  for (let index = 0, previousIndex = polygon.length - 1;
    index < polygon.length;
    previousIndex = index++) {
    const currentPoint = polygon[index];
    const previousPoint = polygon[previousIndex];
    const crossesRayHeight = (currentPoint.y > point.y) !== (previousPoint.y > point.y);
    if (!crossesRayHeight) continue;
    const crossingX = previousPoint.x
      + (point.y - previousPoint.y)
      * (currentPoint.x - previousPoint.x)
      / (currentPoint.y - previousPoint.y);
    if (point.x < crossingX) inside = !inside;
  }
  return inside;
}


// Axis-aligned bounds of a point list.
// points: Point[] -> { minX, maxX, minY, maxY }
export function polygonBounds(points) {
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
