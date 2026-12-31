/** @fileoverview 管理模型与公式的绑定、换绑、启停及解绑操作。 */
import type { ModelingBinding, ModelingBindingImpact } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import { ref } from 'vue'

import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import type { BindingReplacement } from './useFormulaBindingChoice'

/** 消息提示实例类型。 */
export type Toast = ReturnType<typeof useToast>

// 单条停用公式绑定确认配置
const DISABLE_CONFIRM = {
  title: '停用公式绑定？',
  message: '停用该公式绑定后，引用此公式的台账列将暂时无法取得模型计算值。',
  confirmText: '停用',
  danger: true,
}

// 单条解除公式绑定确认配置
const UNBIND_CONFIRM = {
  title: '解除公式绑定？',
  message:
    '解除公式与模型的绑定后，公式条目仍保留。引用该公式的台账列将提示模型未绑定，无法获取计算值。',
  confirmText: '解绑',
  danger: true,
}

/**
 * 生成公式绑定变更影响的台账列提示文本。
 * @param impact 绑定变更影响结果
 */
export function impactText(impact: ModelingBindingImpact): string {
  if (impact.usages.length === 0) {
    return '暂无台账列引用该公式。'
  }
  const columns = impact.usages
    .map((item) => `${item.table_code}.${item.column_key}`)
    .join('、')
  return `以下台账列的计算规则已变更。如需更新历史结果，请在对应台账中执行回填。${columns}`
}

/**
 * 执行异步操作并在失败时展示错误提示。
 * @param task 待执行的异步任务
 * @param toast 消息提示实例
 */
export async function attempt<T>(
  task: () => Promise<T>,
  toast: Toast,
): Promise<T | null> {
  try {
    return await task()
  } catch (caught) {
    toast.error(describeError(caught))
    return null
  }
}

/**
 * 提供公式绑定的创建、更新与解除操作。
 * @param onDone 操作成功后的回调
 */
export function useBindingOps(onDone: () => void) {
  const isBusy = ref(false)
  const toast = useToast()
  const confirm = useConfirm()

  /**
   * 执行带繁忙状态控制的异步操作。
   * @param task 待执行的异步任务
   */
  async function run<T>(task: () => Promise<T>): Promise<T | null> {
    isBusy.value = true
    const done = await attempt(task, toast)
    isBusy.value = false
    if (done !== null) onDone()
    return done
  }

  return {
    isBusy,
    bind: async (
      fxCode: string,
      versionId: string,
      replace?: BindingReplacement,
    ): Promise<boolean> => {
      const result = await run<ModelingBinding | ModelingBindingImpact>(() =>
        replace
          ? modeling.updateModelingBinding(replace.id, {
              model_version_id: versionId,
              is_remap_confirmed: replace.isRemapConfirmed,
            })
          : modeling.createModelingBinding({
              fx_code: fxCode,
              model_version_id: versionId,
            }),
      )
      if (result === null) return false
      if ('usages' in result) toast.success(impactText(result))
      else toast.success(`已绑定公式「${result.fx_code}」`)
      return true
    },
    update: async (
      bindingId: string,
      patch: { model_version_id?: string; is_enabled?: boolean },
    ) => {
      if (patch.is_enabled === false) {
        const accepted = await confirm.ask(DISABLE_CONFIRM)
        if (!accepted) return
      }
      const impact = await run(() =>
        modeling.updateModelingBinding(bindingId, patch),
      )
      if (impact !== null) toast.success(impactText(impact))
    },
    unbind: async (bindingId: string) => {
      if (!(await confirm.ask(UNBIND_CONFIRM))) return
      const done = await run(() => modeling.deleteModelingBinding(bindingId))
      if (done !== null) toast.success('已解绑')
    },
  }
}
