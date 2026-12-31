/** @fileoverview 已发布模型的配额、启停与删除。 */
import type { ModelDeployment } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'
import { ref } from 'vue'

import { BizError } from '@/api/client'
import * as modeling from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'

/** 消息提示实例类型。 */
type Toast = ReturnType<typeof useToast>

/**
 * 构造删除模型服务前的确认框配置。
 * @param deployment 待删除的模型部署
 */
function removeAsk(deployment: ModelDeployment): {
  title: string
  message: string
  confirmText: string
  danger: boolean
} {
  return {
    title: `删除模型服务「${deployment.name}」？`,
    message:
      `删除后，服务地址（${deployment.code}）将立即失效，外部调用将返回 HTTP 404。` +
      '如需暂停服务，请选择「停用」。',
    confirmText: '删除服务',
    danger: true,
  }
}

/**
 * 执行异步任务并在失败时弹出错误提示。
 * @param task 待执行的异步任务
 * @param toast 消息提示实例
 */
async function attempt<T>(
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

/** 更新模型部署的请求载荷类型。 */
type DeploymentPatch = Parameters<typeof modeling.updateModelDeployment>[1]

/**
 * 提交部署更新并在检测到签名变化时二次确认。
 * @param deploymentId 部署标识
 * @param patch 更新字段
 * @param canConfirm 判断当前是否仍允许弹出确认
 * @param confirm 确认对话框实例
 */
async function save(
  deploymentId: string,
  patch: DeploymentPatch,
  canConfirm: () => boolean,
  confirm: ReturnType<typeof useConfirm>,
): Promise<ModelDeployment | null> {
  try {
    return await modeling.updateModelDeployment(deploymentId, patch)
  } catch (caught) {
    if (!(caught instanceof BizError) || caught.code !== 41435) throw caught
    if (!canConfirm()) return null
    const accepted = await confirm.ask({
      title: '新版本的调用格式有变化',
      message: '输入字段或输出格式已变化。请核对该部署的调用方已适配新版本。',
      confirmText: '已核对，切换版本',
      danger: true,
    })
    if (!accepted || !canConfirm()) return null
    return modeling.updateModelDeployment(deploymentId, {
      ...patch,
      is_signature_change_confirmed: true,
    })
  }
}

/**
 * 管理单个模型部署的更新与删除操作。
 * @param onDone 操作成功后的回调
 */
export function useDeploymentOps(onDone: () => void) {
  const isBusy = ref(false)
  const toast = useToast()
  const confirm = useConfirm()

  /**
   * 串行执行写操作并维护繁忙状态。
   * @param task 待执行的异步任务
   */
  async function run<T>(task: () => Promise<T>): Promise<T | null> {
    isBusy.value = true
    const done = await attempt(task, toast)
    isBusy.value = false
    if (done !== null) onDone()
    return done
  }

  /**
   * 经确认后删除指定模型部署。
   * @param deployment 待删除的模型部署
   */
  async function remove(deployment: ModelDeployment): Promise<void> {
    if (!(await confirm.ask(removeAsk(deployment)))) return
    const done = await run(() => modeling.deleteModelDeployment(deployment.id))
    if (done !== null) toast.success('已删除')
  }

  return {
    isBusy,
    remove,
    update: async (
      deploymentId: string,
      patch: DeploymentPatch,
      canConfirm = () => false,
    ) => {
      const done = await run(() =>
        save(deploymentId, patch, canConfirm, confirm),
      )
      if (done !== null) toast.success('已保存')
      return done
    },
  }
}
