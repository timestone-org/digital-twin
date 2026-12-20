/**
 * @fileoverview `@dt/modules` 包公共导出入口，聚合模块注册、卡片部件、配置控件与共享工具。
 */
export {
  __resetModules,
  defineModule,
  getModule,
  listModules,
  registerModule,
  setModuleWarn,
} from './registry'
export type { ModuleWarn } from './registry'
export { registerBuiltinModules } from './registerBuiltins'
export {
  CARD_PART_KIND_KEY,
  defineCardPart,
  partConfigOf,
  partFieldKey,
} from './cardParts/define'
export {
  __resetCardParts,
  getCardPart,
  listCardParts,
  missingCardParts,
  registerCardPart,
  setCardPartWarn,
} from './cardParts/registry'
export {
  danglingPartConditions,
  duplicateFieldKeys,
  fieldsWithoutKindCondition,
  incompleteParts,
  strayPartSlots,
} from './cardParts/audit'
export { CARD_SLOT_KEYS } from './cardParts/types'
export type {
  CardCellFormat,
  CardCellView,
  CardPartDefinition,
  CardPartInput,
  CardPartMeta,
  CardPartProps,
  CardSlotKey,
} from './cardParts/types'
export type { CardPartWarn } from './cardParts/registry'
export { default as CardPartRenderer } from './cardParts/CardPartRenderer.vue'
export {
  __resetConfigControls,
  getConfigControl,
  listConfigControls,
  missingConfigControls,
  registerConfigControl,
} from './configControls'
export { METER_VAR_NAMES } from './shared/meter'
export type {
  MeterKind,
  MeterScale,
  MeterVarName,
  MeterVars,
  MeterView,
} from './shared/meter'
export { default as MeterBar } from './shared/MeterBar.vue'
export {
  bannerBackground,
  coverBackground,
  imageSourceKind,
} from './shared/background'
export type { BackgroundLayer, ImageSourceKind } from './shared/background'
export {
  __resetAssetImages,
  configureAssetImages,
  isAssetRef,
  resolveImageValue,
} from './shared/assetImage'
export type { ResolveAssetImage } from './shared/assetImage'
export {
  configDefaults,
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readText,
} from './shared/config'
export {
  CONTAINER_CONFIG_KEY,
  CONTAINER_PAD_DEFAULT_PX,
  SHOW_TITLE_CONFIG_KEY,
  TITLE_BAR_HEIGHT_PX,
  hasTitleBar,
  readContainerLayout,
  resolveContentInset,
} from './shared/container'
export type { ContainerLayout, ContentInset } from './shared/container'
export { configureReportHost } from './modules/report-view/host'
export { TABLE_EVIDENCE, type TableEvidence } from './shared/tableEvidence'
