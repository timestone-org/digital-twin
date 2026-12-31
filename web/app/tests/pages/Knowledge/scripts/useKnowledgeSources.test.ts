/**
 * @fileoverview 知识库来源动作的取消、竞态、错误处理与同步计数测试。
 */
import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/api/knowledge'
import type { KnowledgeSource } from '@/api/knowledge'
import { useKnowledgeSources } from '@/pages/Knowledge/scripts/useKnowledgeSources'

const confirm = vi.hoisted(() => vi.fn())
vi.mock('@dt/ui', async () => ({
  ...(await vi.importActual('@dt/ui')),
  useConfirm: () => ({ ask: confirm }),
}))
// 示例台账来源
const SOURCE: KnowledgeSource = {
  id: 's1',
  baseId: 'b1',
  kind: 'platform',
  name: '台账',
  config: {},
  lastSyncedAt: null,
  lastError: '',
}
// 示例来源配置
const CONFIG = {
  path: '/api/v1/platform/tables',
  id_field: 'row_id',
  title_field: '',
  page_param: 'page',
  size_param: 'size',
}
const scopes: ReturnType<typeof effectScope>[] = []

/** 创建可手动控制的延迟 Promise。 */
function deferred<T>() {
  /** 解析延迟结果。 */
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** 创建挂载在独立作用域下的来源状态与控制方法。 */
function pageOf() {
  let baseId = 'b1'
  let isOpen = true
  const scope = effectScope()
  scopes.push(scope)
  const page = scope.run(() =>
    useKnowledgeSources(
      () => baseId,
      () => isOpen,
    ),
  )
  if (!page) throw new Error('missing scope')
  return {
    page,
    close: () => {
      isOpen = false
      page.cancel()
    },
    switch: () => {
      baseId = 'b2'
      page.cancel()
    },
    scope,
  }
}

beforeEach(() => {
  confirm.mockReset().mockResolvedValue(true)
  vi.spyOn(api, 'listSources').mockResolvedValue([SOURCE])
  vi.spyOn(api, 'createSource').mockResolvedValue(SOURCE)
  vi.spyOn(api, 'syncSource').mockResolvedValue({
    registered: 2,
    skipped: 3,
    hasMore: true,
  })
})
afterEach(() => {
  scopes.splice(0).forEach((scope) => scope.stop())
  vi.restoreAllMocks()
})

/** 来源动作相关测试。 */
describe('来源动作', () => {
  /** 验证取消同步时不发起请求，确认后正确展示同步计数与后续分页提示。 */
  it('同步取消不打写API，实际计数和还有更多如实显示', async () => {
    const { page } = pageOf()
    confirm.mockResolvedValueOnce(false)
    expect(await page.sync(SOURCE)).toBe(false)
    expect(api.syncSource).not.toHaveBeenCalled()
    expect(await page.sync(SOURCE)).toBe(true)
    expect(api.syncSource).toHaveBeenCalledWith('s1')
    expect(page.result.value).toContain('登记 2 条，重复跳过 3 条')
    expect(page.result.value).toContain('还有更多')
  })

  /** 验证添加来源不触发同步、重复提交仅创建一次且失败时保留原因。 */
  it('添加不触发同步，重复提交只创建一次，失败保留可重试原因', async () => {
    const { page } = pageOf()
    const slow = deferred<KnowledgeSource>()
    vi.mocked(api.createSource).mockReturnValueOnce(slow.promise)
    const pending = page.add('台账', CONFIG)
    expect(await page.add('台账', CONFIG)).toBe(false)
    expect(api.createSource).toHaveBeenCalledTimes(1)
    slow.resolve(SOURCE)
    expect(await pending).toBe(true)
    expect(api.syncSource).not.toHaveBeenCalled()
    vi.mocked(api.createSource).mockRejectedValueOnce(new Error('当前不能添加'))
    expect(await page.add('台账', CONFIG)).toBe(false)
    expect(page.error.value).toBe('当前不能添加')
    expect(page.isBusy.value).toBe(false)
  })

  /** 验证关闭或切换知识库时中止旧列表请求并避免覆盖新库数据。 */
  it('关闭或切库取消旧列表，不让旧结果覆盖新库', async () => {
    const context = pageOf()
    const slow = deferred<KnowledgeSource[]>()
    vi.mocked(api.listSources).mockReturnValueOnce(slow.promise)
    const pending = context.page.reload()
    const signal = vi.mocked(api.listSources).mock.calls[0]?.[1]
    context.switch()
    await context.page.reload()
    slow.resolve([{ ...SOURCE, name: '旧列表' }])
    await pending
    expect(signal?.aborted).toBe(true)
    expect(context.page.sources.value[0]?.name).toBe('台账')
    context.close()
    expect(await context.page.add('台账', CONFIG)).toBe(false)
  })

  /** 验证卸载时中止列表请求、加载期间禁止写入且拒绝同步不匹配的来源。 */
  it('卸载中止列表，加载中不能写；不对不匹配的来源发同步', async () => {
    const context = pageOf()
    const slow = deferred<KnowledgeSource[]>()
    vi.mocked(api.listSources).mockReturnValueOnce(slow.promise)
    const pending = context.page.reload()
    expect(await context.page.add('台账', CONFIG)).toBe(false)
    const signal = vi.mocked(api.listSources).mock.calls[0]?.[1]
    context.scope.stop()
    expect(signal?.aborted).toBe(true)
    slow.resolve([])
    await pending
    context.page.cancel()
    expect(await context.page.sync({ ...SOURCE, baseId: 'other' })).toBe(false)
    expect(await context.page.sync({ ...SOURCE, kind: 'upload' })).toBe(false)
    expect(api.syncSource).not.toHaveBeenCalled()
  })

  /** 验证配置为台账记录游标路径的来源不会执行同步。 */
  it('现有来源若配置为台账记录游标接口也不执行同步', async () => {
    const { page } = pageOf()
    expect(
      await page.sync({
        ...SOURCE,
        config: { path: '/api/v1/platform/dataset-tables/table-id/records' },
      }),
    ).toBe(false)
    expect(api.syncSource).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  /** 验证等待确认期间卸载后不会在确认完成时触发同步。 */
  it('确认等待中卸载不会在用户稍后确认时发同步', async () => {
    const context = pageOf()
    const answer = deferred<boolean>()
    confirm.mockReturnValueOnce(answer.promise)
    const pending = context.page.sync(SOURCE)
    context.scope.stop()
    answer.resolve(true)
    expect(await pending).toBe(false)
    expect(api.syncSource).not.toHaveBeenCalled()
  })

  /** 验证同步失败展示实际原因、取消后清理错误且切库后忽略旧写入结果。 */
  it('同步错误显示实际原因，重开清旧错误；换库后不收旧写结果', async () => {
    const context = pageOf()
    vi.mocked(api.syncSource).mockRejectedValueOnce(
      new Error('来源路径没有权限'),
    )
    expect(await context.page.sync(SOURCE)).toBe(false)
    expect(context.page.error.value).toBe('来源路径没有权限')
    context.page.cancel()
    expect(context.page.error.value).toBe('')
    const slow = deferred<KnowledgeSource>()
    vi.mocked(api.createSource).mockReturnValueOnce(slow.promise)
    const pending = context.page.add('台账', CONFIG)
    context.switch()
    slow.resolve(SOURCE)
    expect(await pending).toBe(false)
    expect(context.page.sources.value).toEqual([])
  })
})
