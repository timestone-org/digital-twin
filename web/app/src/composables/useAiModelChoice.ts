/** @fileoverview 助手模型选择状态与会话级模型切换同步函数。 */
import { ref, type Ref } from 'vue'
import type { AssistantCapability, AssistantSession } from '@dt/contracts'

import { patchSession } from '@/api/assistant'

/** 当前选中的模型配置与思考档位。 */
export interface ModelChoice {
  profile: string
  effort: string
}

/** 创建初始的模型选择状态。 */
export function newModelChoice(): Ref<ModelChoice> {
  return ref<ModelChoice>({ profile: '', effort: '' })
}

/**
 * 若当前所选模型不在可用列表内，则回退为默认模型与默认档位。
 * @param choice 当前模型选择状态
 * @param capability 服务端能力描述，不可用时为 null
 */
export function keepInRange(
  choice: Ref<ModelChoice>,
  capability: AssistantCapability | null,
): void {
  const listed = capability?.models ?? []
  if (listed.length === 0 || choice.value.profile === '') return
  if (listed.some((one) => one.id === choice.value.profile)) return
  choice.value = {
    profile: capability?.default_model_id ?? '',
    effort: capability?.default_effort ?? '',
  }
}

/**
 * 在尚未选中模型时填充部署默认模型与默认档位。
 * @param choice 当前模型选择状态
 * @param capability 服务端能力描述，不可用时为 null
 */
export function fillDefaults(
  choice: Ref<ModelChoice>,
  capability: AssistantCapability | null,
): void {
  if (choice.value.profile !== '') return
  choice.value = {
    profile: capability?.default_model_id ?? '',
    effort: capability?.default_effort ?? '',
  }
}

/**
 * 将服务端会话记录上的模型选择同步到本地状态。
 * @param choice 当前模型选择状态
 * @param row 服务端返回的会话记录，失败时为 null
 */
export function adoptRow(
  choice: Ref<ModelChoice>,
  row: AssistantSession | null,
): void {
  if (row === null || row.model_profile === null) return
  choice.value = {
    profile: row.model_profile,
    effort: row.reasoning_effort ?? '',
  }
}

/**
 * 切换模型选择；存在会话时同步持久化到服务端并以返回记录为准。
 * @param next 目标模型选择
 * @param choice 当前模型选择状态
 * @param sessionId 当前会话标识状态，未创建时为 null
 * @param isCurrent 判定响应是否仍属于当前存活会话
 */
export async function pickModel(
  next: ModelChoice,
  choice: Ref<ModelChoice>,
  sessionId: Ref<string | null>,
  isCurrent: () => boolean = () => true,
): Promise<boolean> {
  const id = sessionId.value
  if (id === null) {
    if (isCurrent()) choice.value = next
    return isCurrent()
  }
  const row = await patchSession(id, {
    model_profile: next.profile,
    ...(next.effort === '' ? {} : { reasoning_effort: next.effort }),
  })
  if (!isCurrent()) return false
  if (row === null || row.model_profile === null)
    throw new Error('未收到模型切换确认，请检查连接后重试')
  adoptRow(choice, row)
  return true
}
