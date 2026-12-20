/** @fileoverview 助手工作面与会话装配；缓存页停用时终止回合，返回时恢复工作面。 */
import {
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  ref,
  type Ref,
} from 'vue'
import type { AssistantModelProfile } from '@dt/contracts'
import { useToast } from '@dt/ui'

import { createSession } from '@/api/assistant'
import { newComposeState, type ComposeState } from '@/composables/useAiCompose'
import {
  useAiConversation,
  type AiConversation,
} from '@/composables/useAiConversation'
import {
  adoptRow,
  newModelChoice,
  type ModelChoice,
} from '@/composables/useAiModelChoice'
import { createReplayer } from '@/composables/useAiReplayer'
import { useAiModelSelection } from '@/composables/useAiModelSelection'
import { probeAiCapability } from '@/features/ai/panelCapability'
import {
  clearSurface,
  setSurface,
  type AiSurface,
} from '@/features/ai/surfaces'

export { newComposeState, type ComposeState } from '@/composables/useAiCompose'
export type { ModelChoice } from '@/composables/useAiModelChoice'

/** 助手面板装配参数。 */
export interface AiPanelOptions {
  /** 获取当前页面的工作面句柄。 */
  surface: () => AiSurface
  /** 获取工作面关联的资源标识，未就绪时返回 null。 */
  refId: () => string | null
}

/** 助手面板对外状态与操作接口。 */
export interface AiPanel {
  /** 当前部署是否启用了助手功能。 */
  isAvailable: Ref<boolean>
  /** 当前可用的模型配置列表。 */
  models: Ref<AssistantModelProfile[]>
  /** 服务端允许上传的附件后缀列表。 */
  attachmentSuffixes: Ref<string[]>
  /** 当前会话选中的模型配置。 */
  choice: Ref<ModelChoice>
  /** 切换当前会话使用的模型配置。 */
  pickModel: (next: ModelChoice) => Promise<void>
  isPickingModel: Ref<boolean>
  isModelUnconfirmed: Ref<boolean>
  verifyModel: () => Promise<void>
  isOpen: Ref<boolean>
  sessionId: Ref<string | null>
  /** 当前页面的对话运行态。 */
  chat: AiConversation
  /** 输入区的草稿与待发附件状态。 */
  compose: ComposeState
  /** 打开面板并在首次打开时创建会话、恢复历史记录。 */
  open: () => Promise<void>
  close: () => void
}

/**
 * 装配并接入页面的 AI 助手面板状态与生命周期。
 * @param options 面板装配参数
 */
export function useAiPanel(options: AiPanelOptions): AiPanel {
  const isAvailable = ref(false)
  const models = ref<AssistantModelProfile[]>([])
  const attachmentSuffixes = ref<string[]>([])
  const choice = newModelChoice()
  const isOpen = ref(false)
  const sessionId = ref<string | null>(null)

  const surface = options.surface()
  setSurface(surface)

  const conversation = useAiConversation(
    () => sessionId.value,
    () => ({ kind: surface.kind, label: surface.label, instance: surface }),
  )
  const { send, ...modelSelection } = useAiModelSelection({
    choice,
    sessionId,
    chat: conversation,
  })
  const chat: AiConversation = { ...conversation, send }
  const compose = newComposeState()
  const replayer = createReplayer(chat)

  useSurfaceLifecycle(surface, chat, replayer.abort)

  onMounted(() => {
    void probeAiCapability({ isAvailable, models, attachmentSuffixes, choice })
  })

  const open = openerOf({
    surfaceKind: surface.kind,
    refId: options.refId,
    sessionId,
    choice,
    isOpen,
    replay: replayer.replay,
  })

  return {
    isAvailable,
    models,
    attachmentSuffixes,
    choice,
    ...modelSelection,
    isOpen,
    sessionId,
    chat,
    compose,
    open,
    close: () => {
      isOpen.value = false
    },
  }
}

/**
 * 绑定工作面的激活、停用与卸载生命周期清理逻辑。
 * @param surface 当前工作面实例
 * @param chat 当前对话运行态
 * @param abortReplay 取消历史回放的回调函数
 */
function useSurfaceLifecycle(
  surface: AiSurface,
  chat: AiConversation,
  abortReplay: () => void,
): void {
  onActivated(() => setSurface(surface))
  onDeactivated(() => {
    clearSurface(surface)
    chat.stop()
    abortReplay()
  })
  onUnmounted(() => {
    clearSurface(surface)
    abortReplay()
  })
}

/**
 * 创建打开面板的操作函数，首次打开时创建会话并恢复历史记录。
 * @param parts 打开面板所需的会话与回放依赖
 */
function openerOf(parts: {
  surfaceKind: AiSurface['kind']
  refId: () => string | null
  sessionId: Ref<string | null>
  choice: Ref<ModelChoice>
  isOpen: Ref<boolean>
  replay: (sessionId: string) => Promise<void>
}): () => Promise<void> {
  let opening = false
  return async () => {
    if (opening) return
    if (parts.sessionId.value === null) {
      opening = true
      try {
        const created = await createSession(parts.surfaceKind, parts.refId())
        parts.sessionId.value = created.id
        adoptRow(parts.choice, created)
      } catch (caught) {
        useToast().error(
          caught instanceof Error ? caught.message : '助手打不开，请稍后重试',
        )
        return
      } finally {
        opening = false
      }
    }
    parts.isOpen.value = true
    const id = parts.sessionId.value
    if (id !== null) await parts.replay(id)
  }
}
