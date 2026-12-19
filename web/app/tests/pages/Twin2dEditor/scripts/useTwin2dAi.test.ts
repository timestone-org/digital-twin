/**
 * @fileoverview 2D 孪生编辑器的助手面板接线：配置提交、保存冲突与节点信息代理。
 */
import { computed, ref, shallowRef } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
import {
  normalizeTwin2dConfig,
  statusRowFieldKey,
  type Twin2dConfig,
} from '@dt/twin2d'

import type { AiPanelOptions } from '@/composables/useAiPanel'
import type { Twin2dEditorSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import type { Twin2dBindings } from '@/pages/Twin2dEditor/scripts/useTwin2dBindings'
import type { Twin2dEditorPage } from '@/pages/Twin2dEditor/scripts/useTwin2dEditorPage'

let capturedOptions: AiPanelOptions | null = null

vi.mock('@/composables/useAiPanel', () => ({
  useAiPanel: (options: AiPanelOptions) => {
    capturedOptions = options
    return {
      isOpen: ref(false),
      toggle: vi.fn(),
      close: vi.fn(),
      surface: options.surface,
      refId: options.refId,
    }
  },
}))

import {
  TWIN_2D_SAVE_BUSY_MESSAGE,
  useTwin2dAi,
} from '@/pages/Twin2dEditor/scripts/useTwin2dAi'

afterEach(() => {
  capturedOptions = null
  vi.restoreAllMocks()
})

function sampleNode(): DashboardNodePayload {
  return {
    id: 'node-2d',
    dashboardId: 'dash-1',
    parentId: null,
    clientKey: null,
    moduleType: 'twin-2d',
    x: 0,
    y: 0,
    w: 800,
    h: 600,
    zIndex: 1,
    isVisible: true,
    configJson: { __label: '冷站二维图' },
    bindings: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

describe('useTwin2dAi', () => {
  it('装配 surface 回调并处理配置提交、未就绪抛错与保存忙/冲突/成功状态', async () => {
    const commit = vi.fn()
    const endMerge = vi.fn()
    const configRef = ref<Twin2dConfig>(normalizeTwin2dConfig({}))
    const docRef = shallowRef<{
      config: typeof configRef
      commit: typeof commit
      endMerge: typeof endMerge
    } | null>({ config: configRef, commit, endMerge })
    const nodeRef = ref<DashboardNodePayload | null>(sampleNode())
    const dashboardRef = ref<Pick<DashboardPayload, 'rowVersion'> | null>({
      rowVersion: 5,
    })
    const saving = ref(false)
    const conflict = ref<string | null>(null)
    const saveError = ref<string | null>(null)
    const save = vi.fn().mockResolvedValue(true)

    // 假件只提供 useTwin2dAi 实际读取的页状态字段
    const page = {
      doc: docRef,
      node: nodeRef,
      dashboard: dashboardRef,
      saving,
      conflict,
      saveError,
      save,
    } as unknown as Twin2dEditorPage

    // 假件只提供 useTwin2dAi 透传的绑定读写字段
    const binding = {
      bindings: computed(() => []),
      write: vi.fn(),
      writeMany: vi.fn(),
      drop: vi.fn(),
      live: { read: vi.fn(() => undefined) },
    } as unknown as Twin2dBindings

    // 假件只提供画布快照读取的选中态
    const selection = {
      pick: ref<unknown>(null),
    } as unknown as Twin2dEditorSelection

    useTwin2dAi(page, binding, selection)
    expect(capturedOptions).not.toBeNull()
    if (capturedOptions === null) throw new Error('expected options')
    expect(capturedOptions.refId()).toBe('node-2d')

    const surface = capturedOptions.surface()
    expect(surface.snapshot()).toMatchObject({
      is_ready: true,
      node_id: 'node-2d',
      node_label: '冷站二维图',
    })

    // 通过 twin2d.patch_config 触发 patchConfig → doc.commit
    await surface.run({
      call_id: 'c-patch',
      name: 'twin2d.patch_config',
      arguments: { section: 'canvas', patch: { width: 1200 } },
    })
    expect(commit).toHaveBeenCalledTimes(1)

    // write_binding 前后各调用一次 endMerge，隔离手动编辑撤销帧（BUG-326）
    configRef.value = normalizeTwin2dConfig({
      nodes: [{ id: 'chiller-1', styleId: 'box', label: '冷机' }],
    })
    const events: string[] = []
    endMerge.mockImplementation(() => events.push('endMerge'))
    vi.mocked(binding.write).mockImplementation(() => events.push('write'))
    await surface.run({
      call_id: 'c-write',
      name: 'dashboard.write_binding',
      arguments: {
        field_key: statusRowFieldKey(0),
        source_kind: 'static',
        value: 1,
      },
    })
    expect(events).toEqual(['endMerge', 'write', 'endMerge'])

    // 正在保存时返回忙提示且不重入 page.save()
    saving.value = true
    await expect(
      surface.run({
        call_id: 'c-busy',
        name: 'dashboard.save',
        arguments: {},
      }),
    ).rejects.toThrow(TWIN_2D_SAVE_BUSY_MESSAGE)
    expect(save).not.toHaveBeenCalled()

    // 空闲保存成功
    saving.value = false
    const saved = await surface.run({
      call_id: 'c-ok',
      name: 'dashboard.save',
      arguments: {},
    })
    expect(saved).toMatchObject({ ok: true, saved_version: 5 })
    expect(save).toHaveBeenCalledTimes(1)

    // 保存失败带冲突文案
    save.mockResolvedValueOnce(false)
    conflict.value = '版本冲突'
    await expect(
      surface.run({
        call_id: 'c-conflict',
        name: 'dashboard.save',
        arguments: {},
      }),
    ).rejects.toThrow('版本冲突')

    // 节点与文档缺失时安全回退
    nodeRef.value = null
    docRef.value = null
    expect(capturedOptions.refId()).toBe('')
    expect(surface.snapshot()).toEqual({ is_ready: false })
  })
})
