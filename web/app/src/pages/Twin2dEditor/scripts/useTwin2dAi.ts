/**
 * @fileoverview 将 2D 孪生编辑器接入助手面板，提供读写配置、绑定、读数与保存能力。
 */
import { getModule } from '@dt/modules'

import { useAiPanel, type AiPanel } from '@/composables/useAiPanel'
import type { SaveOutcome } from '@/features/ai/saveTool'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'

import { createTwin2dSurface } from './aiSurface'
import type { Twin2dEditorSelection } from './editorSelection'
import type { Twin2dBindings } from './useTwin2dBindings'
import type { Twin2dEditorPage } from './useTwin2dEditorPage'

// 空态快捷引导语列表
export const TWIN_2D_AI_STARTERS: readonly string[] = [
  '把我选中的这几个节点接到对应的点位',
  '照着这一台，把另一台的点位接一遍',
  '这张图现在有几行没接上？都在等什么',
  '把1号水箱的标题改成冷水箱，并检查配置',
]

export const TWIN_2D_SAVE_BUSY_MESSAGE = '正在保存，请等待本次保存完成。' // 保存进行中的忙提示文案

/**
 * 创建并注册 2D 孪生编辑器的助手面板组合式状态。
 * @param page 当前页面文档状态与保存入口
 * @param binding 绑定表、写入操作与实时读数句柄
 * @param selection 画布选中状态管理器
 */
export function useTwin2dAi(
  page: Twin2dEditorPage,
  binding: Twin2dBindings,
  selection: Twin2dEditorSelection,
): AiPanel {
  /** 获取当前编辑节点 id。 */
  const nodeId = (): string => page.node.value?.id ?? ''
  return useAiPanel({
    surface: () =>
      createTwin2dSurface({
        config: () => page.doc.value?.config.value ?? null,
        patchConfig: (next) => {
          const doc = page.doc.value
          if (doc === null) throw new Error('二维孪生配置还没读出来')
          doc.commit(next)
        },
        bindings: () => binding.bindings.value,
        write: (written) => {
          page.doc.value?.endMerge()
          binding.write(written)
          page.doc.value?.endMerge()
        },
        writeMany: binding.writeMany,
        drop: binding.drop,
        nodeId,
        nodeLabel: () => {
          const node = page.node.value
          return node === null ? '' : nodeLabelOf(node, getModule)
        },
        moduleType: () => page.node.value?.moduleType ?? '',
        selection,
        read: binding.live.read,
        save: () => saveOnce(page),
        savedVersion: () => page.dashboard.value?.rowVersion ?? null,
      }),
    refId: nodeId,
  })
}

/**
 * 执行一次页面保存并返回统一结果对象。
 * @param page 当前页面状态与保存入口
 */
async function saveOnce(page: Twin2dEditorPage): Promise<SaveOutcome> {
  if (page.saving.value) {
    return { isSaved: false, message: TWIN_2D_SAVE_BUSY_MESSAGE }
  }
  const isSaved = await page.save()
  return {
    isSaved,
    message: isSaved ? null : (page.conflict.value ?? page.saveError.value),
  }
}
