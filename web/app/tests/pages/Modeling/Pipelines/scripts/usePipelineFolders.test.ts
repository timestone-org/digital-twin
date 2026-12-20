/**
 * @fileoverview 工作流文件夹加载与创建/重命名/删除/移动弹窗动作契约。
 */
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelingPipelineFolder } from '@dt/contracts'

import * as modeling from '@/api/modeling'
import { usePipelineFolders } from '@/pages/Modeling/Pipelines/scripts/usePipelineFolders'

// 根文件夹测试夹具
const FOLDER_A: ModelingPipelineFolder = {
  id: 'f-1',
  name: '暖通',
  parent_id: null,
  workflow_count: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// 子文件夹测试夹具
const FOLDER_B: ModelingPipelineFolder = {
  id: 'f-2',
  name: '冷站',
  parent_id: 'f-1',
  workflow_count: 0,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 挂载托管工作流文件夹组合式逻辑的宿主组件。 */
function mountFolders() {
  let api: ReturnType<typeof usePipelineFolders> | null = null
  const Host = defineComponent({
    /** 初始化工作流文件夹组合式实例。 */
    setup() {
      api = usePipelineFolders()
      return () => null
    },
  })
  const wrapper = mount(Host)
  if (api === null) throw new Error('expected composable')
  return { wrapper, api: api as ReturnType<typeof usePipelineFolders> }
}

/** 验证工作流文件夹加载与弹窗操作契约。 */
describe('usePipelineFolders', () => {
  /** 验证文件夹分页加载汇总与加载失败提示。 */
  it('分页加载全部文件夹并汇报加载失败', async () => {
    const listSpy = vi
      .spyOn(modeling, 'listModelingPipelineFolders')
      .mockResolvedValueOnce({
        items: [FOLDER_A],
        page: 1,
        size: 1,
        total: 2,
      })
      .mockResolvedValueOnce({
        items: [FOLDER_B],
        page: 2,
        size: 1,
        total: 2,
      })

    const { api, wrapper } = mountFolders()
    await api.load()
    expect(api.entries.value).toEqual([FOLDER_A, FOLDER_B])
    expect(api.loading.value).toBe(false)
    expect(api.error.value).toBe('')
    expect(listSpy).toHaveBeenCalledTimes(2)

    listSpy.mockRejectedValueOnce(new Error('network down'))
    await api.load()
    expect(api.error.value).toContain('文件夹加载失败')
    expect(api.loading.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证创建、重命名、删除、移动与空名称校验契约。 */
  it('创建、重命名、删除、移动与空名称失败按契约提交并复用幂等键', async () => {
    vi.spyOn(modeling, 'createModelingPipelineFolder').mockResolvedValue(
      FOLDER_A,
    )
    vi.spyOn(modeling, 'renameModelingPipelineFolder').mockResolvedValue(
      FOLDER_A,
    )
    vi.spyOn(modeling, 'deleteModelingPipelineFolder').mockResolvedValue(
      undefined,
    )
    const moveSpy = vi
      .spyOn(modeling, 'moveModelingPipelines')
      .mockResolvedValueOnce({ moved_count: 2 })
      .mockResolvedValueOnce({ moved_count: 0 })

    const { api, wrapper } = mountFolders()
    expect(await api.dialog.save('x')).toBeNull()

    api.dialog.open({ kind: 'create', parentId: null })
    expect(await api.dialog.save(null)).toBeNull()
    expect(api.dialog.error.value).toBeTruthy()

    const created = await api.dialog.save('暖通')
    expect(created).toEqual({ kind: 'create', id: 'f-1' })
    expect(api.dialog.operation.value).toBeNull()

    api.dialog.open({ kind: 'rename', folder: FOLDER_A })
    expect(await api.dialog.save('暖通2')).toEqual({ kind: 'rename' })

    api.dialog.open({ kind: 'remove', folder: FOLDER_A })
    expect(await api.dialog.save()).toEqual({ kind: 'remove', id: 'f-1' })

    api.dialog.open({ kind: 'move', count: 2 }, ['p-1', 'p-2'])
    expect(await api.dialog.save('f-1')).toEqual({ kind: 'move', changed: 2 })

    api.dialog.open({ kind: 'move', count: 1 }, ['p-1'])
    expect(await api.dialog.save(null)).toEqual({ kind: 'move', changed: 0 })
    expect(moveSpy).toHaveBeenCalledTimes(2)

    api.dialog.open({ kind: 'create', parentId: null })
    api.dialog.close()
    expect(api.dialog.operation.value).toBeNull()
    wrapper.unmount()
  })
})
