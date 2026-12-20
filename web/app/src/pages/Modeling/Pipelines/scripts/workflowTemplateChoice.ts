/** @fileoverview 创建工作流时内置模板与已保存模板的选择身份。 */
/** 工作流模板选择项。 */
export interface WorkflowTemplateChoice {
  key: string
  label: string
}

const SAVED_PREFIX = 'saved:' // 已保存模板选择键前缀

/**
 * 将已保存模板标识编码为选择键。
 * @param id 已保存模板标识
 */
export function savedTemplateKey(id: string): string {
  return `${SAVED_PREFIX}${id}`
}

/**
 * 从模板选择键中提取已保存模板标识。
 * @param key 模板选择键
 */
export function savedTemplateId(key: string): string | null {
  return key.startsWith(SAVED_PREFIX) && key.length > SAVED_PREFIX.length
    ? key.slice(SAVED_PREFIX.length)
    : null
}
