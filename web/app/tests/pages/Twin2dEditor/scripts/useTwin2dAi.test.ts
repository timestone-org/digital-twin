/**
 * @fileoverview 2D 孪生编辑器助手面板接线的单元测试，覆盖配置提交、绑定写入与保存状态处理。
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
  /** 捕获传入的助手面板配置并返回轻量占位对象。 */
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

/** 构造示例大屏节点数据。 */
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

/** 验证 2D 孪生编辑器助手面板的回调装配与工具调用行为。 */
describe('useTwin2dAi', () => {
  /** 验证助手面板可正确执行配置修改、绑定写入、保存状态控制及空状态回退。 */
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

    const page = {
      doc: docRef,
      node: nodeRef,
      dashboard: dashboardRef,
      saving,
      conflict,
      saveError,
      save,
    } as unknown as Twin2dEditorPage

    const binding = {
      bindings: computed(() => []),
      write: vi.fn(),
      writeMany: vi.fn(),
      drop: vi.fn(),
      live: { read: vi.fn(() => undefined) },
    } as unknown as Twin2dBindings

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

    await surface.run({
      call_id: 'c-patch',
      name: 'twin2d.patch_config',
      arguments: { section: 'canvas', patch: { width: 1200 } },
    })
    expect(commit).toHaveBeenCalledTimes(1)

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

    saving.value = true
    await expect(
      surface.run({
        call_id: 'c-busy',
        name: 'dashboard.save',
        arguments: {},
      }),
    ).rejects.toThrow(TWIN_2D_SAVE_BUSY_MESSAGE)
    expect(save).not.toHaveBeenCalled()

    saving.value = false
    const saved = await surface.run({
      call_id: 'c-ok',
      name: 'dashboard.save',
      arguments: {},
    })
    expect(saved).toMatchObject({ ok: true, saved_version: 5 })
    expect(save).toHaveBeenCalledTimes(1)

    save.mockResolvedValueOnce(false)
    conflict.value = '版本冲突'
    await expect(
      surface.run({
        call_id: 'c-conflict',
        name: 'dashboard.save',
        arguments: {},
      }),
    ).rejects.toThrow('版本冲突')

    nodeRef.value = null
    docRef.value = null
    expect(capturedOptions.refId()).toBe('')
    expect(surface.snapshot()).toEqual({ is_ready: false })
  })
})
