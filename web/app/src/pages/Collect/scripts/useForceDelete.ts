/** @fileoverview 管理带引用冲突确认的两级删除流程状态。 */
import type { FieldError } from '@dt/contracts'
import { ref, type Ref } from 'vue'
import { useToast } from '@dt/ui'

import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

/** 两级删除流程对外暴露的状态与操作接口。 */
export interface ForceDelete<TargetT> {
  open: Ref<boolean>
  target: Ref<TargetT | null>
  busy: Ref<boolean>
  conflict: Ref<string | null>
  details: Ref<readonly FieldError[]>
  /** 打开一级删除确认。 */
  ask: (next: TargetT) => void
  /** 提交删除确认；force 为 true 时执行强制删除。 */
  confirm: (force: boolean) => Promise<void>
}

/**
 * 创建两级删除流程。
 * @param remove 执行删除的异步回调
 * @param conflictText 生成引用冲突提示文案的回调
 * @param done 删除成功后的收尾回调
 * @param successText 生成删除成功提示文案的回调
 */
export function useForceDelete<TargetT>(
  remove: (target: TargetT, force: boolean) => Promise<void>,
  conflictText: (target: TargetT, message: string) => string,
  done: () => Promise<void> | void,
  successText: (target: TargetT) => string = () => '已删除',
): ForceDelete<TargetT> {
  const toast = useToast()
  const open = ref(false)
  const target = ref<TargetT | null>(null) as Ref<TargetT | null>
  const busy = ref(false)
  const conflict = ref<string | null>(null)
  const details = ref<readonly FieldError[]>([])

  /**
   * 打开一级删除确认。
   * @param next 待删除目标
   */
  function ask(next: TargetT): void {
    target.value = next
    conflict.value = null
    details.value = []
    open.value = true
  }

  /**
   * 提交删除请求，发生引用冲突时进入二级确认。
   * @param force 是否强制删除
   */
  async function confirm(force: boolean): Promise<void> {
    const current = target.value
    if (current === null) return
    busy.value = true
    try {
      await remove(current, force)
      open.value = false
      toast.success(successText(current))
      await done()
    } catch (caught) {
      if (!force && caught instanceof BizError && caught.status === 409) {
        conflict.value = conflictText(current, caught.message)
        details.value = caught.details
      } else {
        toast.error(describeError(caught))
      }
    } finally {
      busy.value = false
    }
  }

  return { open, target, busy, conflict, details, ask, confirm }
}
