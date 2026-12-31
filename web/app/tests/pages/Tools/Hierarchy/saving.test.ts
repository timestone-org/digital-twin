/** @fileoverview 自动保存串行化、保存中的新修改与错误草稿保护。 */
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as api from '@/api/hierarchy'
import { useHierarchyDocument } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchyDocument'
import { useHierarchySaving } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchySaving'
import { required } from '../../../../src/pages/Tools/Hierarchy/scripts/required'
import {
  harness,
  project,
  deferred,
} from '../../../../src/testing/hierarchyHarness'
vi.mock('@/api/hierarchy')
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})
/**
 * 创建自动保存测试上下文并安装默认项目。
 * @param canEdit 是否允许编辑保存。
 */
function setup(canEdit = true) {
  return harness(() => {
    const editor = useHierarchyDocument()
    const saving = useHierarchySaving(editor, () => canEdit)
    saving.install(project())
    return { editor, saving }
  })
}
/** 验证保存期间产生的新修改按序串行提交。 */
it('自动保存期间的新修改继续串行保存，不回写旧文档', async () => {
  const {
    state: { editor, saving },
    wrapper,
  } = setup()
  const first = deferred<ReturnType<typeof project>>()
  vi.mocked(api.saveProject)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(project('project-1', 3))
  editor.commit({ ...required(editor.document.value), title: '第一份' })
  await flushPromises()
  await vi.advanceTimersByTimeAsync(900)
  expect(api.saveProject).toHaveBeenCalledTimes(1)
  editor.commit({ ...required(editor.document.value), title: '第二份' })
  const flush = saving.flush()
  first.resolve(project('project-1', 2))
  await flush
  expect(api.saveProject).toHaveBeenCalledTimes(2)
  expect(api.saveProject).toHaveBeenLastCalledWith(
    'project-1',
    2,
    expect.objectContaining({ title: '第二份' }),
  )
  expect(editor.document.value?.title).toBe('第二份')
  expect(saving.dirty.value).toBe(false)
  wrapper.unmount()
})
/** 验证保存冲突保留草稿且仅在显式再次保存时重试。 */
it('冲突不清空草稿，不自动重试；明确再次保存才尝试', async () => {
  const {
    state: { editor, saving },
    wrapper,
  } = setup()
  vi.mocked(api.saveProject)
    .mockRejectedValueOnce(new Error('版本冲突'))
    .mockResolvedValueOnce(project('project-1', 2))
  editor.commit({ ...required(editor.document.value), title: '待保留草稿' })
  await expect(saving.flush()).rejects.toThrow('版本冲突')
  expect(saving.dirty.value).toBe(true)
  expect(saving.error.value).toBe('版本冲突')
  await vi.advanceTimersByTimeAsync(2000)
  expect(api.saveProject).toHaveBeenCalledTimes(1)
  await saving.flush()
  expect(saving.error.value).toBe('')
  expect(saving.dirty.value).toBe(false)
  wrapper.unmount()
})
/** 验证只读视口变更不触发保存且卸载取消待执行保存。 */
it('只读视口变化不产生保存或未保存保护，卸载取消自动保存', async () => {
  const {
    state: { editor, saving },
    wrapper,
  } = setup(false)
  editor.commit(
    {
      ...required(editor.document.value),
      viewport: { x: 200, y: 100, zoom: 2 },
    },
    false,
  )
  await saving.flush()
  expect(saving.dirty.value).toBe(false)
  expect(api.saveProject).not.toHaveBeenCalled()
  wrapper.unmount()
  const active = setup()
  active.state.editor.commit({
    ...required(active.state.editor.document.value),
    title: '离开',
  })
  await flushPromises()
  active.wrapper.unmount()
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.saveProject).not.toHaveBeenCalled()
})
/** 验证可编辑时单纯调整视口不触发自动保存。 */
it('可编辑时只平移缩放视口不触发自动保存，视口随下一次真实修改一起保存', async () => {
  const {
    state: { editor, saving },
    wrapper,
  } = setup()
  vi.mocked(api.saveProject).mockResolvedValue(project('project-1', 2))
  editor.commit(
    {
      ...required(editor.document.value),
      viewport: { x: 300, y: 120, zoom: 1.5 },
    },
    false,
  )
  await flushPromises()
  await vi.advanceTimersByTimeAsync(2000)
  expect(api.saveProject).not.toHaveBeenCalled()
  expect(saving.dirty.value).toBe(false)
  editor.commit({ ...required(editor.document.value), title: '真实修改' })
  await flushPromises()
  await vi.advanceTimersByTimeAsync(1000)
  expect(api.saveProject).toHaveBeenCalledWith(
    'project-1',
    1,
    expect.objectContaining({
      title: '真实修改',
      viewport: { x: 300, y: 120, zoom: 1.5 },
    }),
  )
  wrapper.unmount()
})
/** 验证切换项目后旧项目的保存回执不影响新项目。 */
it('自动保存在途时切换到另一项目，旧项目回执不覆盖新项目也不触发跨项目保存', async () => {
  const {
    state: { editor, saving },
    wrapper,
  } = setup()
  const firstSave = deferred<ReturnType<typeof project>>()
  vi.mocked(api.saveProject).mockReturnValueOnce(firstSave.promise)

  editor.commit({ ...required(editor.document.value), title: '项目A改动' })
  await flushPromises()
  await vi.advanceTimersByTimeAsync(900)
  expect(api.saveProject).toHaveBeenCalledTimes(1)

  const projectB = project('project-2', 7)
  projectB.document.title = '项目B文档'
  saving.install(projectB)

  firstSave.resolve(project('project-1', 2))
  await flushPromises()

  expect(saving.projectId.value).toBe('project-2')
  expect(saving.revision.value).toBe(7)
  expect(saving.savedProject.value?.id).toBe('project-2')
  expect(saving.dirty.value).toBe(false)
  expect(api.saveProject).toHaveBeenCalledTimes(1)

  vi.mocked(api.saveProject).mockResolvedValueOnce(project('project-2', 8))
  editor.commit({ ...required(editor.document.value), title: '项目B新改动' })
  await saving.flush()
  expect(api.saveProject).toHaveBeenLastCalledWith(
    'project-2',
    7,
    expect.objectContaining({ title: '项目B新改动' }),
  )
  wrapper.unmount()
})
/** 验证旧项目晚到的保存失败不污染新项目错误状态。 */
it('旧项目在途保存失败晚到时，不把错误写进新项目', async () => {
  const {
    state: { editor, saving },
    wrapper,
  } = setup()
  const firstSave = deferred<ReturnType<typeof project>>()
  vi.mocked(api.saveProject).mockReturnValueOnce(firstSave.promise)

  editor.commit({ ...required(editor.document.value), title: '项目A改动' })
  await flushPromises()
  await vi.advanceTimersByTimeAsync(900)

  saving.install(project('project-2', 5))
  firstSave.reject(new Error('旧项目版本冲突'))
  await flushPromises()

  expect(saving.projectId.value).toBe('project-2')
  expect(saving.error.value).toBe('')
  expect(saving.saving.value).toBe(false)
  wrapper.unmount()
})
