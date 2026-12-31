/**
 * @fileoverview 开机事件页的筛选、批次管理、排除操作、翻页与曲线下钻测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  CursorPage,
  Page,
  Room,
  ShutdownEpisode,
  StartupBatch,
  StartupBatches,
  StartupEpisode,
  Workshop,
} from '@dt/contracts'
import { DtConfirmHost, DtToastHost, useConfirm, useToast } from '@dt/ui'

import * as hvac from '@/api/hvac'
import StartupsPage from '@/pages/Hvac/Startups/index.vue'
import { EPISODE_PAGE_SIZE } from '@/pages/Hvac/Startups/scripts/startupView'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/hvac/startups', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const STAMP = '2026-08-12T02:00:00.000Z' // 测试用固定时间戳
const SOURCE_START = '2023-01-01T00:00:00.000Z' // 测试用数据源起始时间
const SOURCE_END = '2026-08-01T00:00:00.000Z' // 测试用数据源结束时间

/** 构造车间测试数据。 */
function workshop(): Workshop {
  return {
    id: 'w1',
    name: '东车间',
    room_count: 2,
    ac_unit_count: 2,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造房间测试数据。
 * @param id 房间标识
 * @param name 房间名称
 * @param units 房间内空调数量
 */
function room(id: string, name: string, units: number): Room {
  return {
    id,
    name,
    workshop: { id: 'w1', name: '东车间' },
    ac_unit_count: units,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造常规分页响应测试数据。
 * @param items 当前页数据项列表
 */
function page<TItem>(items: TItem[]): Page<TItem> {
  return { items, page: 1, size: 200, total: items.length }
}

/**
 * 构造开机事件测试数据。
 * @param over 需要覆盖的事件字段
 */
function episode(over: Partial<StartupEpisode> = {}): StartupEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01'],
    complied_at: '2026-08-12T02:25:00.000Z',
    duration_minutes: 25,
    outcome: 'usable',
    readings: {},
    idle_minutes: 390,
    is_excluded: false,
    exclusion_reason: null,
    ...over,
  }
}

/**
 * 构造游标分页响应测试数据。
 * @param items 当前页开机事件列表
 * @param next 下一页游标值
 */
function cursor(
  items: StartupEpisode[],
  next: string | null = null,
): CursorPage<StartupEpisode> {
  return { items, next, has_more: next !== null }
}

/**
 * 构造关机事件测试数据。
 * @param over 需要覆盖的事件字段
 */
function shutdownEpisode(over: Partial<ShutdownEpisode> = {}): ShutdownEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01', 'K02'],
    lost_at: '2026-08-12T02:18:00.000Z',
    loss_minutes: 18,
    hold_minutes: 18,
    outcome: 'usable',
    readings: {},
    is_excluded: false,
    exclusion_reason: null,
    ...over,
  }
}

/**
 * 构造关机事件游标分页结果。
 * @param items 当前页事件列表
 * @param next 下一页游标
 */
function shutdownCursor(
  items: ShutdownEpisode[],
  next: string | null = null,
): CursorPage<ShutdownEpisode> {
  return { items, next, has_more: next !== null }
}

/**
 * 构造开机事件批次测试数据。
 * @param over 需要覆盖的批次字段
 */
function batch(over: Partial<StartupBatch> = {}): StartupBatch {
  return {
    id: 'b1',
    status: 'ready',
    is_current: true,
    params_fingerprint: 'abc',
    logic_version: 3,
    window_start: '2026-01-01T00:00:00.000Z',
    window_end: '2026-08-01T00:00:00.000Z',
    shard_total: 8,
    shard_done: 8,
    episode_count: 120,
    unmatched_exclusion_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造房间批次汇总响应测试数据。
 * @param over 需要覆盖的汇总字段
 */
function batches(over: Partial<StartupBatches> = {}): StartupBatches {
  return {
    items: [batch()],
    current: batch(),
    coverage: [{ running_set: ['K01'], usable_count: 42 }],
    expected_fingerprint: 'abc',
    is_stale: false,
    source_range: { start: SOURCE_START, end: SOURCE_END },
    ...over,
  }
}

// 测试用重算入队响应数据
const REBUILT = {
  batch_id: 'b2',
  status: 'running',
  shard_total: 44,
  window_start: SOURCE_START,
  window_end: SOURCE_END,
  is_clamped: false,
} as const

/** 创建可手动控制完成时机的延迟 Promise。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let settle: ((value: T) => void) | null = null
  const promise = new Promise<T>((done) => {
    settle = done
  })
  return { promise, resolve: (value) => settle?.(value) }
}

/**
 * 按按钮文本或无障碍名称查找按钮元素。
 * @param name 按钮文本或无障碍名称
 */
function buttonByName(name: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (node) =>
      node.textContent?.trim() === name ||
      node.getAttribute('aria-label') === name,
  )
}

/**
 * 点击指定名称的按钮并等待界面更新。
 * @param name 按钮文本或无障碍名称
 */
async function click(name: string): Promise<void> {
  const target = buttonByName(name)
  if (target === undefined) throw new Error(`找不到叫「${name}」的按钮`)
  target.click()
  await flushPromises()
}

/** 构造包含两组运行组合覆盖度的测试数据。 */
function twoCombinations(): StartupBatches {
  return batches({
    coverage: [
      { running_set: ['K01'], usable_count: 42 },
      { running_set: ['K02', 'K03'], usable_count: 3 },
    ],
  })
}

/**
 * 在组合覆盖度侧栏中选中指定组合条目。
 * @param label 目标组合文本关键字
 */
async function pickCombination(label: string): Promise<void> {
  const row = [
    ...document.querySelectorAll('[aria-label="组合覆盖"] li > button'),
  ].find((node) => node.textContent?.includes(label))
  if (row === undefined) throw new Error(`左栏里没有「${label}」`)
  row.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/**
 * 读取指定标签对应下拉选择器的当前显示文本。
 * @param field 表单项标签前缀
 */
function selectValue(field: string): string {
  const id = [...document.querySelectorAll('label')]
    .find((node) => node.textContent?.trim().startsWith(field))
    ?.getAttribute('for')
  return (
    document
      .getElementById(id ?? '')
      ?.querySelector('.dt-select__value')
      ?.textContent?.trim() ?? ''
  )
}

/**
 * 展开指定标签对应的下拉选择器。
 * @param field 表单项标签前缀
 */
async function openSelect(field: string): Promise<void> {
  const trigger = [...document.querySelectorAll('label')]
    .find((node) => node.textContent?.trim().startsWith(field))
    ?.getAttribute('for')
  document
    .getElementById(trigger ?? '')
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/**
 * 在指定下拉选择器中选择目标选项。
 * @param field 表单项标签前缀
 * @param label 目标选项文案
 */
async function pick(field: string, label: string): Promise<void> {
  await openSelect(field)
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/**
 * 填写抽取起止时间输入框并等待界面更新。
 * @param from 起始时间字符串
 * @param to 结束时间字符串
 */
async function fillRange(from: string, to: string): Promise<void> {
  for (const [label, value] of [
    ['抽取起始', from],
    ['抽取结束', to],
  ]) {
    const id = [...document.querySelectorAll('label')]
      .find((node) => node.textContent?.trim().startsWith(label ?? ''))
      ?.getAttribute('for')
    const field = document.getElementById(id ?? '')
    if (!(field instanceof HTMLInputElement)) {
      throw new Error(`找不到叫「${label}」的输入框`)
    }
    field.value = value ?? ''
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await flushPromises()
}

/** 选择默认车间与房间筛选条件。 */
async function selectRoom(): Promise<void> {
  await pick('车间', '东车间')
  await pick('房间', '注塑房')
}

/**
 * 设置当前登录用户的权限集合。
 * @param codes 权限编码列表
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  signIn(['ac:view', 'ac:manage'])
  document.body.innerHTML = ''
  useToast().clear()
  vi.spyOn(hvac, 'listWorkshops').mockResolvedValue(page([workshop()]))
  vi.spyOn(hvac, 'listRooms').mockResolvedValue(
    page([room('r1', '注塑房', 2), room('r2', '空房', 0)]),
  )
  vi.spyOn(hvac, 'listAcUnits').mockResolvedValue(page([]))
  vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([])
  vi.spyOn(hvac, 'getStartupBatches').mockResolvedValue(batches())
  vi.spyOn(hvac, 'listStartupEpisodes').mockResolvedValue(cursor([episode()]))
  vi.spyOn(hvac, 'listStartupPredictionBackfills').mockResolvedValue([])
  vi.spyOn(hvac, 'getShutdownBatches').mockResolvedValue(
    batches({
      current: batch({ id: 'sb1', logic_version: 1, episode_count: 64 }),
      coverage: [{ running_set: ['K01', 'K02'], usable_count: 24 }],
    }),
  )
  vi.spyOn(hvac, 'listShutdownEpisodes').mockResolvedValue(
    shutdownCursor([shutdownEpisode()]),
  )
  vi.spyOn(hvac, 'listShutdownPredictionBackfills').mockResolvedValue([])
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

// 图表组件测试桩
const STUBS = { DtLineChart: { template: '<div data-test="chart" />' } }

/** 挂载开机事件页并等待初始加载完成。 */
async function open() {
  const wrapper = mount(StartupsPage, {
    attachTo: document.body,
    global: { stubs: STUBS },
  })
  await flushPromises()
  return wrapper
}

/** 车间与房间筛选联动测试。 */
describe('房间筛选', () => {
  /** 验证全部车间状态下可直接按房间查询开机事件。 */
  it('车间为全部时可以直接选择房间查看开机事件', async () => {
    await open()
    expect(selectValue('车间')).toBe('全部')
    await pick('房间', '注塑房')
    expect(vi.mocked(hvac.listStartupEpisodes).mock.calls[0]?.[0]).toBe('r1')
  })

  /** 验证车间列表截断时仍支持在全部范围选择房间并提示。 */
  it('车间列表未取全时仍可在全部范围选房间并查看事件', async () => {
    vi.mocked(hvac.listWorkshops).mockResolvedValue({
      ...page([workshop()]),
      total: 201,
    })
    const wrapper = await open()
    await pick('房间', '注塑房')
    expect(wrapper.text()).toContain('车间总数超过 200 个')
    expect(wrapper.text()).toContain('25 分钟')
  })

  /** 验证全部车间模式下可区分同名房间并正确切换。 */
  it('切回全部后能按车间区分同名房间，选到下一页的房间', async () => {
    const west = { id: 'w2', name: '西车间' }
    vi.mocked(hvac.listWorkshops).mockResolvedValue(
      page([workshop(), { ...workshop(), ...west }]),
    )
    const eastRoom = room('r1', '注塑房', 2)
    const westRoom = { ...room('r9', '注塑房', 1), workshop: west }
    vi.mocked(hvac.listRooms).mockImplementation((query) => {
      if (query?.workshop_id === 'w1') return Promise.resolve(page([eastRoom]))
      const current = query?.page ?? 1
      return Promise.resolve({
        items: [current === 1 ? eastRoom : westRoom],
        page: current,
        size: 1,
        total: 2,
      })
    })
    await open()
    await selectRoom()
    await pick('车间', '全部')
    await pick('房间', '西车间 · 注塑房')
    await pick('房间', '东车间 · 注塑房')
    expect(
      vi.mocked(hvac.listStartupEpisodes).mock.calls.map(([id]) => id),
    ).toEqual(['r1', 'r1', 'r9', 'r1'])
  })

  /** 验证切换车间后迟到的全量房间列表不会覆盖当前选项。 */
  it('从全部切到指定车间后，迟到的全量房间列表不会覆盖当前选项', async () => {
    const slow = deferred<Page<Room>>()
    vi.mocked(hvac.listRooms).mockReturnValueOnce(slow.promise)
    await open()
    await pick('车间', '东车间')
    slow.resolve(page([room('r3', '装配房', 1)]))
    await flushPromises()
    await pick('房间', '注塑房')
    expect(vi.mocked(hvac.listStartupEpisodes).mock.calls[0]?.[0]).toBe('r1')
  })

  /** 验证车间列表加载失败时显示错误提示。 */
  it('车间取不回来时说出原因，而不是给一串空下拉', async () => {
    vi.mocked(hvac.listWorkshops).mockRejectedValue(new Error('boom'))
    const wrapper = await open()
    expect(wrapper.text()).toContain('请求失败')
  })

  /** 验证存在含空调房间时自动选中首间并加载批次与事件。 */
  it('有装了空调的房间时，首次打开自动选中第一个房间并加载批次与事件', async () => {
    const wrapper = await open()
    expect(selectValue('房间')).toBe('注塑房')
    expect(hvac.getStartupBatches).toHaveBeenCalledWith('r1', {
      signal: expect.any(AbortSignal),
    })
    expect(vi.mocked(hvac.listStartupEpisodes).mock.calls[0]?.[0]).toBe('r1')
    expect(wrapper.text()).toContain('25 分钟')
  })

  /** 验证无含空调房间时展示房间级概念提示且不请求批次。 */
  it('没有装了空调的房间时先说清开机事件是房间级的', async () => {
    vi.mocked(hvac.listRooms).mockResolvedValue(page([room('r2', '空房', 0)]))
    const wrapper = await open()
    expect(wrapper.text()).toContain('开机事件是房间级的')
    expect(hvac.getStartupBatches).not.toHaveBeenCalled()
  })

  /** 验证全部车间模式下房间下拉仅列出装有空调的房间。 */
  it('全部车间只列装了空调的房间', async () => {
    await open()
    await openSelect('房间')
    const options = [...document.querySelectorAll('[role="option"]')].map(
      (node) => node.textContent?.trim(),
    )
    expect(options).toEqual(['注塑房'])
  })

  /** 验证选定房间后按房间标识拉取批次与开机事件。 */
  it('选定房间后按房间取批次与事件', async () => {
    await open()
    await selectRoom()
    expect(hvac.getStartupBatches).toHaveBeenCalledWith('r1', {
      signal: expect.any(AbortSignal),
    })
    expect(vi.mocked(hvac.listStartupEpisodes).mock.calls[0]?.[0]).toBe('r1')
  })
})

/** 批次状态展示与重算抽取测试。 */
describe('批次状态', () => {
  /** 验证批次过期时在头部提示旧规则并提供重新抽取入口。 */
  it('指纹不符时说清屏幕上这份是按旧规则算的', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ is_stale: true }),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.get('header').text()).toContain('旧规则')
    expect(wrapper.get('main').text()).not.toContain('旧规则')
    expect(buttonByName('重新抽取')).toBeDefined()
  })

  /** 验证无历史批次时显示尚未抽取提示。 */
  it('没算过的房间说「还没抽取过」，不是「该重算了」', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: null, is_stale: false }),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('暂无开机事件抽取记录')
    expect(wrapper.text()).not.toContain('旧规则')
  })

  /** 验证无历史批次时仍展示开始抽取入口。 */
  it('没算过的房间也给得出抽取入口，否则第一次永远开不了头', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: null, is_stale: false }),
    )
    await open()
    await selectRoom()
    expect(buttonByName('开始抽取')).toBeDefined()
  })

  /** 验证重算进行中展示分片进度并保留上一批次事件列表。 */
  it('重算中显示分片进度，同时仍然展示上一批次的事件', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({
        current: batch({ status: 'running', shard_done: 3, shard_total: 8 }),
      }),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('3 / 8')
    expect(wrapper.text()).toContain('上一批次的完整结果')
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
  })

  /** 验证存在未匹配人工排除时显示相应数量提示。 */
  it('对不上事件的人工排除要数出来——人的判断在悄悄流失', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: batch({ unmatched_exclusion_count: 4 }) }),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('4 条人工排除')
  })

  /** 验证重新抽取提交用户在界面填写的时间区间。 */
  it('抽取用界面上填的区间，不再复用上一批次那个被钉死的窗口', async () => {
    vi.stubEnv('TZ', 'UTC')
    const rebuild = vi
      .spyOn(hvac, 'rebuildStartupBatches')
      .mockResolvedValue(REBUILT)
    mount(DtConfirmHost)
    mount(DtToastHost)
    await open()
    await selectRoom()
    await fillRange('2023-01-01T00:00', '2026-08-01T00:00')
    await click('重新抽取')
    useConfirm().resolve(true)
    await flushPromises()
    expect(rebuild).toHaveBeenCalledWith('r1', {
      window_start: '2023-01-01T00:00:00.000Z',
      window_end: '2026-08-01T00:00:00.000Z',
    })
  })

  /** 验证无历史批次的房间可按指定区间发起首次抽取。 */
  it('还没抽取过的房间也能发起第一次抽取', async () => {
    vi.stubEnv('TZ', 'UTC')
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: null }),
    )
    const rebuild = vi
      .spyOn(hvac, 'rebuildStartupBatches')
      .mockResolvedValue(REBUILT)
    mount(DtConfirmHost)
    mount(DtToastHost)
    await open()
    await selectRoom()
    await fillRange('2023-01-01T00:00', '2026-08-01T00:00')
    await click('开始抽取')
    useConfirm().resolve(true)
    await flushPromises()
    expect(rebuild).toHaveBeenCalledWith('r1', {
      window_start: '2023-01-01T00:00:00.000Z',
      window_end: '2026-08-01T00:00:00.000Z',
    })
  })

  /** 验证抽取前弹出分片跨度确认且取消时不发起请求。 */
  it('抽取前要确认，说清这次跨多大；点取消就什么都不发', async () => {
    vi.stubEnv('TZ', 'UTC')
    const rebuild = vi.spyOn(hvac, 'rebuildStartupBatches')
    mount(DtConfirmHost)
    await open()
    await selectRoom()
    await fillRange('2023-01-01T00:00', '2026-08-01T00:00')
    await click('重新抽取')
    expect(document.body.textContent).toContain('个月度分片')
    useConfirm().resolve(false)
    await flushPromises()
    expect(rebuild).not.toHaveBeenCalled()
  })

  /** 验证区间留空时提交空载荷以代表全部历史。 */
  it('不填区间就是全部历史：一个 window 字段都不发，也不发上一批次那个', async () => {
    const rebuild = vi
      .spyOn(hvac, 'rebuildStartupBatches')
      .mockResolvedValue(REBUILT)
    mount(DtConfirmHost)
    mount(DtToastHost)
    await open()
    await selectRoom()
    await click('重新抽取')
    useConfirm().resolve(true)
    await flushPromises()
    expect(rebuild).toHaveBeenCalledWith('r1', {})
  })

  /** 验证仅填写单端时间时仅传递该端字段。 */
  it('只填一端时另一端不发，交给后端按数据源算', async () => {
    vi.stubEnv('TZ', 'UTC')
    const rebuild = vi
      .spyOn(hvac, 'rebuildStartupBatches')
      .mockResolvedValue(REBUILT)
    mount(DtConfirmHost)
    mount(DtToastHost)
    await open()
    await selectRoom()
    await fillRange('2025-01-01T00:00', '')
    await click('重新抽取')
    useConfirm().resolve(true)
    await flushPromises()
    expect(rebuild).toHaveBeenCalledWith('r1', {
      window_start: '2025-01-01T00:00:00.000Z',
    })
  })

  /** 验证抽取入队失败时展示错误信息且不提示已排队。 */
  it('入队失败时说出原因，不谎报「已排队」', async () => {
    vi.spyOn(hvac, 'rebuildStartupBatches').mockRejectedValue(new Error('boom'))
    mount(DtConfirmHost)
    mount(DtToastHost)
    const wrapper = await open()
    await selectRoom()
    await click('重新抽取')
    useConfirm().resolve(true)
    await flushPromises()
    expect(wrapper.text()).toContain('请求失败')
    expect(document.body.textContent).not.toContain('已排队抽取')
  })

  /** 验证抽取区间被收窄时向用户明确提示。 */
  it('区间被数据源实际范围夹过时要说出来，不能让人以为抽全了', async () => {
    vi.stubEnv('TZ', 'UTC')
    vi.spyOn(hvac, 'rebuildStartupBatches').mockResolvedValue({
      ...REBUILT,
      is_clamped: true,
    })
    mount(DtConfirmHost)
    mount(DtToastHost)
    await open()
    await selectRoom()
    await click('重新抽取')
    useConfirm().resolve(true)
    await flushPromises()
    expect(document.body.textContent).toContain('收窄')
  })

  /** 验证上一批次失败时提示结果可能不完整。 */
  it('上一次抽取失败时说清屏幕上的数据可能不完整', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: batch({ status: 'failed' }) }),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('可能不完整')
  })

  /** 验证缺少数据源绑定时提供配置引导并禁用抽取。 */
  it('房间没绑数据源时给去处，而不是一个填了就报错的空 picker', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({
        source_range: null,
        source_checks: [
          {
            ac_unit_id: 'a1',
            serial: 'K01',
            status: 'missing_binding',
            available_range: null,
          },
        ],
      }),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('数据与达标')
    expect(buttonByName('重新抽取')?.disabled).toBe(true)
  })

  /** 验证状态条展示数据源可用范围与当前模式文案。 */
  it('可用区间说给用户听，「全部历史」到底是多长才有着落', async () => {
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('数据源现有')
    expect(wrapper.text()).toContain('当前：全部历史')
  })
})

/** 组合覆盖度与事件筛选联动测试。 */
describe('组合覆盖度', () => {
  /** 验证展示各组合可用事件数量并标记低样本组合。 */
  it('列出每个组合攒了多少可用事件', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({
        coverage: [
          { running_set: ['K01'], usable_count: 42 },
          { running_set: ['K02', 'K03'], usable_count: 3 },
        ],
      }),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('42 条')
    expect(wrapper.text()).toContain('3 条')
    expect(wrapper.text()).toContain('样本太少')
  })

  /** 验证点击侧栏组合项同步更新事件筛选与工具条下拉显示。 */
  it('点左栏一条就把事件筛到它，走的还是工具条那个筛选器', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(twoCombinations())
    await open()
    await selectRoom()
    await pickCombination('K02、K03')
    const last = vi.mocked(hvac.listStartupEpisodes).mock.calls.at(-1)
    expect(last?.[1]?.running_set).toBe('K02,K03')
    expect(selectValue('运行组合')).toBe('K02、K03（3）')
  })

  /** 验证再次点击已选组合项清除组合筛选条件。 */
  it('再点一次选中的那条就回到全部组合', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(twoCombinations())
    await open()
    await selectRoom()
    await pickCombination('K02、K03')
    await pickCombination('K02、K03')
    const last = vi.mocked(hvac.listStartupEpisodes).mock.calls.at(-1)
    expect(last?.[1]?.running_set).toBeUndefined()
    expect(selectValue('运行组合')).toBe('全部组合')
  })
})

/** 页面左右分栏与内部滚动布局测试。 */
describe('左右分栏', () => {
  /** 验证组合栏与事件栏分别使用独立可滚动分栏容器。 */
  it('组合在左、事件在右，两栏各自在自己那格里滚', async () => {
    const wrapper = await open()
    await selectRoom()
    const split = wrapper.get('.dt-resizable-layout')
    expect(split.classes()).toEqual(
      expect.arrayContaining(['min-h-0', 'flex-1']),
    )
    expect(
      split.find('[data-pane="coverage"] [aria-label="组合覆盖"]').exists(),
    ).toBe(true)
    expect(split.find('[data-pane="episodes"] .dt-data-view').exists()).toBe(
      true,
    )
    expect(split.find('[role="separator"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="组合覆盖"] ul').classes()).toEqual(
      expect.arrayContaining(['overflow-y-auto', 'min-h-0']),
    )
    expect(wrapper.find('.dt-data-view').classes()).toEqual(
      expect.arrayContaining(['min-h-0', 'flex-1']),
    )
  })

  /** 验证页面根容器撑满可用高度以避免整页外溢滚动。 */
  it('页面根节点吃满高度，滚动不外溢到整页', async () => {
    const wrapper = await open()
    const root = wrapper
      .findAll('div')
      .find((node) => node.classes().includes('h-full'))
    expect(root?.classes()).toEqual(
      expect.arrayContaining(['flex', 'flex-col', 'min-h-0']),
    )
  })
})

/** 开机事件列表展示与筛选测试。 */
describe('事件列表', () => {
  /** 验证行内图标操作按钮在聚焦时呈现对应提示文案。 */
  it('曲线和排除操作显示图标，键盘聚焦时说明操作含义', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([
        episode(),
        episode({
          started_at: SOURCE_START,
          is_excluded: true,
          exclusion_reason: '检修',
        }),
      ]),
    )
    const wrapper = await open()
    await selectRoom()
    for (const [label, hint] of [
      ['曲线', '查看开机曲线'],
      ['排除', '从训练中排除本次开机事件'],
      ['撤销排除', '撤销排除，允许本次事件参与训练'],
    ] as const) {
      const button = wrapper.get(`tbody button[aria-label="${label}"]`)
      expect(button.find('svg').exists()).toBe(true)
      await button.trigger('focusin')
      await flushPromises()
      expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(hint)
      await button.trigger('focusout')
      await flushPromises()
    }
  })

  /** 验证零分钟达标时长正确显示为 0 分钟。 */
  it('达标时长 0 显示成 0 分钟，不是空也不是破折号', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([episode({ duration_minutes: 0, complied_at: STAMP })]),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('0 分钟')
  })

  /** 验证不可用结局的事件默认仍展示于列表中。 */
  it('不可用的结局默认也列出来——丢弃原因说明数据为什么少', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([
        episode({
          outcome: 'timeout',
          complied_at: null,
          duration_minutes: null,
        }),
      ]),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('超时未达标')
  })

  /** 验证已排除事件保留在列表中并展示排除标识和原因。 */
  it('被排除的事件留在列表里并标出原因，不会消失', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([episode({ is_excluded: true, exclusion_reason: '现场检修' })]),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.text()).toContain('已排除')
    expect(wrapper.text()).toContain('现场检修')
  })

  /** 验证切换结果筛选条件后携带对应参数重新加载。 */
  it('换筛选会带上参数重取', async () => {
    await open()
    await selectRoom()
    await pick('结果', '可用')
    const last = vi.mocked(hvac.listStartupEpisodes).mock.calls.at(-1)
    expect(last?.[1]?.outcome).toBe('usable')
  })

  /** 验证列表请求按单页容量分页拉取。 */
  it('只取一页，不把整段历史一次性拉下来', async () => {
    await open()
    await selectRoom()
    expect(vi.mocked(hvac.listStartupEpisodes).mock.calls[0]?.[1]?.limit).toBe(
      EPISODE_PAGE_SIZE,
    )
  })
})

/** 开机事件游标翻页与页大小切换测试。 */
describe('翻页', () => {
  /** 验证游标翻页、回跳已访问页及调整每页条数行为。 */
  it('通用分页器能按游标选页、跳回已访问页，改每页条数只重取一次首页', async () => {
    const list = vi.mocked(hvac.listStartupEpisodes)
    list
      .mockResolvedValueOnce(cursor([episode()], 'C1'))
      .mockResolvedValueOnce(cursor([episode()], 'C2'))
      .mockResolvedValueOnce(cursor([episode()]))
      .mockResolvedValueOnce(cursor([episode()], 'C1'))
    const wrapper = await open()
    const pager = wrapper.get('nav.dt-pagination[aria-label="开机事件翻页"]')
    expect(pager.text()).not.toContain('共')
    await click('2')
    await click('3')
    expect(pager.get('[aria-current="page"]').text()).toBe('3')
    await click('1')
    await click('下一页')
    await pager.get('[aria-label="每页条数"]').trigger('click')
    await flushPromises()
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((item) => item.textContent?.trim() === '50 条/页')
    expect(option).toBeDefined()
    option?.click()
    await flushPromises()
    expect(list.mock.calls.map(([, query]) => query?.after)).toEqual([
      undefined,
      'C1',
      'C2',
      undefined,
      'C1',
      undefined,
    ])
    expect(list.mock.calls.at(-1)?.[1]?.limit).toBe(50)
    expect(pager.get('[aria-current="page"]').text()).toBe('1')
  })

  /** 验证翻至下一页时传递游标并替换当前页内容。 */
  it('下一页把游标原样带回，并**替换**当前页——DOM 里始终只有一页', async () => {
    vi.mocked(hvac.listStartupEpisodes)
      .mockResolvedValueOnce(cursor([episode()], 'CURSOR-1'))
      .mockResolvedValueOnce(
        cursor([episode({ started_at: '2026-08-12T05:00:00.000Z' })]),
      )
    const wrapper = await open()
    await click('下一页')
    expect(vi.mocked(hvac.listStartupEpisodes).mock.calls[1]?.[1]?.after).toBe(
      'CURSOR-1',
    )
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.text()).toContain('第 2 页')
  })

  /** 验证返回上一页时回到首页且不附带游标参数。 */
  it('翻过去再翻回来，回到第一页那几条', async () => {
    vi.mocked(hvac.listStartupEpisodes)
      .mockResolvedValueOnce(cursor([episode()], 'CURSOR-1'))
      .mockResolvedValueOnce(
        cursor([
          episode({
            started_at: '2026-08-12T05:00:00.000Z',
            duration_minutes: 88,
          }),
        ]),
      )
      .mockResolvedValueOnce(
        cursor([episode({ duration_minutes: 11 })], 'CURSOR-1'),
      )
    const wrapper = await open()
    await click('下一页')
    expect(wrapper.text()).toContain('88 分钟')
    await click('上一页')
    expect(
      vi.mocked(hvac.listStartupEpisodes).mock.calls[2]?.[1]?.after,
    ).toBeUndefined()
    expect(wrapper.text()).toContain('11 分钟')
    expect(wrapper.text()).not.toContain('88 分钟')
    expect(wrapper.text()).toContain('第 1 页')
  })

  /** 验证处于首页时点击上一页不会重复发起请求。 */
  it('第一页上翻不出「上一页」的请求', async () => {
    await open()
    await click('上一页')
    expect(hvac.listStartupEpisodes).toHaveBeenCalledTimes(1)
  })

  /** 验证切换筛选条件时重置游标并从首页重新加载。 */
  it('换筛选把游标栈清空，重新从第一页取——不会翻进上一串结果的中间', async () => {
    vi.mocked(hvac.listStartupEpisodes)
      .mockResolvedValueOnce(cursor([episode()], 'CURSOR-1'))
      .mockResolvedValueOnce(cursor([episode()], 'CURSOR-2'))
    const wrapper = await open()
    await selectRoom()
    await click('下一页')
    await pick('结果', '可用')
    const last = vi.mocked(hvac.listStartupEpisodes).mock.calls.at(-1)
    expect(last?.[1]?.outcome).toBe('usable')
    expect(last?.[1]?.after).toBeUndefined()
    expect(wrapper.text()).toContain('第 1 页')
  })

  /** 验证切换房间时重置游标并从首页加载新房间事件。 */
  it('换房间同样从第一页起，不接着上一个房间的游标翻', async () => {
    vi.mocked(hvac.listRooms).mockResolvedValue(
      page([room('r1', '注塑房', 2), room('r3', '装配房', 4)]),
    )
    vi.mocked(hvac.listStartupEpisodes)
      .mockResolvedValueOnce(cursor([episode()], 'CURSOR-1'))
      .mockResolvedValueOnce(cursor([episode()], 'CURSOR-2'))
    await open()
    await selectRoom()
    await click('下一页')
    await pick('房间', '装配房')
    const last = vi.mocked(hvac.listStartupEpisodes).mock.calls.at(-1)
    expect(last?.[0]).toBe('r3')
    expect(last?.[1]?.after).toBeUndefined()
  })
})

/** 人工排除与撤销排除操作测试。 */
describe('人工排除', () => {
  /** 验证只读权限下隐藏写操作入口但保留查看曲线入口。 */
  it('只读账号看不到写入口——那三个端点要 ac:manage', async () => {
    setActivePinia(createPinia())
    signIn(['ac:view'])
    await open()
    await selectRoom()
    expect(buttonByName('排除')).toBeUndefined()
    expect(buttonByName('重新抽取')).toBeUndefined()
    expect(buttonByName('曲线')).toBeDefined()
  })

  /** 验证填写原因提交人工排除并携带对应参数。 */
  it('排除要填原因，提交后重取列表', async () => {
    const put = vi.spyOn(hvac, 'putStartupExclusion').mockResolvedValue({
      started_at: STAMP,
      reason: '现场检修',
      excluded_by: 'alice',
      created_at: STAMP,
    })
    mount(DtToastHost)
    await open()
    await selectRoom()
    await click('排除')
    const box = document.querySelector('textarea')
    if (box === null) throw new Error('没有填原因的输入框')
    box.value = '现场检修'
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    await click('确认排除')
    expect(put).toHaveBeenCalledWith('r1', STAMP, '现场检修')
  })

  /** 验证非首页执行排除后仍停留在当前页刷新。 */
  it('在第二页上排除后留在第二页，不把人甩回第一页', async () => {
    vi.mocked(hvac.listStartupEpisodes)
      .mockResolvedValueOnce(cursor([episode()], 'CURSOR-1'))
      .mockResolvedValue(
        cursor([episode({ started_at: '2026-08-12T05:00:00.000Z' })], 'C2'),
      )
    vi.spyOn(hvac, 'putStartupExclusion').mockResolvedValue({
      started_at: STAMP,
      reason: '现场检修',
      excluded_by: 'alice',
      created_at: STAMP,
    })
    mount(DtToastHost)
    const wrapper = await open()
    await click('下一页')
    await click('排除')
    const box = document.querySelector('textarea')
    if (box === null) throw new Error('没有填原因的输入框')
    box.value = '现场检修'
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    await click('确认排除')
    expect(
      vi.mocked(hvac.listStartupEpisodes).mock.calls.at(-1)?.[1]?.after,
    ).toBe('CURSOR-1')
    expect(wrapper.text()).toContain('第 2 页')
  })

  /** 验证排除失败时在弹窗内展示失败提示。 */
  it('排除失败时把原因显示在弹窗里，不静默关掉', async () => {
    vi.spyOn(hvac, 'putStartupExclusion').mockRejectedValue(new Error('boom'))
    await open()
    await selectRoom()
    await click('排除')
    const box = document.querySelector('textarea')
    if (box === null) throw new Error('没有填原因的输入框')
    box.value = '现场检修'
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    await click('确认排除')
    expect(document.body.textContent).toContain('请求失败')
  })

  /** 验证确认后调用撤销排除接口并刷新列表。 */
  it('确认后才真的撤销，并重取列表', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([episode({ is_excluded: true, exclusion_reason: '检修' })]),
    )
    const remove = vi
      .spyOn(hvac, 'deleteStartupExclusion')
      .mockResolvedValue(undefined)
    mount(DtConfirmHost)
    mount(DtToastHost)
    await open()
    await selectRoom()
    await click('撤销排除')
    useConfirm().resolve(true)
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('r1', STAMP)
  })

  /** 验证撤销排除失败时提示错误并保留已排除状态。 */
  it('撤销失败时提示出来，列表不假装已经撤销了', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([episode({ is_excluded: true, exclusion_reason: '检修' })]),
    )
    vi.spyOn(hvac, 'deleteStartupExclusion').mockRejectedValue(
      new Error('boom'),
    )
    mount(DtConfirmHost)
    mount(DtToastHost)
    const wrapper = await open()
    await selectRoom()
    await click('撤销排除')
    useConfirm().resolve(true)
    await flushPromises()
    expect(document.body.textContent).toContain('请求失败')
    expect(wrapper.text()).toContain('已排除')
  })

  /** 验证取消撤销排除确认时不发起撤销请求。 */
  it('撤销排除要先二次确认，点掉就什么都不做', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([episode({ is_excluded: true, exclusion_reason: '检修' })]),
    )
    const remove = vi.spyOn(hvac, 'deleteStartupExclusion')
    mount(DtConfirmHost)
    await open()
    await selectRoom()
    await click('撤销排除')
    useConfirm().resolve(false)
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })
})

/** 开机事件曲线下钻弹窗测试。 */
describe('下钻曲线', () => {
  /** 验证打开曲线弹窗时按运行组合中的对应机组查询采样。 */
  it('点「曲线」按运行组合里那台取起始前后的采样', async () => {
    vi.mocked(hvac.listAcUnits).mockResolvedValue(
      page([
        {
          id: 'a1',
          serial: 'K01',
          name: '东侧机',
          room: { id: 'r1', name: '注塑房' },
          workshop: { id: 'w1', name: '东车间' },
          created_at: STAMP,
          updated_at: STAMP,
        },
      ]),
    )
    const samples = vi
      .spyOn(hvac, 'listRawSamples')
      .mockResolvedValue({ items: [], next: null, has_more: false })
    await open()
    await selectRoom()
    await click('曲线')
    expect(samples).toHaveBeenCalled()
    expect(vi.mocked(samples).mock.calls[0]?.[0]).toBe('a1')
  })

  /** 验证运行组合无匹配台账机组时展示无法绘制曲线提示。 */
  it('运行组合里没有台账认得的空调时说清画不出来，而不是给一张空图', async () => {
    vi.mocked(hvac.listAcUnits).mockResolvedValue(page([]))
    await open()
    await selectRoom()
    await click('曲线')
    expect(document.body.textContent).toContain('无法绘制曲线')
  })
})

/** 并发请求竞态防护测试。 */
describe('竞态', () => {
  /** 验证迟到的旧事件列表响应不会覆盖最新结果。 */
  it('连着换两个房间时，先发起那次的事件不许盖掉后一次的', async () => {
    const slow = deferred<CursorPage<StartupEpisode>>()
    const fast = deferred<CursorPage<StartupEpisode>>()
    vi.mocked(hvac.listStartupEpisodes)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const wrapper = await open()
    await pick('结果', '可用')

    fast.resolve(cursor([episode({ duration_minutes: 88 })]))
    await flushPromises()
    slow.resolve(cursor([episode({ duration_minutes: 11 })]))
    await flushPromises()

    expect(wrapper.text()).toContain('88 分钟')
    expect(wrapper.text()).not.toContain('11 分钟')
  })

  /** 验证迟到的旧批次响应不会覆盖新房间的批次状态。 */
  it('批次那条也各算各的序号，慢的一次不许盖掉新房间的批次', async () => {
    vi.mocked(hvac.listRooms).mockResolvedValue(
      page([room('r1', '注塑房', 2), room('r3', '装配房', 4)]),
    )
    const slow = deferred<StartupBatches>()
    const fast = deferred<StartupBatches>()
    vi.mocked(hvac.getStartupBatches)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const wrapper = await open()
    await pick('房间', '装配房')

    fast.resolve(batches({ current: batch({ episode_count: 777 }) }))
    await flushPromises()
    slow.resolve(batches({ current: batch({ episode_count: 111 }) }))
    await flushPromises()

    expect(wrapper.text()).toContain('777 条事件')
    expect(wrapper.text()).not.toContain('111 条事件')
  })
})

/** 房间切换与运行中轮询行为测试。 */
describe('换房间与轮询', () => {
  /** 配置两个可选房间的模拟响应。 */
  function twoRooms(): void {
    vi.mocked(hvac.listRooms).mockResolvedValue(
      page([room('r1', '注塑房', 2), room('r3', '装配房', 4)]),
    )
  }

  /** 验证切换房间时清除上一房间的运行组合筛选。 */
  it('⚠ 换房间清掉上一个房间的运行组合筛选', async () => {
    twoRooms()
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(twoCombinations())
    await open()
    await selectRoom()
    await pickCombination('K02')
    await pick('房间', '装配房')
    const last = vi.mocked(hvac.listStartupEpisodes).mock.calls.at(-1)
    expect(last?.[0]).toBe('r3')
    expect(last?.[1]?.running_set).toBeUndefined()
  })

  /** 验证切换车间导致房间暂空时不会以空房间标识请求事件。 */
  it('⚠ 带着组合筛选换车间、房间被作废时，不拿空房间去取事件', async () => {
    vi.mocked(hvac.listWorkshops).mockResolvedValue(
      page([workshop(), { ...workshop(), id: 'w2', name: '西车间' }]),
    )
    const west = { id: 'w2', name: '西车间' }
    vi.mocked(hvac.listRooms).mockImplementation((query) =>
      Promise.resolve(
        query?.workshop_id === 'w2'
          ? page([{ ...room('r9', '仓库', 1), workshop: west }])
          : page([room('r1', '注塑房', 2)]),
      ),
    )
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(twoCombinations())
    await open()
    await selectRoom()
    await pickCombination('K02')
    await pick('车间', '西车间')
    const rooms = vi
      .mocked(hvac.listStartupEpisodes)
      .mock.calls.map((call) => call[0])
    expect(rooms).not.toContain('')
  })

  /** 验证换房间后批次加载失败时不残留上一房间的批次与覆盖度。 */
  it('⚠ 换房间后批次取数失败，不再摆着上一个房间的批次与覆盖度', async () => {
    twoRooms()
    vi.mocked(hvac.getStartupBatches)
      .mockResolvedValueOnce(
        batches({ current: batch({ episode_count: 555 }) }),
      )
      .mockRejectedValueOnce(new Error('boom'))
    const wrapper = await open()
    expect(wrapper.text()).toContain('555 条事件')
    await pick('房间', '装配房')
    expect(wrapper.text()).not.toContain('555 条事件')
    expect(
      document.querySelectorAll('[aria-label="组合覆盖"] li > button'),
    ).toHaveLength(0)
  })

  /** 验证抽取运行中定期轮询并在完成后刷新事件且停止轮询。 */
  it('⚠ 抽取进行中定时回读进度，跑完后刷新事件且不再轮询', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(hvac.getStartupBatches)
        .mockResolvedValueOnce(
          batches({ current: batch({ status: 'running', shard_done: 2 }) }),
        )
        .mockResolvedValue(batches())
      await open()
      const before = vi.mocked(hvac.getStartupBatches).mock.calls.length
      const episodesBefore = vi.mocked(hvac.listStartupEpisodes).mock.calls
        .length
      await vi.advanceTimersByTimeAsync(5000)
      await flushPromises()
      expect(vi.mocked(hvac.getStartupBatches).mock.calls.length).toBe(
        before + 1,
      )
      expect(
        vi.mocked(hvac.listStartupEpisodes).mock.calls.length,
      ).toBeGreaterThan(episodesBefore)
      await vi.advanceTimersByTimeAsync(10000)
      expect(vi.mocked(hvac.getStartupBatches).mock.calls.length).toBe(
        before + 1,
      )
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证批次加载中不提前显示未抽取空状态文案。 */
  it('批次还在取时不抢先说「还没有抽取过」', async () => {
    const slow = deferred<StartupBatches>()
    vi.mocked(hvac.getStartupBatches).mockReturnValue(slow.promise)
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).not.toContain('暂无开机事件抽取记录')
    expect(wrapper.text()).not.toContain('还没有可用的数据源')
    slow.resolve(batches())
    await flushPromises()
  })

  /** 验证批次加载失败时提供重试操作并可恢复。 */
  it('批次取数失败给一个重试', async () => {
    vi.mocked(hvac.getStartupBatches)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(batches())
    await open()
    await click('重试')
    expect(hvac.getStartupBatches).toHaveBeenCalledTimes(2)
  })
})

/** 下钻曲线单次请求与目录容错测试。 */
describe('下钻曲线只取一次', () => {
  /** 验证打开曲线仅发起一次采样数据请求。 */
  it('⚠ 点「曲线」只发一次采样请求', async () => {
    vi.mocked(hvac.listAcUnits).mockResolvedValue(
      page([
        {
          id: 'a1',
          serial: 'K01',
          name: '东侧机',
          room: { id: 'r1', name: '注塑房' },
          workshop: { id: 'w1', name: '东车间' },
          created_at: STAMP,
          updated_at: STAMP,
        },
      ]),
    )
    const samples = vi
      .spyOn(hvac, 'listRawSamples')
      .mockResolvedValue({ items: [], next: null, has_more: false })
    await open()
    await selectRoom()
    await click('曲线')
    expect(samples).toHaveBeenCalledTimes(1)
  })

  /** 验证指标目录加载失败时页面仍可正常渲染。 */
  it('指标目录取不到不抛未处理的拒绝', async () => {
    vi.mocked(hvac.listAcDatasets).mockRejectedValue(new Error('boom'))
    const wrapper = await open()
    expect(wrapper.exists()).toBe(true)
  })
})

describe('预测时长列与历史补全', () => {
  it('展示开机事件预测时长并在确认后发起历史预测补全', async () => {
    vi.mocked(hvac.listStartupEpisodes).mockResolvedValue(
      cursor([
        episode({
          duration_minutes: 25,
          predicted_duration_minutes: 22.5,
          prediction_source: 'recorded',
        }),
      ]),
    )
    const triggerSpy = vi
      .spyOn(hvac, 'backfillStartupPredictions')
      .mockResolvedValue({
        id: 'bf-1',
        room_id: 'r1',
        batch_id: 'b1',
        status: 'queued',
        should_recompute_backfilled: false,
        total_count: 10,
        processed_count: 0,
        predicted_count: 0,
        unavailable_count: 0,
        skipped_count: 0,
        error: null,
        requested_by: 'alice',
        completed_at: null,
        created_at: STAMP,
        updated_at: STAMP,
      })

    mount(DtConfirmHost)
    mount(DtToastHost)
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('预测时长')
    expect(wrapper.text()).toContain('22.5 分钟')

    await click('补全历史预测')
    useConfirm().resolve(true)
    await flushPromises()
    expect(triggerSpy).toHaveBeenCalledWith('r1', {
      should_recompute_backfilled: false,
    })
  })
})

describe('切换开关机事件', () => {
  it('切到关机事件后沿用当前房间并展示失标与维持时长及关机预测', async () => {
    vi.mocked(hvac.listShutdownEpisodes).mockResolvedValue(
      shutdownCursor([
        shutdownEpisode({
          loss_minutes: 18,
          hold_minutes: 18,
          predicted_loss_minutes: 20.5,
          prediction_source: 'recorded',
        }),
      ]),
    )
    const wrapper = await open()
    await selectRoom()
    expect(wrapper.text()).toContain('25 分钟')

    await click('关机事件')
    expect(hvac.getShutdownBatches).toHaveBeenCalledWith('r1', {
      signal: expect.any(AbortSignal),
    })
    expect(vi.mocked(hvac.listShutdownEpisodes).mock.calls[0]?.[0]).toBe('r1')
    expect(wrapper.text()).toContain('64 条事件')
    expect(wrapper.text()).toContain('18 分钟')
    expect(wrapper.text()).toContain('20.5 分钟')
    expect(wrapper.text()).toContain('可用（已失标）')

    await click('开机事件')
    expect(wrapper.text()).toContain('25 分钟')
  })

  it('关机视图下的人工排除、重算与历史预测补全均调用关机接口', async () => {
    const put = vi.spyOn(hvac, 'putShutdownExclusion').mockResolvedValue({
      started_at: STAMP,
      reason: '检修停机',
      excluded_by: 'alice',
      created_at: STAMP,
    })
    const rebuild = vi
      .spyOn(hvac, 'rebuildShutdownBatches')
      .mockResolvedValue(REBUILT)
    const backfill = vi
      .spyOn(hvac, 'backfillShutdownPredictions')
      .mockResolvedValue({
        id: 'sbf-1',
        room_id: 'r1',
        batch_id: 'sb1',
        status: 'queued',
        should_recompute_backfilled: false,
        total_count: 10,
        processed_count: 0,
        predicted_count: 0,
        unavailable_count: 0,
        skipped_count: 0,
        error: null,
        requested_by: 'alice',
        completed_at: null,
        created_at: STAMP,
        updated_at: STAMP,
      })

    mount(DtConfirmHost)
    mount(DtToastHost)
    await open()
    await selectRoom()
    await click('关机事件')

    await click('排除')
    const box = document.querySelector('textarea')
    if (box === null) throw new Error('没有填原因的输入框')
    box.value = '检修停机'
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    await click('确认排除')
    expect(put).toHaveBeenCalledWith('r1', STAMP, '检修停机')

    await click('重新抽取')
    useConfirm().resolve(true)
    await flushPromises()
    expect(rebuild).toHaveBeenCalledWith('r1', {})

    await click('补全历史预测')
    useConfirm().resolve(true)
    await flushPromises()
    expect(backfill).toHaveBeenCalledWith('r1', {
      should_recompute_backfilled: false,
    })
  })
})
