// Define all projection types
export let PROJECTION_TYPES = {
  'True Isometric': {
    rotation:  -30,
    skewX:      30,
    skewY:       0,
    HudAngle:   30,
    reverseRotation: 45,
    reverseSkewX:     0,
    reverseSkewY:     0,
    ratio:       Math.sqrt(3)
  },
  'Dimetric (2:1)': {
    rotation:    -45,
    skewX:    18.435,
    skewY:    18.435,
    HudAngle:  26.57,
    reverseRotation: 45,
    reverseSkewX:     0,
    reverseSkewY:     0,
    ratio:            2
  },
  'Overhead (√2:1)': {
    rotation:     -45,
    skewX:   9.735607,
    skewY:   9.735607,
    HudAngle:   35.26,
    reverseRotation: 45,
    reverseSkewX:     0,
    reverseSkewY:     0,
    ratio:  1.414213389
  },
  'Projection (3:2)': {
    rotation:    -45,
    skewX:   11.3101,
    skewY:   11.3101,
    HudAngle:  33.69,
    reverseRotation: 45,
    reverseSkewX:     0,
    reverseSkewY:     0,
    ratio:          1.5
  },
  'Game: Diablo 1': {
    rotation: -30,
    skewX:     34,
    skewY:      4,
    HudAngle:  26,
    reverseRotation: 45,
    reverseSkewX:     0,
    reverseSkewY:     0,
    ratio:       2.0503038415792987
  },
  'Game: Planescape Torment': {
    rotation: -35,
    skewX:     20,
    skewY:      0,
    HudAngle:  35,
    reverseRotation: 45,
    reverseSkewX:     0,
    reverseSkewY:     0,
    ratio:       1.428148006742114
  },
  'Custom Projection': {
    rotation: 0,
    skewX: 0,
    skewY: 0,
    HudAngle: 0,
    reverseRotation: 0,
    reverseSkewX: 0,
    reverseSkewY: 0,
    ratio: 1
  }/*,
  'Game: Fallout Style': { // -14, 39, 0, 14, 0, -39.5, 21.75, 2.0965436
    rotation: -14,
    skewX:     39,
    skewY:      0,
    HudAngle:  14,
    reverseRotation: 0,
    reverseSkewX:    -39.5,
    reverseSkewY:    21.75,
    ratio:       2.0965436
  },
  'Earthbound / Paperboy Style': {
    rotation:   0,
    skewX:    -49,
    skewY:      0,
    HudAngle:   0,
    reverseRotation: 45,
    reverseSkewX:     0,
    reverseSkewY:     0,
    ratio:       0.373884679484805
  }*/
};

// Default projection type
export let DEFAULT_PROJECTION = 'True Isometric';

// Custom projection settings
export let CUSTOM_PROJECTION = { ...PROJECTION_TYPES['Custom Projection'] };

// Current isometric constants
export let ISOMETRIC_CONST = { ...PROJECTION_TYPES[DEFAULT_PROJECTION] };

// Função para atualizar CUSTOM_PROJECTION
export function updateCustomProjection(newProjection) {
  CUSTOM_PROJECTION = { ...newProjection };
}

// Function to convert degrees to radians for all angle properties
function convertToRadians(projectionData) {
  const angleProps = ['rotation', 'skewX', 'skewY', 'HudAngle', 'reverseRotation', 'reverseSkewX', 'reverseSkewY'];
  const result = { ...projectionData };
  
  angleProps.forEach(prop => {
    result[prop] = result[prop] * Math.PI / 180;
  });
  
  return result;
}

export function updateIsometricConstants(projectionType) {
  let projection;
  
  if (projectionType === 'Custom Projection') {
    projection = CUSTOM_PROJECTION;
  } else {
    projection = PROJECTION_TYPES[projectionType] || PROJECTION_TYPES[DEFAULT_PROJECTION];
  }
  
  ISOMETRIC_CONST = convertToRadians(projection);
}

export function parseCustomProjection(customInput) {
  const values = customInput.split(',').map(val => parseFloat(val.trim()));
  
  if (values.length !== 8) {
    throw new Error('Invalid custom projection input. Must be 8 comma-separated numbers.');
  }
  
  return {
    rotation: values[0],
    skewX: values[1],
    skewY: values[2],
    HudAngle: values[3],
    reverseRotation: values[4],
    reverseSkewX: values[5],
    reverseSkewY: values[6],
    ratio: values[7]  // You might want to let the user specify this or keep it constant
  };
}

// ---------- GLOBAL CONFIG CONSTANTS ----------
export const isometricModuleConfig = {
  MODULE_ID:"isometric-perspective",
  DEBUG_PRINT:false,
  WORLD_ISO_FLAG:false,
  FOUNDRY_VERSION:0
}

// inter module compatibility
// fast flip
export const fastFlipCompatiility = {
  MODULE_ID:"fast-flip",
  TILE_MIRROR_HORIZONTAL: "tileMirrorHorizontal"
}

export const TILE_FACINGS = [
  {
    facing:'south west',
    sortingRule: "X" //  -> / x axis direction
  },
  {
    facing:'south east',
    sortingRule: "Y" //  -> \ y axis direction
  },
  {
    facing:'block',
    sortingRule: "Depth" //
  },
]

export const DEFAULT_TILE_FACING = 'south west'

export const OCCLUSION_ELEVATION_OFFSET = 1;

// How texture outlines are traced from the alpha channel.
export const OUTLINE_TRACE_CONFIG = {
  alphaThreshold: 32,       // alpha above this counts as solid art
  sampleCap: 256,           // longest sampled side, in pixels
  simplifyTolerance: 1.0,   // curve fitting tolerance, in sample pixels
  maxSimplifyTolerance: 12, // tolerance cap, so the point cap cannot run away
  maxOutlinePoints: 96,     // most points kept per traced outline
  maxOutlineLoops: 4,       // most separate outlines traced per texture
};

// Neighbour offsets for the outline boundary walk, clockwise from east.
export const BOUNDARY_WALK_DIRECTIONS = [
  { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: -1, y: 1 },
  { x: -1, y: 0 }, { x: -1, y: -1 }, { x: 0, y: -1 }, { x: 1, y: -1 },
];

// How a rotated texture's pixels map to the orientation the mesh
// displays, indexed by the PIXI texture rotate value (a flipped
// wall has rotate 12). horizontalAxis is the step in the source
// grid for one step right in the displayed grid; verticalAxis is
// the step for one step down.
export const TEXTURE_ORIENTATION_AXES = [
  { horizontalAxis: { x: 1, y: 0 }, verticalAxis: { x: 0, y: 1 } },
  { horizontalAxis: { x: 1, y: 1 }, verticalAxis: { x: -1, y: 1 } },
  { horizontalAxis: { x: 0, y: 1 }, verticalAxis: { x: -1, y: 0 } },
  { horizontalAxis: { x: -1, y: 1 }, verticalAxis: { x: -1, y: -1 } },
  { horizontalAxis: { x: -1, y: 0 }, verticalAxis: { x: 0, y: -1 } },
  { horizontalAxis: { x: -1, y: -1 }, verticalAxis: { x: 1, y: -1 } },
  { horizontalAxis: { x: 0, y: -1 }, verticalAxis: { x: 1, y: 0 } },
  { horizontalAxis: { x: 1, y: -1 }, verticalAxis: { x: 1, y: 1 } },
  { horizontalAxis: { x: 1, y: 0 }, verticalAxis: { x: 0, y: -1 } },
  { horizontalAxis: { x: 1, y: 1 }, verticalAxis: { x: 1, y: -1 } },
  { horizontalAxis: { x: 0, y: 1 }, verticalAxis: { x: 1, y: 0 } },
  { horizontalAxis: { x: -1, y: 1 }, verticalAxis: { x: 1, y: 1 } },
  { horizontalAxis: { x: -1, y: 0 }, verticalAxis: { x: 0, y: 1 } },
  { horizontalAxis: { x: -1, y: -1 }, verticalAxis: { x: -1, y: 1 } },
  { horizontalAxis: { x: 0, y: -1 }, verticalAxis: { x: -1, y: 0 } },
  { horizontalAxis: { x: 1, y: -1 }, verticalAxis: { x: -1, y: -1 } },
];

// Isometric vision tuning values.
export const ISOMETRIC_VISION_CONFIG = {
  // testVisibility tolerance, same value canTokenSeeWall uses.
  visibilityTolerance: 2,
  // Wall test points along the wall, as fractions of its length:
  // centre, then 15% either side. Wide enough for a wall seen at
  // a shallow angle down a corridor, narrow enough that a point
  // does not peek around an intersecting wall at a corner.
  wallTestFractions: [0.5, 0.35, 0.65],
  // How far each wall test point sits off the centre line, on both
  // sides along the facing normal. The wall's own Foundry segment
  // can sit on the centre line and block points exactly on it;
  // offset points clear it whichever side the segment falls on.
  wallTestSideOffset: 10,
  // Pixels shaved off every fog hole edge, so no thin sliver of
  // revealed fog shows past the art. Stage units, roughly document
  // pixels. Zero disables the shrink.
  innerOutlinePadding: 2,
};
