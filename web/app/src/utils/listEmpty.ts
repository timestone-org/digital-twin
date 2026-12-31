/** @fileoverview 按筛选状态生成列表空态文案的工具函数。 */
import type { DtDataViewEmpty } from '@dt/contracts'

/** 生成列表空态文案所需的输入参数。 */
export interface ListEmptyInput {
  /** 当前是否有任意筛选条件生效。 */
  isFiltered: boolean
  /** 列表展示对象的中文名称。 */
  subject: string
  /** 当前生效的搜索关键词。 */
  keyword?: string | undefined
  /** 未筛选且无数据时展示的默认空态文案。 */
  blank: DtDataViewEmpty
}

/**
 * 根据筛选状态返回对应的列表空态描述。
 * @param input 筛选状态、列表主题及默认空态配置
 */
export function listEmptyState(input: ListEmptyInput): DtDataViewEmpty {
  if (!input.isFiltered) return input.blank
  const keyword = input.keyword?.trim() ?? ''
  return {
    title: `没有匹配的${input.subject}`,
    hint:
      keyword === ''
        ? `当前筛选条件下未找到${input.subject}，请调整筛选条件。`
        : `未找到名称包含「${keyword}」的${input.subject}，请更换关键词或清空筛选条件。`,
  }
}
