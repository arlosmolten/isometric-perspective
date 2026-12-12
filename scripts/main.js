import { isometricModuleConfig } from "./consts.js";

import {
  createTokenIsometricTab,
  addPrecisionTokenArtListener,
  initTokenForm,
  handleCreateToken,
  handleUpdateToken,
  handleRefreshToken,
} from "./token.js";

import {
  createTileIsometricTab,
  initTileForm,
  handleCreateTile,
  handleDeleteTile,
  addDepthSortControls,
  closeConfig,
  createTileIsometricPaletteConfig,
} from "./tile.js";

import {
  handleRenderTokenHUD,
  handleRenderTileHUD,
  handleRenderDrawingHUD,
} from "./hud.js";

import {
  isoDepthSortTileMixin,
  isoDepthSortTokenMixin,
  applyDepthSort,
  sortTestOcclusion,
} from "./autosorting.js";

import {
  registerDynamicTileConfig,
  increaseTilesOpacity,
  decreaseTilesOpacity,
} from "./dynamictile.js";

import {
  applyIsometricPerspective,
  applyBackgroundTransformation,
} from "./transform.js";
import {
  updateIsometricConstants,
  parseCustomProjection,
  updateCustomProjection,
  PROJECTION_TYPES,
  DEFAULT_PROJECTION,
  CUSTOM_PROJECTION,
} from "./consts.js";
import { ISOMETRIC_CONST } from "./consts.js";
import { isoToCartesian, cartesianToIso } from "./utils.js";

import { registerOcclusionConfig } from "./occlusion.js";
import { addWelcomeScreen } from "./welcome.js";

import { registerIsometricVision } from './isometric-vision.js';
// import { registerFogMaskWrapper } from './fogmask-graphics.js';

//import { registerOcclusionConfig } from './silhouetetoken.js';
//import { registerOcclusionConfig } from './occlusion2 v15 (cpu gpu choose).js';  // choose between cpu (working, heavy on performance) and gpu (not fully working)
//import { registerOcclusionConfig } from './occlusion2 v21 (simple test 2).js';   // different approach to solution (not fully working)
//import { registerOcclusionConfig } from './occlusion3.js';                       // has token-token occlusion (not fully working)

import {
  createSceneIsometricTab,
  initSceneForm,
  handleUpdateScene,
  handleCanvasReady,
  handleCanvasResize,
} from "./scene.js";

import { registerRuler } from "./ruler.js";

// application v2 update
const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

// Hook to register module configuration in Foundry VTT
Hooks.once("init", function () {
  // ------------- Registra as configurações do módulo -------------
  // Checkbox configuration to enable or disable isometric mode globally
  game.settings.register(
    isometricModuleConfig.MODULE_ID,
    "worldIsometricFlag",
    {
      name: game.i18n.localize("isometric-perspective.settings_main_name"), //name: "Enable Isometric Perspective",
      hint: game.i18n.localize("isometric-perspective.settings_main_hint"), //hint: "Toggle whether the isometric perspective is applied to the canvas.",
      scope: "world", // "world" = sync to db, "client" = local storage
      config: true, // false if you dont want it to show in module config
      type: Boolean, // You want the primitive class, e.g. Number, not the name of the class as a string
      default: true,
      requiresReload: true, // true if you want to prompt the user to reload
      //onChange: settings => window.location.reload() // recarrega automaticamente
    },
  );

  game.settings.register(
    isometricModuleConfig.MODULE_ID,
    "enableHeightAdjustment",
    {
      name: game.i18n.localize("isometric-perspective.settings_height_name"), //name: 'Enable Height Adjustment',
      hint: game.i18n.localize("isometric-perspective.settings_height_hint"), //hint: 'Toggle whether token sprites adjust their position to reflect their elevation',
      scope: "client",
      config: true,
      default: false,
      type: Boolean,
      requiresReload: true,
    },
  );

  game.settings.register(
    isometricModuleConfig.MODULE_ID,
    "enableTokenVisuals",
    {
      name: game.i18n.localize("isometric-perspective.settings_visuals_name"), //name: 'Enable Token Visuals',
      hint: game.i18n.localize("isometric-perspective.settings_visuals_hint"), //hint: 'Displays a circular shadow and a vertical red line to indicate token elevation. Requires "Enable Height Adjustment" to be active.',
      scope: "client",
      config: true,
      default: false,
      type: Boolean,
      requiresReload: true,
    },
  );

  game.settings.register(
    isometricModuleConfig.MODULE_ID,
    "enableOcclusionDynamicTile",
    {
      name: game.i18n.localize(
        "isometric-perspective.settings_dynamic_tile_name",
      ), //name: 'Enable Occlusion: Dynamic Tile',
      hint: game.i18n.localize(
        "isometric-perspective.settings_dynamic_tile_hint",
      ), //hint: '(BETA FEATURE. USE WITH CAUTION) Adjusts the visibility of tiles dynamically with the positioning of tokens. See how this feature works here.',
      scope: "world",
      config: false,
      default: false,
      type: Boolean,
      requiresReload: true,
    },
  );

  game.settings.register(isometricModuleConfig.MODULE_ID, "enableAutoSorting", {
    name: game.i18n.localize("isometric-perspective.settings_token_sort_name"), //name: 'Enable Automatic Token Sorting',
    hint: game.i18n.localize("isometric-perspective.settings_token_sort_hint"), //hint: '(BETA FEATURE. USE WITH CAUTION) Automatically adjusts the token\'s sort property value when moving it around the canvas.',
    scope: "world",
    config: false,
    default: false,
    type: Boolean,
    requiresReload: true,
  });

  // Dynamic tiles and depth sort simulate 3D space two ways:
  // dynamic tiles is simpler and lighter on low-end machines,
  // depth sort is automated and needs better hardware. They
  // compete, so one select picks the method instead of two
  // checkboxes that could both be on. The old checkbox
  // settings stay registered, hidden, so existing worlds
  // migrate and dynamic tiles keeps reading its own setting.
  const migratedMethod = game.settings.get(
    isometricModuleConfig.MODULE_ID, "enableAutoSorting"
  )
    ? "depthSort"
    : game.settings.get(
      isometricModuleConfig.MODULE_ID, "enableOcclusionDynamicTile"
    )
      ? "dynamicTiles"
      : "off";
  game.settings.register(
    isometricModuleConfig.MODULE_ID,
    "spaceSimulationMethod",
    {
      name: game.i18n.localize(
        "isometric-perspective.settings_space_simulation_name"
      ),
      hint: game.i18n.localize(
        "isometric-perspective.settings_space_simulation_hint"
      ),
      scope: "world",
      config: true,
      default: migratedMethod,
      type: String,
      choices: {
        off: game.i18n.localize(
          "isometric-perspective.settings_space_simulation_off"
        ),
        dynamicTiles: game.i18n.localize(
          "isometric-perspective.settings_space_simulation_dynamic_tiles"
        ),
        depthSort: game.i18n.localize(
          "isometric-perspective.settings_space_simulation_depth_sort"
        ),
      },
      requiresReload: true,
      onChange: async (method) => {
        await game.settings.set(
          isometricModuleConfig.MODULE_ID,
          "enableOcclusionDynamicTile",
          method === "dynamicTiles"
        );
        await game.settings.set(
          isometricModuleConfig.MODULE_ID,
          "enableAutoSorting",
          method === "depthSort"
        );
      },
    }
  );

  game.settings.register(
    isometricModuleConfig.MODULE_ID,
    "depthSortActiveFlag",
    {
      name: game.i18n.localize(
        "isometric-perspective.settings_toggle_depth_sort_active",
      ), //name: 'Toggle depth sorting',
      hint: game.i18n.localize(
        "isometric-perspective.settings_toggle_depth_sort_active_hint",
      ), //hint: 'Toggle depth sorting for newly created tiles while active',
      scope: "world",
      config: false,
      default: false,
      type: Boolean,
      requiresReload: false,
    },
  );

  /*
  game.settings.register(isometricModuleConfig.MODULE_ID, 'enableOcclusionTokenSilhouette', {
    name: game.i18n.localize('isometric-perspective.settings_token_silhouette_name'), //name: 'Enable Occlusion: Token Silhouette',
    hint: game.i18n.localize('isometric-perspective.settings_token_silhouette_hint'), //hint: 'Adjusts the visibility of tiles dynamically with the positioning of tokens. See how this feature works here.',
    scope: 'client',
    config: true,
    default: false,
    type: Boolean,
    requiresReload: true
  });
  */

  game.settings.register(
    isometricModuleConfig.MODULE_ID,
    "enableOcclusionTokenSilhouette",
    {
      name: game.i18n.localize(
        "isometric-perspective.settings_token_silhouette_name",
      ), //'Enable Occlusion: Token Silhouette',
      hint: game.i18n.localize(
        "isometric-perspective.settings_token_silhouette_hint",
      ), //'Adjusts the visibility of tiles dynamically with the positioning of tokens.',
      scope: "client",
      config: true,
      type: String,
      choices: {
        off: "Off",
        gpu: "GPU Mode",
        cpu1: "CPU Mode (Chunk Size 1)",
        cpu2: "CPU Mode (Chunk Size 2)",
        cpu3: "CPU Mode (Chunk Size 3)",
        cpu4: "CPU Mode (Chunk Size 4)",
        cpu6: "CPU Mode (Chunk Size 6)",
        cpu8: "CPU Mode (Chunk Size 8)",
        cpu10: "CPU Mode (Chunk Size 10)",
      },
      default: "off",
      requiresReload: true,
    },
  );

  game.settings.register(isometricModuleConfig.MODULE_ID, "showWelcome", {
    name: game.i18n.localize("isometric-perspective.settings_welcome_name"),
    hint: game.i18n.localize("isometric-perspective.settings_welcome_hint"),
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(isometricModuleConfig.MODULE_ID, "debug", {
    name: game.i18n.localize("isometric-perspective.settings_debug_name"), //name: 'Enable Debug Mode',
    hint: game.i18n.localize("isometric-perspective.settings_debug_hint"), //hint: 'Enables debug prints.',
    scope: "client",
    config: true,
    default: false,
    type: Boolean,
    requiresReload: true,
    //onChange: settings => window.location.reload()
  });

  // ------------- Registra os atalhos do módulo -------------
  game.keybindings.register(
    isometricModuleConfig.MODULE_ID,
    "increaseTilesOpacity",
    {
      name: game.i18n.localize(
        "isometric-perspective.keybindings_increase_tile_opacity",
      ), //name: 'Increase Tile Opacity',
      hint: game.i18n.localize(
        "isometric-perspective.keybindings_increase_tile_opacity_hint",
      ), //hint: 'Increases the opacity of always visible tiles.',
      editable: [{ key: "NumpadAdd", modifiers: ["Control"] }],
      onDown: () => {
        increaseTilesOpacity();
      },
      restricted: false,
      reservedModifiers: [],
      precedence: CONST.KEYBINDING_PRECEDENCE.NORMAL,
    },
  );

  game.keybindings.register(
    isometricModuleConfig.MODULE_ID,
    "decreaseTilesOpacity",
    {
      name: game.i18n.localize(
        "isometric-perspective.keybindings_decrease_tile_opacity",
      ), //name: 'Decrease Tile Opacity',
      hint: game.i18n.localize(
        "isometric-perspective.keybindings_decrease_tile_opacity_hint",
      ), //hint: 'Decreases the opacity of always visible tiles.',
      editable: [{ key: "NumpadSubtract", modifiers: ["Control"] }],
      onDown: () => {
        decreaseTilesOpacity();
      },
      restricted: false,
      reservedModifiers: [],
      precedence: CONST.KEYBINDING_PRECEDENCE.NORMAL,
    },
  );

  // ------------- Executa os hooks de funcionalidades adicionais do módulo -------------
  const spaceSimulationMethod = game.settings.get(
    isometricModuleConfig.MODULE_ID, "spaceSimulationMethod"
  );
  if (spaceSimulationMethod === "dynamicTiles") {
    registerDynamicTileConfig();
  }
  if (spaceSimulationMethod === "depthSort") {
    registerIsometricVision();
  }
  registerOcclusionConfig();

  // Define global debug print variable
  if (game.settings.get(isometricModuleConfig.MODULE_ID, "debug"))
    isometricModuleConfig.DEBUG_PRINT = true;
  else isometricModuleConfig.DEBUG_PRINT = false;

  if (game.settings.get(isometricModuleConfig.MODULE_ID, "worldIsometricFlag"))
    isometricModuleConfig.WORLD_ISO_FLAG = true;
  else isometricModuleConfig.WORLD_ISO_FLAG = false;

  isometricModuleConfig.CONST = parseInt(game.version.split(".")[0]); // Extrai a versão principal
  // registerRuler(); // testing registering the ruler in the setup hook instead , keeping this in case if a revert is needed
});

//HOOKS REGISTRATION

// Ruler
Hooks.on("setup",registerRuler);
// WelcomeScreen
Hooks.once("ready", addWelcomeScreen);
//scene configuration
Hooks.on("ready", createSceneIsometricTab);
// Hooks.on("ready", applyDepthSort);

//scene management
Hooks.on("renderSceneConfig", initSceneForm);
Hooks.on("updateScene", handleUpdateScene);
Hooks.on("canvasReady", handleCanvasReady);
Hooks.on("canvasResize", handleCanvasResize);
// Hooks.on("canvasReady", applyDepthSort); // required on 1st time scene loading

//token config
Hooks.on("ready", createTokenIsometricTab);
// disabled until a better implementation is decided
Hooks.on("renderTokenConfig", addPrecisionTokenArtListener);
Hooks.on("renderTokenConfig", initTokenForm);
Hooks.on("renderPrototypeTokenConfig", initTokenForm);

//token management
Hooks.on("createToken", handleCreateToken);
Hooks.on("updateToken", handleUpdateToken);
Hooks.on("refreshToken", handleRefreshToken);

// hud management
Hooks.on("renderTokenHUD", handleRenderTokenHUD);
Hooks.on("renderTileHUD", handleRenderTileHUD);
Hooks.on("renderDrawingHUD", handleRenderDrawingHUD);

//tile config
Hooks.on("ready", createTileIsometricTab);
Hooks.on("renderTileConfig", initTileForm);
Hooks.on("createTile", handleCreateTile);
Hooks.on("deleteTile", handleDeleteTile);
// Hooks.on("updateTile", handleUpdateTile);
Hooks.on("closeTileConfig", closeConfig);
// Hooks.on("refreshTile", handleRefreshTile);
Hooks.on("renderTilePalette", createTileIsometricPaletteConfig);
Hooks.on("getSceneControlButtons", (controls) => {
  addDepthSortControls(controls);
});

//autosorting
Hooks.on("init", () => {
  const spaceSimulationMethod = game.settings.get(
    isometricModuleConfig.MODULE_ID, "spaceSimulationMethod"
  );
  CONFIG.Token.objectClass = isoDepthSortTokenMixin(CONFIG.Token.objectClass);
  CONFIG.Tile.objectClass = isoDepthSortTileMixin(CONFIG.Tile.objectClass);
  if (spaceSimulationMethod === "depthSort") {
    sortTestOcclusion();
  }
});

/**
 * @param {----- TESTING AREA / ÁREA DE TESTES -----}
 */
// Wait for movement animation end
// const anim = foundry.canvas.animation.CanvasAnimation.getAnimation(token.animationName);
// if(anim?.promise) await anim.promise;

/*
// Hook registrations
Hooks.on('changeScene', initializeOcclusionLayer);

Hooks.on('canvasReady',  updateOcclusionLayer);
Hooks.on('canvasPan',    updateOcclusionLayer);
Hooks.on('refreshToken', updateOcclusionLayer);
Hooks.on('updateToken',  updateOcclusionLayer);
Hooks.on('updateTile',   updateOcclusionLayer);

// Module initialization
Hooks.once('ready', () => {
  if (canvas.ready) {
    initializeOcclusionLayer();
  }
});


// Global configuration for occlusion layer
const occlusionConfig = {
  layer: null,
  initialized: false
};

// Core occlusion layer initialization
function initializeOcclusionLayer() {
  // Remove existing layer if present
  if (occlusionConfig.layer) {
    canvas.stage.removeChild(occlusionConfig.layer);
    occlusionConfig.layer.destroy({ children: true });
  }

  // Create new occlusion layer
  occlusionConfig.layer = new PIXI.Container();
  occlusionConfig.layer.name = "OcclusionLayer";
  occlusionConfig.layer.eventMode = 'passive';
  occlusionConfig.layer.interactiveChildren = false;

  canvas.stage.addChild(occlusionConfig.layer);
  occlusionConfig.initialized = true;
}

// Update occlusion layer based on current scene state
function updateOcclusionLayer() {
  if (!canvas?.ready || !occlusionConfig.initialized) {
    return;
  }

  // Clear previous occlusion elements
  occlusionConfig.layer.removeChildren();

  const tokens = canvas.tokens.placeables;
  const tiles = canvas.tiles.placeables;

  tokens.forEach(token => {
    if (!token?.mesh) return;

    const intersectingTiles = tiles.filter(tile => 
      detectTextureIntersectionWithShader(token, tile)
    );

    if (intersectingTiles.length > 0) {
      const occlusionSprite = createOcclusionSprite(token, intersectingTiles);
      occlusionConfig.layer.addChild(occlusionSprite);
    }
  });
}

// Create occlusion sprite with advanced masking
function createOcclusionSprite(token, intersectingTiles) {
  const sprite = new PIXI.Sprite(token.mesh.texture.clone());

  // Copiar transformações exatamente como o token original
  sprite.position.copyFrom(token.mesh.position);
  sprite.anchor.copyFrom(token.mesh.anchor);
  sprite.rotation = token.mesh.rotation;
  sprite.scale.copyFrom(token.mesh.scale);
  sprite.alpha = token.mesh.alpha;
  
  // Aplicar shader de interseção para cada tile intersectante
  const intersectionFilters = intersectingTiles.map(tile => 
    createIntersectionFilter(token.mesh.texture, tile.mesh.texture)
  );

  sprite.filters = [
      ...intersectionFilters, 
      colorMatrixFilter, 
      outlineFilter
  ];
  sprite.eventMode = 'passive';

  return sprite;
}


// Advanced pixel intersection detection shader
const vertexShader = `
  attribute vec2 aVertexPosition;
  attribute vec2 aTextureCoord;
  uniform mat3 projectionMatrix;
  varying vec2 vTextureCoord;

  void main(void) {
    gl_Position = vec4((projectionMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
    vTextureCoord = aTextureCoord;
  }
`;

const fragmentShader = `
  precision highp float;

  uniform sampler2D tokenTexture;
  uniform sampler2D tileTexture;
  uniform vec2 textureSize;
  uniform float transparencyThreshold;

  varying vec2 vTextureCoord;

  void main(void) {
    // Amostragem das texturas nas mesmas coordenadas
    vec4 tokenPixel = texture2D(tokenTexture, vTextureCoord);
    vec4 tilePixel = texture2D(tileTexture, vTextureCoord);

    // Verificação precisa de transparência
    bool tokenTransparent = tokenPixel.a < transparencyThreshold;
    bool tileTransparent = tilePixel.a < transparencyThreshold;

    // Considerar interseção apenas se ambos não forem completamente transparentes
    if (!tokenTransparent && !tileTransparent) {
      // Cálculo de interseção com mesclagem suave
      float intersectionAlpha = min(tokenPixel.a, tilePixel.a);
      vec3 intersectionColor = mix(tokenPixel.rgb, tilePixel.rgb, 0.5);

      gl_FragColor = vec4(intersectionColor, intersectionAlpha);
    } else {
      // Manter transparência original do token
      gl_FragColor = tokenPixel;
    }
  }
`;


// Função para criar filtro de shader de interseção
function createIntersectionFilter(tokenTexture, tileTexture) {
  return new PIXI.Filter(vertexShader, fragmentShader, {
    tokenTexture: tokenTexture,
    tileTexture: tileTexture,
    textureSize: [
      tokenTexture.width,
      tokenTexture.height
    ],
    transparencyThreshold: 0.1  // Limiar de transparência ajustável
  });
}

// Função para detectar interseção de texturas usando shader
function detectTextureIntersectionWithShader(token, tile) {
  const tokenSprite = token.mesh;
  const tileSprite = tile.mesh;

  // Verificar sobreposição de bounding boxes primeiro (otimização)
  if (!isAABBIntersecting(tokenSprite, tileSprite)) 
    return false;
  
  // Criar renderTexture para análise de interseção
  const renderTexture = PIXI.RenderTexture.create({
    width: tokenSprite.width,   // Usar dimensões específicas do token
    height: tokenSprite.height
  });

  const intersectionFilter = createIntersectionFilter(
    tokenSprite.texture, 
    tileSprite.texture
  );
  
  // Criar sprite para processamento
  const intersectionSprite = new PIXI.Sprite(renderTexture);
  intersectionSprite.filters = [intersectionFilter];

  // Renderizar e analisar
  canvas.app.renderer.render(intersectionSprite, {
    renderTexture: renderTexture,
    clear: true
  });

  // Ler pixels da renderTexture
  const pixels = canvas.app.renderer.extract.pixels(renderTexture);
  
  // Contagem de pixels intersectados considerando transparência
  const totalPixels = pixels.length / 4;
  const intersectionPixels = pixels.reduce((count, pixel, index) => {
    // Verifica canal alpha e se é uma interseção significativa
    if (index % 4 === 3 && pixel > 25) {  // Canal alpha
      return count + 1;
    }
    return count;
  }, 0);

  renderTexture.destroy(true);

  // Considerar interseção se mais de 1% dos pixels forem intersectados
  return intersectionPixels / totalPixels > 0.01;
}

// Função auxiliar para verificação rápida de bounding boxes
function isAABBIntersecting(spriteA, spriteB) {
  const boundsA = spriteA.getBounds();
  const boundsB = spriteB.getBounds();

  return !(
    boundsA.right < boundsB.left || 
    boundsA.left > boundsB.right || 
    boundsA.bottom < boundsB.top || 
    boundsA.top > boundsB.bottom
  );
}









// Definição do isoOutlineFilter

const IsoOutlineVertexShader =`
  attribute vec2 aVertexPosition;
  attribute vec2 aTextureCoord;
  uniform mat3 projectionMatrix;
  varying vec2 vTextureCoord;

  void main(void) {
    gl_Position = vec4((projectionMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
    vTextureCoord = aTextureCoord;
  }
`;

const IsoOutlineFragmentShader = `
  varying vec2 vTextureCoord;

  uniform sampler2D uSampler;
  uniform float alpha;
  uniform vec2 outlineThickness;
  uniform vec4 outlineColor;
  uniform vec4 filterArea;
  uniform vec4 filterClamp;

  void main(void) {
    vec4 ownColor = texture2D(uSampler, vTextureCoord);
    vec4 curColor;
    float maxAlpha = 0.0;
    vec2 displaced;
  
    // Outline externo com mais samples e suavização
    for (float angle = 0.0; angle < 6.28318530718; angle += 0.19634954085) {  // Dividido em 32 samples
      // Múltiplas amostras em diferentes distâncias para cada ângulo
      for (float dist = 0.5; dist <= 1.0; dist += 0.25) {
        displaced.x = vTextureCoord.x + (outlineThickness.x * dist) * cos(angle);
        displaced.y = vTextureCoord.y + (outlineThickness.y * dist) * sin(angle);
        curColor = texture2D(uSampler, displaced);
        maxAlpha = max(maxAlpha, curColor.a * (1.0 - dist * 0.5));  // Peso baseado na distância
      }
    }

    // Outline interno com suavização
    float innerAlpha = 0.0;
    for (float angle = 0.0; angle < 6.28318530718; angle += 0.19634954085) {
      for (float dist = 0.25; dist <= 0.75; dist += 0.25) {
        displaced.x = vTextureCoord.x - (outlineThickness.x * dist) * cos(angle);
        displaced.y = vTextureCoord.y - (outlineThickness.y * dist) * sin(angle);
        curColor = texture2D(uSampler, displaced);
        innerAlpha = max(innerAlpha, step(curColor.a, 0.1) * (1.0 - dist * 0.5));
      }
    }
  
    float resultAlpha = max(maxAlpha, ownColor.a);
    float innerEffect = smoothstep(0.0, 0.5, innerAlpha) * ownColor.a;

    // Suaviza a transição entre cores
    vec3 color = ownColor.rgb;
    if (ownColor.a < 0.1) {
      color = outlineColor.rgb * smoothstep(0.0, 0.3, maxAlpha);
    } else if (innerEffect > 0.0) {
      color = mix(color, outlineColor.rgb, innerEffect * 0.5);
    }

    gl_FragColor = vec4(color, resultAlpha);
  }
`;

const fragmentShader22 = `
  varying vec2 vTextureCoord;

  uniform sampler2D uSampler;
  uniform float alpha;
  uniform vec2 outlineThickness;
  uniform vec4 outlineColor;
  uniform vec4 filterArea;
  uniform vec4 filterClamp;

  void main(void) {
    vec4 ownColor = texture2D(uSampler, vTextureCoord);
    vec4 curColor;
    float maxAlpha = 0.0;
    vec2 displaced;

    for (float angle = 0.0; angle < 6.28318530718; angle += 0.78539816339) {
      displaced.x = vTextureCoord.x + outlineThickness.x * cos(angle);
      displaced.y = vTextureCoord.y + outlineThickness.y * sin(angle);
      curColor = texture2D(uSampler, displaced);
      maxAlpha = max(maxAlpha, curColor.a);
    }
    float resultAlpha = max(maxAlpha, ownColor.a);
    gl_FragColor = vec4((ownColor.rgb * ownColor.a + outlineColor.rgb * (1.0 - ownColor.a)) * resultAlpha, resultAlpha);
   }
`;

// Defina a classe isoOutlineFilter
class IsoOutlineFilter extends PIXI.Filter {
  constructor(thickness = 1, color = 0x000000, alpha = 1) {
    super(IsoOutlineVertexShader, fragmentShader22);

    this.uniforms.outlineColor = new Float32Array(4);
    this.uniforms.outlineThickness = new Float32Array(2);
    this.uniforms.filterArea = new Float32Array(2);
    this.uniforms.alpha = alpha;

    this.color = color;
    this.thickness = thickness;
  }

  get alpha() { return this.uniforms.alpha; }
  set alpha(value) { this.uniforms.alpha = value; }

  get color() { return PIXI.utils.rgb2hex(this.uniforms.outlineColor); }
  set color(value) { PIXI.utils.hex2rgb(value, this.uniforms.outlineColor); }

  get thickness() { return this.uniforms.outlineThickness[0]; }
  set thickness(value) {
    const filterAreaX = this.uniforms.filterArea[0] || 1;
    const filterAreaY = this.uniforms.filterArea[1] || 1;
  
    this.uniforms.outlineThickness[0] = value / filterAreaX;
    this.uniforms.outlineThickness[1] = value / filterAreaY;
  }
}
// Adicione o isoOutlineFilter ao namespace PIXI.filters
PIXI.filters.isoOutlineFilter = IsoOutlineFilter;

// Blue ColorMatrix Filter
const colorMatrixFilter = new PIXI.ColorMatrixFilter();
colorMatrixFilter.alpha = 1;
colorMatrixFilter.matrix = [
  0.3,  0.0,  0.0,  0.0,  0.0,
  0.0,  0.3,  0.0,  0.0,  0.0,
  0.0,  0.0,  0.3,  0.0,  0.0,
  0.0,  0.0,  0.0,  1.0,  0.0
];

// Red Outline Filter with thin border
const outlineFilter = new PIXI.filters.isoOutlineFilter();
outlineFilter.thickness = 0.005;
outlineFilter.color = 0x00ff59;
*/