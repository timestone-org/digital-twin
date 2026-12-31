/** @fileoverview 将分段公式草稿转换为编辑器卡片展示模型。 */

import type { BranchDraft } from './formulaText'

/** 分支输入格标识。 */
export type FieldId = string

/** 单个分支输入格的展示配置。 */
export interface FieldView {
  id: FieldId
  /** 行首提示字。 */
  tag: string
  text: string
  /** 辅助技术读取的字段名称。 */
  label: string
  placeholder: string
}

/** 单张分支或默认分支卡片的展示模型。 */
export interface CardView {
  key: string
  /** 卡片序号。 */
  at: number
  isElse: boolean
  fields: FieldView[]
}

/**
 * 将分段公式草稿转换为卡片列表。
 * @param draft 分段草稿
 */
export function toCards(draft: BranchDraft): CardView[] {
  const arms = draft.arms.map((arm, at) => ({
    key: `arm-${at}`,
    at,
    isElse: false,
    fields: [
      {
        id: `${at}.cond`,
        tag: '当',
        text: arm.cond,
        label: `第 ${at + 1} 档的条件`,
        placeholder: '如：{产量} != 0',
      },
      {
        id: `${at}.value`,
        tag: '取',
        text: arm.value,
        label: `第 ${at + 1} 档的取值`,
        placeholder: '条件成立时的取值表达式',
      },
    ],
  }))
  return [...arms, elseCard(draft.arms.length, draft.otherwise)]
}

/**
 * 生成末尾默认分支的卡片模型。
 * @param at 卡片序号
 * @param otherwise 默认取值表达式
 */
function elseCard(at: number, otherwise: string): CardView {
  return {
    key: 'else',
    at,
    isElse: true,
    fields: [
      {
        id: 'else',
        tag: '取',
        text: otherwise,
        label: '默认取值',
        placeholder: '所有条件均不成立时的取值表达式',
      },
    ],
  }
}
