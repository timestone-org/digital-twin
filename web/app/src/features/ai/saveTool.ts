/** @fileoverview 定义并执行大屏保存工具，返回保存结果与版本号。 */

/** 保存工具成功后的返回结果。 */
export interface SaveToolResult {
  ok: true
  /** 保存后的版本号；不可用时为 null。 */
  saved_version: number | null
  note: string
}

/** 保存操作的结果描述。 */
export interface SaveOutcome {
  isSaved: boolean
  /** 失败原因；成功或无说明时为 null。 */
  message: string | null
}

/** 执行保存工具所需的外部依赖。 */
export interface SaveToolDeps {
  /** 执行页面保存动作。 */
  save: () => Promise<SaveOutcome>
  /** 获取保存后的版本号；不可用时为 null。 */
  version: () => number | null
}

const FAILED = '保存失败' // 默认失败提示
// 保存成功说明文案
const NOTE =
  '已保存完整草稿，包含此前未保存的修改。新增点位绑定将在下一次实时推送时生效。'

/**
 * 执行一次保存工具并在失败时抛出异常。
 * @param deps 保存动作与版本号读取依赖
 */
export async function runSaveTool(deps: SaveToolDeps): Promise<SaveToolResult> {
  const outcome = await deps.save()
  if (!outcome.isSaved) throw new Error(outcome.message ?? FAILED)
  return { ok: true, saved_version: deps.version(), note: NOTE }
}
