/** @fileoverview 提供模型版本的改名、删除、下线与公式注册操作。 */
import type { ModelingVersionSummary } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import { ref } from 'vue'

import * as modeling from '@/api/modeling'
import { deleteModelingVersion } from '@/api/modelingWorkflow'

import { useModelingDeletion } from '../../scripts/useModelingDeletion'
import { attempt } from './useBindingOps'

/**
 * 生成模型版本下线前的确认弹窗配置。
 * @param name 模型名称
 * @param version 模型版本号
 */
function retireAsk(
  name: string,
  version: number,
): {
  title: string
  message: string
  confirmText: string
  danger: boolean
} {
  return {
    title: `下线「${name}」v${version}？`,
    message:
      '下线即归档：版本从可用列表中移除，之后可以恢复。仍有部署指向它或公式绑定它时，服务端会拒绝下线，请先切换部署、解除绑定。',
    confirmText: '下线',
    danger: true,
  }
}

/**
 * 管理模型版本的改名、删除、下线与公式注册操作。
 * @param onDone 操作成功后的回调
 */
export function useVersionOps(onDone: () => void) {
  const isBusy = ref(false)
  const toast = useToast()
  const confirm = useConfirm()
  const confirmRemoval = useModelingDeletion('version', deleteModelingVersion)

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
    rename: async (versionId: string, name: string, description: string) => {
      const done = await run(() =>
        modeling.updateModelingVersion(versionId, { name, description }),
      )
      if (done !== null) toast.success('模型名称已保存')
      return done
    },
    remove: async (row: ModelingVersionSummary) => {
      if (isBusy.value) return
      const title = `删除「${row.name}」v${row.version}？`
      const done = await run(
        async () => (await confirmRemoval(row.id, title)) || null,
      )
      if (done) toast.success('模型已删除')
    },
    retire: async (row: ModelingVersionSummary) => {
      if (!(await confirm.ask(retireAsk(row.name, row.version)))) return
      const done = await run(() => modeling.archiveModelingVersion(row.id))
      if (done !== null) toast.success('已下线')
    },
    register: async (versionId: string, fxCode: string) => {
      const done = await run(() =>
        modeling.registerModelingFormula(versionId, fxCode),
      )
      if (done !== null) {
        toast.success(
          `已建好公式「${done.formula.code}」并绑上。` +
            `到台账里给某一列写 @${done.formula.code}(…) 就能出数。`,
        )
      }
      return done
    },
  }
}
