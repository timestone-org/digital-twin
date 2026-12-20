/** @fileoverview 孪生配置包的统一对外导出入口。 */
export {
  ANIMATION_OPERATORS,
  animationCondition,
  normalizeAnimationControls,
} from './animationControl'
export type {
  TwinAnimationControl,
  TwinAnimationValues,
} from './animationControl'
export {
  DEFAULT_MODEL_EFFECT,
  modelEffectValuesOf,
  normalizeModelEffect,
  normalizeModelEffectVariables,
  parseEffectScalar,
  resolveModelEffectScalar,
} from './modelEffectControl'
export {
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_ANCHOR_ROW_SLOTS,
  TWIN_ARROW_BINDING_KEY,
  TWIN_CONFIG_KEY,
  TWIN_CONFIG_VERSION,
  TWIN_FLOW_BINDING_KEY,
  TWIN_FLOW_ROW_SLOTS,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_PANEL_BINDING_KEY,
  TWIN_PART_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
  TWIN_VALUE_ROW_SLOTS,
  TWIN_VIEW_BINDINGS,
  anchorRowFieldKey,
  animationRowFieldKey,
  arrayRowFieldKey,
  arrowRowFieldKey,
  flowRowFieldKey,
  modelEffectRowFieldKey,
  panelRowFieldKey,
  partFieldRowFieldKey,
  partEffectRowFieldKey,
  partRowFieldKey,
} from './constants'
export type {
  TwinAnchorRowSlot,
  TwinFlowRowSlot,
  TwinRowSlot,
  TwinValueRowSlot,
} from './constants'
export {
  panelDisplayName,
  remapBindingRows,
  remapTwinBindings,
  twinBindingRows,
  twinRowCounts,
  twinRowLabels,
  twinRowsOfEntity,
  twinRowsOfModel,
} from './bindingRows'
export type { TwinBindingRow } from './bindingRows'
export { defaultCameraOf, isUsablePose, partFocusView } from './cameraSelect'
export { DASHBOARD_ROAM_KEY, type DashboardRoamPort } from './dashboardRoam'
export { DEFAULT_PANEL_STYLE } from './panelStyle'
export {
  sameVec3,
  toFrameCoords,
  toWorldCoords,
  twinFrameOrigin,
} from './coordFrame'
export type { TwinHorizontalSpan } from './coordFrame'
export { GIZMO_KINDS, gizmoTargetOf } from './gizmoTarget'
export type { TwinGizmoKind, TwinGizmoTarget } from './gizmoTarget'
export {
  FLOW_COLOR_FALLBACK,
  FLOW_KIND_COLORS,
  FLOW_KIND_OPTIONS,
  flowKindColor,
  flowKindLabel,
  flowKindToken,
} from './flowColors'
export {
  TWIN_CLIP_AXES,
  TWIN_LEGEND_GROUPS,
  clipPlaneFor,
  collectSceneLegend,
  formatMeasureDistance,
  measureDistance,
  measuredThreshold,
  screenshotFileName,
  screenshotStamp,
  searchSceneEntities,
} from './sceneTools'
export type {
  TwinClipAxis,
  TwinClipPlane,
  TwinLegendEntry,
  TwinLegendGroup,
  TwinSearchHit,
  TwinSearchSource,
} from './sceneTools'
export { flattenPanelFields } from './normalizeElements'
export type { FlatPanelField } from './normalizeElements'
export {
  DEFAULT_PANEL_STATE,
  panelFieldState,
  panelKindUsesState,
  panelStateItems,
  panelStateValuesConflict,
} from './panelState'
export type { PanelStateReading } from './panelState'
export {
  PANEL_FIELD_KINDS,
  panelFieldRatio,
  panelFieldSpan,
  panelFieldTone,
  panelKindUsesRange,
  panelKindUsesSeries,
} from './panelGraph'
export { detailPanelOf, flattenPartFields } from './partFields'
export type { FlatPartField } from './partFields'
export {
  DEFAULT_PART_EFFECT,
  MIN_PART_EFFECT_PERIOD_MS,
  MAX_PART_EFFECT_PERIOD_MS,
  effectParts,
  normalizePartEffect,
  partEffectActive,
  partEffectIntensity,
} from './partEffect'
export {
  MAX_ASSEMBLY_DEPTH,
  hasFieldedDescendant,
  partAncestors,
  partAssembly,
  partChildren,
  partDetailReachable,
  partOnParentCycle,
} from './partTree'
export type { TwinAssemblyNode } from './partTree'
export {
  finiteValue,
  normalizeColorSpec,
  normalizeHexColor,
  toFiniteNumber,
} from './sanitize'
export { normalizeTwinConfig } from './normalize'
export { normalizeFolders } from './normalizeFolders'
export type { TwinFolderHosts } from './normalizeFolders'
export {
  DEFAULT_CAMERA_FOV,
  DEFAULT_ROAM_TOUR_IDLE_DELAY_MS,
  DEFAULT_ROAM_TOUR_PAUSE_MS,
  DEFAULT_ROAM_TOUR_SEGMENT_MS,
  MAX_CAMERA_FOV,
  MAX_ROAM_TOUR_IDLE_DELAY_MS,
  MAX_ROAM_TOUR_PAUSE_MS,
  MAX_ROAM_TOUR_SEGMENT_MS,
  MIN_CAMERA_FOV,
  MIN_ROAM_TOUR_STOPS,
  normalizeFocusView,
  normalizeRoamTour,
} from './normalizeScene'
export { applyRoamEasing, interpTwinPose } from './roamPose'
export type { TwinPose } from './roamPose'
export {
  MAX_ROAM_STEP_MS,
  RoamTimeline,
  buildRoamSegments,
  roamTourStops,
} from './roamTimeline'
export type { TwinRoamPhase, TwinRoamSegment } from './roamTimeline'
export { ALWAYS_VISIBLE, NO_CLICK_LIMIT } from './normalizeRules'
export {
  DEFAULT_PART_CLICK,
  DEFAULT_PART_DETAIL,
  DEFAULT_PART_LOOK,
  DEFAULT_TINT_GRADIENT,
  normalizePartClick,
  normalizePartDetail,
  normalizePartLook,
  normalizePartTint,
} from './normalizeParts'
export {
  partAppearance,
  partTintColor,
  sameTwinValue,
  tintStopText,
  tintedParts,
} from './partTint'
export {
  TWIN_BILLBOARD_MODES,
  TWIN_COORD_FRAMES,
  TWIN_DISTANCE_REFS,
  TWIN_FADE_DIRECTIONS,
  TWIN_FOLDER_KINDS,
  TWIN_LIGHT_COLUMN_MODES,
  TWIN_LIGHT_COLUMN_RISES,
  TWIN_MODEL_EFFECT_VAR_MODES,
  TWIN_NAVIGATION_MODES,
  TWIN_PANEL_DENSITIES,
  TWIN_PANEL_FIELD_KINDS,
  TWIN_PANEL_ORIENTS,
  TWIN_PANEL_STATE_TONES,
  TWIN_PANEL_TONES,
  TWIN_PANEL_VARIANTS,
  TWIN_PART_FAR_ACTIONS,
  TWIN_PART_EFFECT_MODES,
  TWIN_PART_EFFECT_PATTERNS,
  TWIN_PART_NEAR_ACTIONS,
  TWIN_PEDESTAL_REFLECTIONS,
  TWIN_TINT_MATCHES,
  TWIN_TINT_MODES,
  TWIN_VIEWPOINT_MODES,
} from './types'
export type {
  TwinAnchor,
  TwinAnchorValue,
  TwinAnchorValues,
  TwinArrow,
  TwinArrowValue,
  TwinArrowValues,
  TwinBillboardMode,
  TwinCamera,
  TwinClickDistanceRule,
  TwinConfig,
  TwinCoordFrame,
  TwinDistanceRef,
  TwinDistanceRule,
  TwinFadeDirection,
  TwinFlowLink,
  TwinFlowValue,
  TwinFlowValues,
  TwinFocusView,
  TwinFolderKind,
  TwinLightColumn,
  TwinLightColumnMode,
  TwinLightColumnRise,
  TwinModelAnimations,
  TwinModelEffect,
  TwinModelEffectValues,
  TwinModelEffectVarControl,
  TwinModelEffectVarMode,
  TwinModelRef,
  TwinNavigationMode,
  TwinOutlineFolder,
  TwinPanel,
  TwinPanelDensity,
  TwinPanelField,
  TwinPanelFieldKind,
  TwinPanelLevel,
  TwinPanelOrient,
  TwinPanelStyle,
  TwinPanelState,
  TwinPanelStateItem,
  TwinPanelStateTone,
  TwinPanelTone,
  TwinPanelValue,
  TwinPanelValues,
  TwinPanelVariant,
  TwinPart,
  TwinPartAppearance,
  TwinPartClick,
  TwinPartColor,
  TwinPartDetail,
  TwinPartEffect,
  TwinPartEffectValues,
  TwinPartFarAction,
  TwinPartFieldValue,
  TwinPartFieldValues,
  TwinPartLook,
  TwinPartNearAction,
  TwinPartTint,
  TwinPartValue,
  TwinPartValues,
  TwinPedestal,
  TwinPedestalReflection,
  TwinRoamTour,
  TwinRoamTourSegment,
  TwinSceneEffects,
  TwinSceneValueMeta,
  TwinStarfield,
  TwinTintGradient,
  TwinTintMatch,
  TwinTintMode,
  TwinTintStop,
  TwinValueMeta,
  TwinValueState,
  TwinViewpointMode,
  TwinVisibilityFade,
  TwinVisibilityRule,
  TwinViewpointSwitcher,
  Vec3,
} from './types'
export {
  EMPTY_ANCHOR_VALUES,
  EMPTY_ARROW_VALUES,
  EMPTY_FLOW_VALUES,
  EMPTY_PANEL_VALUES,
  EMPTY_PART_FIELD_VALUES,
  EMPTY_PART_EFFECT_VALUES,
  EMPTY_PART_VALUES,
  formatAnchorText,
  formatArrowText,
  formatValueText,
  stitchAnchorValues,
  stitchArrowValues,
  stitchFlowValues,
  stitchPanelValues,
  stitchPartFieldValues,
  stitchPartEffectValues,
  stitchPartValues,
} from './twinMath'
export type { ValueFormat } from './twinMath'
export { twinSceneValues } from './sceneValues'
export type { TwinSceneValues } from './sceneValues'
export { TWIN_CONFIG_ISSUE_KINDS, collectTwinConfigIssues } from './issues'
export type { TwinConfigIssue, TwinConfigIssueKind } from './issues'
