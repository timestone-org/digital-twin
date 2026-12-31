/** @fileoverview 在编辑器全屏预览子树中提供联动运行时，拦截跨屏跳转并展示提示。 */
import { onScopeDispose, provide, ref, watch, type Ref } from 'vue'
import type { DashboardNodePayload } from '@dt/contracts'
import {
  INTERACTION_KEY,
  createInteractionRuntime,
  type GetModuleManifest,
} from '@dt/runtime'

import { loadInteractions } from '@/features/dashboard/loadInteractions'

const JUMP_NOTICE_MS = 3200 // 跨屏跳转提示自动隐藏时长（毫秒）

/** 预览联动状态与弹窗控制接口。 */
export interface PreviewInteraction {
  /** 跨屏跳转提示语，空串表示隐藏。 */
  jumpNotice: Ref<string>
  /** 当前打开的节点弹窗状态，无弹窗时为 null。 */
  activeModal: ReturnType<typeof createInteractionRuntime>['activeModal']
  /** 关闭当前节点弹窗。 */
  closeModal: () => void
}

/** 预览联动引擎初始化输入。 */
export interface PreviewInteractionInput {
  nodes: () => readonly DashboardNodePayload[]
  getManifest: GetModuleManifest
  /** 获取草稿态外观配置。 */
  chromeJson: () => Record<string, unknown>
  /** 获取当前正在编辑的大屏 ID。 */
  dashboardId: () => string
}

/**
 * 为预览子树安装联动运行时并同步草稿联动规则。
 * @param input 节点、清单、外观配置与当前大屏 ID 的读取配置
 */
export function usePreviewInteraction(
  input: PreviewInteractionInput,
): PreviewInteraction {
  const jumpNotice = ref('')
  let noticeTimer: ReturnType<typeof setTimeout> | null = null

  /**
   * 拦截跨屏跳转并展示预览提示，目标为当前大屏时忽略。
   * @param handle 目标大屏句柄
   */
  function onNavigate(handle: string): void {
    if (handle === input.dashboardId()) return
    jumpNotice.value =
      '当前操作将跳转到其他大屏。预览模式不执行跳转，请保存后在运行页面验证。'
    if (noticeTimer !== null) clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => {
      jumpNotice.value = ''
    }, JUMP_NOTICE_MS)
  }

  const interaction = createInteractionRuntime({
    navigate: onNavigate,
    currentHandle: () => input.dashboardId(),
  })
  provide(INTERACTION_KEY, interaction)

  watch(
    () => [input.nodes(), input.chromeJson()] as const,
    ([nodes, chromeJson]) => {
      loadInteractions(interaction, chromeJson, nodes, input.getManifest)
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    if (noticeTimer !== null) clearTimeout(noticeTimer)
    noticeTimer = null
  })

  return {
    jumpNotice,
    activeModal: interaction.activeModal,
    closeModal: () => {
      interaction.closeModal()
    },
  }
}
