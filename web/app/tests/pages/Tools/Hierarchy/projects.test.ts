/** @fileoverview 项目快速切换、失败保留、恢复和分页操作。 */
import { flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { useConfirm, useToast } from '@dt/ui'
import * as api from '@/api/hierarchy'
import { useHierarchyDocument } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchyDocument'
import { useHierarchySaving } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchySaving'
import { useHierarchyProjects } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchyProjects'
import {
  harness,
  project,
  deferred,
} from '../../../../src/testing/hierarchyHarness'
vi.mock('@/api/hierarchy')
afterEach(() => {
  vi.resetAllMocks()
  useConfirm().resolve(false)
  useToast().clear()
})
/** 创建项目管理测试上下文并安装默认项目。 */
function setup() {
  return harness(() => {
    const editor = useHierarchyDocument()
    const saving = useHierarchySaving(editor, () => true)
    saving.install(project())
    return { editor, saving, projects: useHierarchyProjects(saving) }
  })
}
/** 验证慢请求不覆盖后选项目且失败时保留当前项目。 */
it('先发的慢请求不得覆盖后选项目，失败保留当前项目', async () => {
  const {
    state: { saving, projects },
    wrapper,
  } = setup()
  const first = deferred<ReturnType<typeof project>>(),
    second = deferred<ReturnType<typeof project>>()
  vi.mocked(api.getProject)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const older = projects.open('old')
  await flushPromises()
  const newer = projects.open('new')
  await flushPromises()
  second.resolve(project('new'))
  await newer
  first.resolve(project('old'))
  await older
  expect(saving.projectId.value).toBe('new')
  vi.mocked(api.getProject).mockRejectedValueOnce(new Error('无法连接'))
  await projects.open('failure')
  expect(saving.projectId.value).toBe('new')
  expect(projects.error.value).toBe('无法连接')
  wrapper.unmount()
})
/** 验证搜索重置页码以及恢复和删除需经确认。 */
it('搜索重置页码，历史恢复与删除需明确确认', async () => {
  const {
    state: { saving, projects },
    wrapper,
  } = setup()
  vi.mocked(api.listProjects).mockResolvedValue({
    items: [project()],
    page: 1,
    size: 20,
    total: 1,
  })
  projects.setQuery('蒸汽')
  await projects.goToPage(2)
  expect(api.listProjects).toHaveBeenLastCalledWith(
    { page: 2, size: 20, q: '蒸汽' },
    expect.any(AbortSignal),
  )
  await projects.search()
  expect(projects.page.value).toBe(1)
  vi.mocked(api.history).mockResolvedValue({
    items: [{ revision: 1, created_at: project().updated_at }],
    next: null,
    has_more: false,
  })
  await projects.loadHistory()
  expect(projects.versions.value).toHaveLength(1)
  let restoring = projects.restore(1)
  useConfirm().resolve(false)
  await restoring
  expect(api.restoreProject).not.toHaveBeenCalled()
  vi.mocked(api.restoreProject).mockResolvedValue(project('project-1', 2))
  restoring = projects.restore(1)
  useConfirm().resolve(true)
  await restoring
  expect(saving.revision.value).toBe(2)
  const canceled = projects.remove()
  useConfirm().resolve(false)
  await canceled
  expect(api.deleteProject).not.toHaveBeenCalled()
  vi.mocked(api.deleteProject).mockResolvedValue()
  const removal = projects.remove()
  useConfirm().resolve(true)
  await removal
  expect(api.deleteProject).toHaveBeenCalledWith('project-1')
  wrapper.unmount()
})

/** 验证重新加载可解除冲突且不重复提交旧草稿。 */
it('明确重新加载可恢复冲突，不再次提交旧版本草稿', async () => {
  const {
    state: { editor, saving, projects },
    wrapper,
  } = setup()
  editor.commit({ ...project().document, title: '本地冲突草稿' })
  vi.mocked(api.saveProject).mockRejectedValue(new Error('版本冲突'))
  await expect(saving.flush()).rejects.toThrow('版本冲突')
  vi.mocked(api.getProject).mockResolvedValue({
    ...project('project-1', 4),
    document: { ...project().document, title: '服务器内容' },
  })
  await projects.reloadCurrent()
  expect(editor.document.value?.title).toBe('服务器内容')
  expect(saving.revision.value).toBe(4)
  expect(saving.error.value).toBe('')
  expect(api.saveProject).toHaveBeenCalledTimes(1)
  wrapper.unmount()
})

/** 验证草稿保存失败或冲突时仍可直接删除项目，确认文案写明项目名称并提示删除成功。 */
it('草稿冲突时删除项目不被保存失败阻断，确认弹窗标明项目名称并提示成功', async () => {
  const {
    state: { editor, saving, projects },
    wrapper,
  } = setup()
  editor.commit({ ...project().document, title: '冲突草稿' })
  vi.mocked(api.saveProject).mockRejectedValue(new Error('409 版本冲突'))
  await expect(saving.flush()).rejects.toThrow('409 版本冲突')
  vi.mocked(api.saveProject).mockClear()
  vi.mocked(api.deleteProject).mockResolvedValue()
  vi.mocked(api.listProjects).mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
  })

  const removal = projects.remove()
  const pending = useConfirm().pending.value
  expect(pending?.title).toContain('蒸汽计量系统')
  expect(pending?.message).toContain('蒸汽计量系统')
  useConfirm().resolve(true)
  expect(await removal).toBe(true)
  expect(api.saveProject).not.toHaveBeenCalled()
  expect(api.deleteProject).toHaveBeenCalledWith('project-1')
  expect(useToast().toasts.value.some((t) => t.intent === 'success')).toBe(true)
  wrapper.unmount()
})

/** 验证草稿无法保存时切换或新建项目弹出放弃确认且成功后给出提示。 */
it('草稿冲突或保存失败时切换与新建项目可选择放弃修改，新建与恢复均提示成功', async () => {
  const {
    state: { editor, saving, projects },
    wrapper,
  } = setup()
  editor.commit({ ...project().document, title: '冲突草稿' })
  vi.mocked(api.saveProject).mockRejectedValue(new Error('409 版本冲突'))
  vi.mocked(api.getProject).mockResolvedValue(project('project-2'))
  vi.mocked(api.createProject).mockResolvedValue({
    ...project('project-3'),
    title: '新建图纸',
  })
  vi.mocked(api.listProjects).mockResolvedValue({
    items: [project('project-3')],
    page: 1,
    size: 20,
    total: 1,
  })

  const canceledOpen = projects.open('project-2')
  await flushPromises()
  expect(useConfirm().pending.value?.title).toBe('当前层级图尚未保存')
  useConfirm().resolve(false)
  await canceledOpen
  expect(saving.projectId.value).toBe('project-1')

  const confirmedOpen = projects.open('project-2')
  await flushPromises()
  expect(api.saveProject).toHaveBeenCalledTimes(1)
  useConfirm().resolve(true)
  await confirmedOpen
  expect(saving.projectId.value).toBe('project-2')

  editor.commit({ ...project('project-2').document, title: '再次冲突' })
  const creating = projects.create(project('project-3').document)
  await flushPromises()
  expect(useConfirm().pending.value?.title).toBe('当前层级图尚未保存')
  useConfirm().resolve(true)
  await creating
  expect(saving.projectId.value).toBe('project-3')
  expect(
    useToast().toasts.value.some(
      (t) => t.intent === 'success' && t.message.includes('新建图纸'),
    ),
  ).toBe(true)

  useToast().clear()
  vi.mocked(api.saveProject).mockResolvedValue(project('project-3', 2))
  vi.mocked(api.restoreProject).mockResolvedValue(project('project-3', 3))
  vi.mocked(api.history).mockResolvedValue({
    items: [{ revision: 1, created_at: project().updated_at }],
    next: null,
    has_more: false,
  })
  const restoring = projects.restore(1)
  useConfirm().resolve(true)
  await restoring
  expect(
    useToast().toasts.value.some(
      (t) => t.intent === 'success' && t.message.includes('第 1 版'),
    ),
  ).toBe(true)
  wrapper.unmount()
})

/** 验证删除末页最后一条项目后自动回退到有效末页。 */
it('末页记录清空且总数大于零时自动回退至有效末页', async () => {
  const {
    state: { projects },
    wrapper,
  } = setup()
  vi.mocked(api.listProjects)
    .mockResolvedValueOnce({
      items: [project('p-21')],
      page: 2,
      size: 20,
      total: 21,
    })
    .mockResolvedValueOnce({
      items: [],
      page: 2,
      size: 20,
      total: 20,
    })
    .mockResolvedValueOnce({
      items: [project('p-1')],
      page: 1,
      size: 20,
      total: 20,
    })

  await projects.goToPage(2)
  expect(projects.page.value).toBe(2)

  await projects.refresh()
  expect(projects.page.value).toBe(1)
  expect(projects.items.value.map((item) => item.id)).toEqual(['p-1'])
  expect(api.listProjects).toHaveBeenLastCalledWith(
    { page: 1, size: 20, q: '' },
    expect.any(AbortSignal),
  )
  wrapper.unmount()
})
