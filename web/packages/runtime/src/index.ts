/** @fileoverview `@dt/runtime` 运行时包的公共导出入口，统一导出几何计算、卡片外观、节点树、绑定求值、模块状态、数据源注入、交互联动及核心渲染组件。 */
export {
  computeStageGeometry,
  containerGeometry,
  designSize,
  moduleRect,
} from './dashboardGeometry'
export type {
  DesignSize,
  ModuleRect,
  NodeBox,
  StageGeometry,
} from './dashboardGeometry'
export {
  CARD_BORDER_STYLE_OPTIONS,
  bareBorderClasses,
  cardVars,
  mergeCardChrome,
  normalizeCardBorderStyle,
} from './cardVars'
export type { CardBorderStyle } from './cardVars'
export { buildNodeTree, resolveModuleConfig } from './nodeTree'
export type { GetModuleManifest, NodeTreeView, RuntimeNode } from './nodeTree'
export {
  computeModuleValues,
  applyEnumMap,
  bindingDisplayValue,
  resolveBindingSpec,
} from './moduleValues'
export type {
  BindingSlot,
  BindingValueReader,
  ModuleValues,
  ModuleValuesInput,
  ModuleValuesTally,
} from './moduleValues'
export { computeModuleStatus } from './moduleStatus'
export type { ModuleStatusInput } from './moduleStatus'
export {
  RUNTIME_DATA_KEY,
  emptyRuntimeData,
  provideRuntimeData,
  useRuntimeData,
} from './runtimeData'
export type { RuntimeDataSource } from './runtimeData'
export {
  INTERACTION_KEY,
  createInteractionRuntime,
  reconcileSetActiveGroups,
} from './interactionRuntime'
export type {
  ActiveModal,
  InitialSelection,
  InteractionNode,
  InteractionPorts,
  InteractionRuntime,
} from './interactionRuntime'
export { default as ModuleRenderer } from './ModuleRenderer.vue'
export { default as NodeModal } from './NodeModal.vue'
export { default as NodeTree } from './NodeTree.vue'
