/**
 * @fileoverview `@dt/modules` 测试辅助入口，提供配置控件与卡片部件一致性审计函数。
 */
export { missingConfigControls } from '../configControls'
export { missingCardParts } from '../cardParts/registry'
export {
  danglingPartConditions,
  duplicateFieldKeys,
  fieldsWithoutKindCondition,
  incompleteParts,
  strayPartSlots,
} from './cardPartsAudit'
