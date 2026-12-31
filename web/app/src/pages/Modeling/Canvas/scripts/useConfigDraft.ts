/** @fileoverview 管理参数面板未应用草稿的阻止提示与显式丢弃确认。 */
import { useConfirm } from '@dt/ui'
import type { Ref } from 'vue'
import { computed, ref } from 'vue'

import type { ConfigStatus } from './configValues'

/**
 * 跟踪参数面板草稿状态并在切换或关闭时确认是否丢弃修改。
 * @param nodeId 当前打开节点的标识引用
 */
export function useConfigDraft(nodeId: Ref<string | null>) {
  const confirm = useConfirm()
  const status = ref<ConfigStatus>({ message: '', hasDraft: false })
  const isConfirming = ref(false)
  const blockReason = computed(() =>
    status.value.hasDraft ? status.value.message || '参数草稿尚未应用' : '',
  )

  /**
   * 切换当前选中节点并清空草稿状态。
   * @param next 下一个节点标识或空值
   */
  function select(next: string | null): void {
    nodeId.value = next
    status.value = { message: '', hasDraft: false }
  }

  /**
   * 弹窗确认是否丢弃未应用草稿并在确认后切换目标节点。
   * @param next 确认后要切换到的节点标识或空值
   */
  async function confirmDiscard(next: string | null): Promise<void> {
    if (isConfirming.value) return
    isConfirming.value = true
    const original = nodeId.value
    try {
      const accepted = await confirm.ask({
        title: '丢弃未应用的参数草稿？',
        message:
          '参数草稿中存在无效或未应用的修改。关闭面板或切换节点将放弃这些修改，不影响已应用的配置。',
        confirmText: '丢弃草稿',
        cancelText: '继续编辑',
        danger: true,
      })
      if (accepted && nodeId.value === original) select(next)
    } finally {
      isConfirming.value = false
    }
  }

  /**
   * 打开指定节点参数面板，如有草稿则先确认丢弃。
   * @param id 目标节点标识
   */
  function open(id: string): void {
    if (id === nodeId.value) return
    if (status.value.hasDraft) void confirmDiscard(id)
    else select(id)
  }

  /** 关闭参数面板，如有草稿则先确认丢弃。 */
  function close(): void {
    if (status.value.hasDraft) void confirmDiscard(null)
    else select(null)
  }

  return {
    blockReason,
    open,
    close,
    hasDraft: computed(() => status.value.hasDraft),
    setStatus: (value: ConfigStatus) => {
      status.value = value
    },
    discard: () => select(null),
  }
}
