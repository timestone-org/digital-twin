/** @fileoverview 将孪生编辑器的配置、绑定、视口与保存能力接入助手面板。 */
import { getModule } from '@dt/modules'
import type { TwinConfig } from '@dt/twin-config'

import { useAiPanel, type AiPanel } from '@/composables/useAiPanel'
import type { SaveOutcome } from '@/features/ai/saveTool'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'

import { createTwinSurface } from './aiSurface'
import type { TwinSelection } from './types'
import type { TwinEditorPage } from './useTwinEditorPage'
import type { TwinBindings } from './useTwinBindings'

/**
 * 创建孪生编辑器助手面板。
 * @param page 页面加载、节点与保存状态
 * @param binding 绑定操作与实时读数接口
 * @param config 获取当前孪生配置
 * @param selection 获取当前选中目标
 * @param stage 获取 3D 视口宿主元素
 */
export function useTwinAi(
  page: TwinEditorPage,
  binding: TwinBindings,
  config: () => TwinConfig | null,
  selection: () => TwinSelection,
  stage: () => HTMLElement | null,
): AiPanel {
  /** 获取当前编辑节点 id。 */
  const nodeId = (): string => page.node.value?.id ?? ''
  return useAiPanel({
    surface: () =>
      createTwinSurface({
        config,
        patchConfig: (next) => {
          const doc = page.doc.value
          if (doc === null) throw new Error('孪生配置还没读出来')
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
        stage,
        read: binding.readSample,
        save: () => saveOnce(page),
        savedVersion: () => page.dashboard.value?.rowVersion ?? null,
      }),
    refId: nodeId,
  })
}

/**
 * 执行一次页面保存并返回统一结果对象。
 * @param page 页面状态与保存入口
 */
async function saveOnce(page: TwinEditorPage): Promise<SaveOutcome> {
  const isSaved = await page.save()
  return { isSaved, message: page.conflict.value ?? page.saveError.value }
}
