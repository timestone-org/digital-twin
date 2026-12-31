/** @fileoverview OPC UA 实例启停与重启操作封装，包含二次确认、防重入与结果提示。 */
import { useConfirm, useToast } from '@dt/ui'
import { ref, type Ref } from 'vue'
import type { OpcuaInstance } from '@dt/contracts'

import * as opcua from '@/api/opcua'
import { describeError } from '@/composables/useAsyncList'

/** 实例启停操作类型。 */
export type InstanceVerb = 'start' | 'stop' | 'restart'

// 各操作完成后的提示文案
const VERB_DONE: Record<InstanceVerb, string> = {
  start: '实例已启动',
  stop: '实例已停止',
  restart: '实例已重启',
}

/** 实例启停操作对外暴露的状态与执行方法。 */
export interface InstanceActions {
  /** 是否有操作正在进行中。 */
  pending: Ref<boolean>
  act: (instance: OpcuaInstance, verb: InstanceVerb) => Promise<void>
}

/**
 * 提供实例启动、停止与重启操作。
 * @param reload 操作成功后重新加载数据的回调
 */
export function useInstanceActions(
  reload: () => Promise<void>,
): InstanceActions {
  const toast = useToast()
  const confirm = useConfirm()
  const pending = ref(false)

  /**
   * 针对停止或重启操作弹出确认框，启动操作直接放行。
   * @param instance 目标实例
   * @param verb 操作类型
   */
  async function ask(instance: OpcuaInstance, verb: InstanceVerb) {
    if (verb === 'start') return true
    return confirm.ask({
      title: verb === 'stop' ? '停止实例' : '重启实例',
      message:
        `实例「${instance.name}」当前有 ${instance.session_count} 个上位机会话。` +
        '操作将断开所有会话，上位机需重新连接。',
      confirmText: verb === 'stop' ? '停止' : '重启',
      danger: true,
    })
  }

  /**
   * 执行实例启停或重启操作并提示结果。
   * @param instance 目标实例
   * @param verb 操作类型
   */
  async function act(instance: OpcuaInstance, verb: InstanceVerb) {
    if (pending.value) return
    pending.value = true
    try {
      if (!(await ask(instance, verb))) return
      await opcua.actOnInstance(instance.id, verb)
      toast.success(VERB_DONE[verb])
      await reload()
    } catch (caught) {
      toast.error(describeError(caught))
    } finally {
      pending.value = false
    }
  }

  return { pending, act }
}
