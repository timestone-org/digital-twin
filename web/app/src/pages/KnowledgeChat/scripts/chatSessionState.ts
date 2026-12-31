/** @fileoverview 已保存的对话清单与尚未完成首轮的会话。 */
import { computed, ref, shallowRef } from 'vue'
import type { KnowledgeChatSession } from '@dt/contracts'
import { useRacedFetch } from '@/composables/useRacedFetch'

/** 创建管理对话清单、当前选中项与待发布会话的状态容器。 */
export function createChatSessionState() {
  const sessions = shallowRef<KnowledgeChatSession[]>([])
  const selectedId = ref<string | null>(null)
  const pendingSession = shallowRef<KnowledgeChatSession | null>(null)
  const isCreating = ref(false)
  const creationRace = useRacedFetch()
  const current = computed(() =>
    pendingSession.value?.id === selectedId.value
      ? pendingSession.value
      : (sessions.value.find((one) => one.id === selectedId.value) ?? null),
  )
  /**
   * 就地更新当前会话的标题与版本号。
   * @param title 新的会话标题
   * @param rowVersion 最新的数据版本号
   */
  const renameInPlace = (title: string, rowVersion: number): void => {
    const one = current.value
    if (one === null) return
    const updated = { ...one, title, row_version: rowVersion }
    if (pendingSession.value?.id === one.id) pendingSession.value = updated
    sessions.value = sessions.value.map((each) =>
      each.id === one.id ? updated : each,
    )
  }
  /** 将当前选中的待发布会话纳入已保存对话清单。 */
  const publishPending = (): void => {
    const one = pendingSession.value
    if (one === null || one.id !== selectedId.value) return
    sessions.value = [
      one,
      ...sessions.value.filter((each) => each.id !== one.id),
    ]
    pendingSession.value = null
  }
  /** 取消进行中的会话创建请求并复位创建状态。 */
  const cancelCreation = (): void => {
    creationRace.cancel()
    isCreating.value = false
  }
  return {
    sessions,
    selectedId,
    pendingSession,
    current,
    isCreating,
    creationRace,
    renameInPlace,
    publishPending,
    cancelCreation,
  }
}
