/** @fileoverview 2D 孪生图包统一导出入口，汇总取值域、类型、归一化、诊断、几何、渲染、预置与绑定辅助接口。 */
export {
  TWIN_2D_ALIGNS,
  TWIN_2D_ANCHORS,
  TWIN_2D_ANIM_KINDS,
  TWIN_2D_BACKGROUND_FITS,
  TWIN_2D_BADGE_SHAPES,
  TWIN_2D_BORDER_STYLES,
  TWIN_2D_CONDITION_KINDS,
  TWIN_2D_CURSORS,
  TWIN_2D_DEFAULT_STATUSES,
  TWIN_2D_EDGE_MARKER_KINDS,
  TWIN_2D_EDGE_ROUTES,
  TWIN_2D_EXPR_KINDS,
  TWIN_2D_FIELD_TESTS,
  TWIN_2D_FILL_KINDS,
  TWIN_2D_FIT_MODES,
  TWIN_2D_FIXED_COLOR_SPRITES,
  TWIN_2D_FLOWS,
  TWIN_2D_GRADIENT_KINDS,
  TWIN_2D_HAS_MODES,
  TWIN_2D_ICO_SRC_KINDS,
  TWIN_2D_JUSTIFIES,
  TWIN_2D_LABEL_POSITIONS,
  TWIN_2D_MARK_ALIGN_H,
  TWIN_2D_MARK_ALIGN_V,
  TWIN_2D_MARK_KINDS,
  TWIN_2D_MARK_LABEL_POSITIONS,
  TWIN_2D_MARK_Z_ORDERS,
  TWIN_2D_NODE_FIELDS,
  TWIN_2D_NODE_ROTATIONS,
  TWIN_2D_OUTLINE_KINDS,
  TWIN_2D_PAINT_KINDS,
  TWIN_2D_PATTERNS,
  TWIN_2D_PLACEMENT_KINDS,
  TWIN_2D_POINTER_EVENTS,
  TWIN_2D_PORT_AT_KINDS,
  TWIN_2D_PORT_DIRS,
  TWIN_2D_PORT_SIDES,
  TWIN_2D_PRIM_KINDS,
  TWIN_2D_SHAPE_KINDS,
  TWIN_2D_SLOT_KINDS,
  TWIN_2D_SPRITE_IDS,
  TWIN_2D_STATES,
  TWIN_2D_STATUSES,
  TWIN_2D_STROKE_CAPS,
  TWIN_2D_STROKE_JOINS,
  TWIN_2D_TEXT_ALIGNS,
  TWIN_2D_TEXT_BASELINES,
  TWIN_2D_THRESHOLD_OPS,
  TWIN_2D_TRANSITION_PROPS,
  TWIN_2D_TXT_SRC_KINDS,
  TWIN_2D_VALUE_FORMATS,
  TWIN_2D_VEC_COORDS,
} from './kinds'
export type {
  Twin2dAlign,
  Twin2dAnchor9,
  Twin2dAnimKind,
  Twin2dBackgroundFit,
  Twin2dBadgeShape,
  Twin2dBorderStyle,
  Twin2dConditionKind,
  Twin2dCursor,
  Twin2dDefaultStatus,
  Twin2dEdgeMarkerKind,
  Twin2dEdgeRoute,
  Twin2dExprKind,
  Twin2dFieldTest,
  Twin2dFillKind,
  Twin2dFitMode,
  Twin2dFixedColorSprite,
  Twin2dFlow,
  Twin2dGradientKind,
  Twin2dHasMode,
  Twin2dIcoSrcKind,
  Twin2dJustify,
  Twin2dLabelPos,
  Twin2dMarkAlignH,
  Twin2dMarkAlignV,
  Twin2dMarkKind,
  Twin2dMarkLabelPos,
  Twin2dMarkZOrder,
  Twin2dNodeField,
  Twin2dNodeRotation,
  Twin2dOutlineKind,
  Twin2dPaintKind,
  Twin2dPattern,
  Twin2dPlacementKind,
  Twin2dPointerEvents,
  Twin2dPortAtKind,
  Twin2dPortDir,
  Twin2dPortSide,
  Twin2dPrimKind,
  Twin2dRouteKind,
  Twin2dShapeKind,
  Twin2dSide,
  Twin2dSlotKind,
  Twin2dSpriteId,
  Twin2dState,
  Twin2dStatus,
  Twin2dStrokeCap,
  Twin2dStrokeJoin,
  Twin2dTextAlign,
  Twin2dTextBaseline,
  Twin2dThresholdOp,
  Twin2dTransitionProp,
  Twin2dTxtSrcKind,
  Twin2dValueFormat,
  Twin2dVecCoord,
} from './kinds'
export type {
  Twin2dAnim,
  Twin2dBorder,
  Twin2dBorderSides,
  Twin2dBoxPrim,
  Twin2dCondition,
  Twin2dDrawPart,
  Twin2dExpr,
  Twin2dFill,
  Twin2dGradient,
  Twin2dGradientStop,
  Twin2dIcoPrim,
  Twin2dIcoSrc,
  Twin2dInset,
  Twin2dLayout,
  Twin2dLen,
  Twin2dPad,
  Twin2dPaint,
  Twin2dPlacement,
  Twin2dPrim,
  Twin2dPrimBase,
  Twin2dPrimPatch,
  Twin2dRadius,
  Twin2dRootPatch,
  Twin2dShadow,
  Twin2dShape,
  Twin2dSize,
  Twin2dStrokePass,
  Twin2dTextOutline,
  Twin2dTransition,
  Twin2dTxtPrim,
  Twin2dTxtSrc,
  Twin2dVecPrim,
} from './typesPrim'
export type {
  Twin2dCanvas,
  Twin2dConfig,
  Twin2dEdge,
  Twin2dEdgeFlow,
  Twin2dEdgeInactive,
  Twin2dEdgeLabel,
  Twin2dEdgeLabelBox,
  Twin2dEdgeMarker,
  Twin2dEdgeStyle,
  Twin2dEndpoint,
  Twin2dMark,
  Twin2dNode,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dOutline,
  Twin2dPinMarker,
  Twin2dPort,
  Twin2dPortAt,
  Twin2dSlot,
  Twin2dVariant,
  Twin2dWaypoint,
} from './types'
export {
  TWIN_2D_CONFIG_KEY,
  TWIN_2D_CONFIG_VERSION,
  TWIN_2D_DEFAULT_CANVAS_HEIGHT,
  TWIN_2D_DEFAULT_FIT_PADDING,
  TWIN_2D_DEFAULT_FLOW_SPEED,
  TWIN_2D_DEFAULT_GRID,
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_EDGE_ROW_SLOTS,
  TWIN_2D_MAX_CANVAS_SIZE,
  TWIN_2D_MAX_EXPR_DEPTH,
  TWIN_2D_MAX_FIT_PADDING,
  TWIN_2D_MAX_FLOW_SPEED,
  TWIN_2D_MAX_GRID,
  TWIN_2D_MAX_PRIM_DEPTH,
  TWIN_2D_MAX_TAG_LENGTH,
  TWIN_2D_MIN_CANVAS_SIZE,
  TWIN_2D_MIN_FIT_PADDING,
  TWIN_2D_MIN_FLOW_SPEED,
  TWIN_2D_MIN_GRID,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
  TWIN_2D_VIEW_BINDINGS,
  edgeRowFieldKey,
  nodeRowFieldKey,
  statusRowFieldKey,
} from './constants'
export type { Twin2dEdgeRowSlot } from './constants'
export {
  clamp,
  finiteOr,
  idOf,
  isRecord,
  oneOf,
  posDim,
  stringList,
  toArray,
  toFiniteNumber,
  uniqueBy,
} from './sanitize'
export { twin2dOutlinePoint } from './outline'
export { twin2dDesignSize, twin2dFitScales } from './stageFit'
export type { Twin2dBox, Twin2dFitView } from './stageFit'
export { normalizeCondition, normalizeExpr } from './normalizeExprs'
export {
  normalizeBorder,
  normalizePad,
  normalizePlacement,
  normalizeRadius,
  normalizeTransition,
  optionalLen,
} from './normalizePieces'
export { normalizePrimPatch, normalizePrims } from './normalizePrims'
export {
  normalizeEdgeStyles,
  normalizeNodeStyle,
  normalizeNodeStyles,
  normalizePort,
  normalizePorts,
  normalizeSlots,
  normalizeVariants,
} from './normalizeStyles'
export { normalizeNode, normalizeNodes } from './normalizeNodes'
export { normalizeEdges } from './normalizeEdges'
export { normalizeMark, normalizeMarks } from './normalizeMarks'
export { normalizeCanvas, normalizeTwin2dConfig } from './normalize'
export type {
  Twin2dIssue,
  Twin2dIssueCode,
  Twin2dIssueLevel,
} from './issueTypes'
export { collectTwin2dIssues } from './issues'
export type { Twin2dIssueOptions } from './issues'
export { collectTwin2dDroppedIssues } from './issuesDropped'
export {
  perimTToSide,
  perimeterPoint,
  polylineLength,
  projectToPerimT,
  resolveSide,
  sideNormal,
  wrap01,
} from './geometry'
export type { Box, PerimeterPoint, Pt } from './geometry'
export { edgePath } from './edgePath'
export type { EdgePathInput, EdgePathResult } from './edgePath'
export {
  applyNodeTransform,
  centerBoxOf,
  invertNodeTransform,
  portWorldPos,
  portWorldSide,
} from './transform'
export { sanitizeCssValue } from './cssValue'
export {
  __resetTwin2dAssets,
  configureTwin2dAssets,
  twin2dAssetsConfigured,
  twin2dIconUrl,
  twin2dImageUrl,
} from './assets'
export type { Twin2dAssetPorts } from './assets'
export { canvasBackdropStyles } from './canvasBackdrop'
export type { Twin2dBackdropStyles } from './canvasBackdrop'
export type { Twin2dSlotValues } from './expr'
export { formatSlotValue } from './format'
export type { Twin2dSlotFormat } from './format'
export type { Twin2dPerimAt } from './placement'
export { applyVariants } from './variants'
export type { Twin2dVariantCtx, Twin2dVariantResult } from './variants'
export { svgGradientDomId, svgPrimIdPrefix } from './paintVec'
export { isFixedColorSprite } from './paintText'
export type {
  Twin2dIconResolver,
  Twin2dSlotRead,
  Twin2dSlotState,
} from './paintText'
export { buildEdgeViews } from './edgeView'
export type {
  Twin2dEdgeFlowTiming,
  Twin2dEdgeLabelView,
  Twin2dEdgeLayerInput,
  Twin2dEdgePart,
  Twin2dEdgeState,
  Twin2dEdgeStrokeView,
  Twin2dEdgeView,
  Twin2dFlowInput,
} from './edgeView'
export { default as Twin2dEdgeLayer } from './render/Twin2dEdgeLayer.vue'
export { default as Twin2dIconSprite } from './render/Twin2dIconSprite.vue'
export { default as Twin2dMarkShape } from './render/Twin2dMarkShape.vue'
export { default as Twin2dNodeBox } from './render/Twin2dNodeBox.vue'
export { default as Twin2dStage } from './render/Twin2dStage.vue'
export {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_EDGE_PRESETS,
  TWIN_2D_EDGE_PRESET_DEFS,
  TWIN_2D_NODE_VARS,
  TWIN_2D_PALETTE,
  TWIN_2D_SENSOR_DEFAULT_AT,
  TWIN_2D_SENSOR_DEFS,
  mixTransparent,
  twin2dSensorIdPrefix,
  twin2dSensorPill,
  twin2dSensorSlot,
  twin2dShippedSensorPill,
} from './presets'
export type { Twin2dSensorDef, Twin2dPaletteKey } from './presets'
export {
  effectiveSlotsOf,
  twin2dBindingRows,
  twin2dRowCounts,
  twin2dRowLabels,
  twin2dRowsOfEntity,
  twin2dStyleResolver,
} from './bindingRows'
export type { Twin2dBindingRow } from './bindingRows'
export { remapTwin2dBindings } from './bindingRemap'
export { twin2dValues } from './bindingValues'
export type { Twin2dEdgeReading, Twin2dLiveValues } from './bindingValues'
