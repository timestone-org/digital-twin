/**
 * @fileoverview 空调台账页的列表展示、筛选、权限控制与增删改交互测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { AcUnit, Room, Workshop } from '@dt/contracts'

import { DtConfirmHost, DtToastHost, useConfirm, useToast } from '@dt/ui'

import * as hvac from '@/api/hvac'
import UnitsPage from '@/pages/Hvac/Units/index.vue'
import { useAuthStore } from '@/stores/auth'

const routeQuery = vi.hoisted((): Record<string, string> => ({}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/hvac/units', query: routeQuery }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/**
 * 构造空调机组测试数据。
 * @param over 需要覆盖的机组字段
 */
function acUnit(over: Partial<AcUnit> = {}): AcUnit {
  return {
    id: 'a1',
    serial: 'AC-A-101',
    name: '东侧机',
    room: { id: 'r1', name: '注塑房' },
    workshop: { id: 'w1', name: '东车间' },
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

/** 构造车间测试数据。 */
function workshop(): Workshop {
  return {
    id: 'w1',
    name: '东车间',
    room_count: 1,
    ac_unit_count: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
}

/** 构造房间测试数据。 */
function room(): Room {
  return {
    id: 'r1',
    name: '注塑房',
    workshop: { id: 'w1', name: '东车间' },
    ac_unit_count: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }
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
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  delete routeQuery.configure
  localStorage.clear()
  vi.spyOn(hvac, 'listAcUnits').mockResolvedValue({
    items: [acUnit()],
    page: 1,
    size: 20,
    total: 1,
  })
  vi.spyOn(hvac, 'listWorkshops').mockResolvedValue({
    items: [workshop()],
    page: 1,
    size: 200,
    total: 1,
  })
  vi.spyOn(hvac, 'listRooms').mockResolvedValue({
    items: [room()],
    page: 1,
    size: 200,
    total: 1,
  })
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/** 初始化机组配置抽屉所需的模拟读取接口。 */
function mockConfigurationReads(): void {
  vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([])
  vi.spyOn(hvac, 'listAcDataBindings').mockResolvedValue([])
  vi.spyOn(hvac, 'getAcCompliancePolicy').mockResolvedValue({
    non_winter: [],
    winter: [],
    winter_period: null,
    effective_season: 'non_winter',
    effective_at: '2026-01-01T00:00:00Z',
    timezone: 'Asia/Shanghai',
  })
}

/**
 * 以指定权限挂载空调台账页并等待异步加载完成。
 * @param codes 权限编码列表
 */
async function render(codes: string[]) {
  signIn(codes)
  const wrapper = mount(UnitsPage)
  await flushPromises()
  return wrapper
}

/**
 * 以指定权限挂载空调台账页及其全局反馈宿主。
 * @param codes 权限编码列表
 */
async function renderWithHosts(codes: string[]) {
  const wrapper = await render(codes)
  mount(DtConfirmHost)
  mount(DtToastHost)
  await flushPromises()
  return wrapper
}

/**
 * 按按钮文本触发组件内按钮点击并等待界面更新。
 * @param wrapper 组件测试包装器
 * @param text 按钮文本关键字
 */
async function clickByText(
  wrapper: ReturnType<typeof mount>,
  text: string,
): Promise<void> {
  const button = wrapper
    .findAll('button')
    .find((node) => node.text().includes(text))
  await button?.trigger('click')
  await flushPromises()
}

/**
 * 在指定序号的下拉选择器中选择目标选项。
 * @param wrapper 组件测试包装器
 * @param index 下拉选择器序号
 * @param label 目标选项文案
 */
async function pickInSelect(
  wrapper: ReturnType<typeof mount>,
  index: number,
  label: string,
): Promise<void> {
  await wrapper.findAll('.dt-select__trigger')[index]?.trigger('click')
  await flushPromises()
  const option = [...document.querySelectorAll('.dt-select-menu__item')].find(
    (node) => node.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/**
 * 点击确认弹窗中文本匹配的按钮并等待界面更新。
 * @param text 按钮文本关键字
 */
async function clickInConfirm(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((node) =>
    node.textContent?.includes(text),
  )
  button?.click()
  await flushPromises()
}

/** 空调台账页核心功能测试。 */
describe('空调台账页', () => {
  /** 验证台账行展示序号、名称及所属车间和房间。 */
  it('一行里同时给出序号、名称与逐级展开的所属位置', async () => {
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).toContain('AC-A-101')
    expect(wrapper.text()).toContain('东侧机')
    expect(wrapper.text()).toContain('东车间')
    expect(wrapper.text()).toContain('注塑房')
  })

  /** 验证只读权限下隐藏新建与全部行内写操作入口。 */
  it('只读账号看不到任何写入口', async () => {
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).not.toContain('新建空调')
    expect(wrapper.find('[aria-label="编辑空调"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="删除空调"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="数据与达标"]').exists()).toBe(false)
  })

  /** 验证具备管理权限时展示新建和行内配置操作。 */
  it('持 ac:manage 才出现新建与行内操作', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    expect(wrapper.text()).toContain('新建空调')
    expect(wrapper.find('[aria-label="编辑空调"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="数据与达标"]').exists()).toBe(true)
  })

  /** 验证点击数据与达标按钮打开对应机组的配置抽屉。 */
  it('点数据与达标打开的是这一台的配置', async () => {
    mockConfigurationReads()
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="数据与达标"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('数据与达标 · AC-A-101')
    expect(hvac.listAcDataBindings).toHaveBeenCalledWith('a1')
  })

  /** 验证页面加载时自动拉取车间选项列表。 */
  it('进页面就把车间选项拉回来，供筛选与建档共用', async () => {
    await render(['ac:view'])
    expect(hvac.listWorkshops).toHaveBeenCalled()
  })

  /** 验证未选车间时禁用房间选择器并提示前置条件。 */
  it('没选车间时房间选择器是禁用的，并明确标示筛选范围', async () => {
    const wrapper = await render(['ac:view'])
    const triggers = wrapper.findAll('.dt-select__trigger')
    expect(triggers[0]?.text()).toContain('全部车间')
    expect(triggers[1]?.text()).toContain('房间（先选车间）')
    expect(triggers[1]?.attributes('disabled')).toBeDefined()
    await pickInSelect(wrapper, 0, '东车间')
    expect(wrapper.findAll('.dt-select__trigger')[1]?.text()).toContain(
      '全部房间',
    )
  })

  /** 验证删除操作需经二次确认并在删除后刷新列表。 */
  it('删除必须二次确认，且确认框说清楚会发生什么', async () => {
    const remove = vi.spyOn(hvac, 'deleteAcUnit').mockResolvedValue()
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="删除空调"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('不可恢复')
    expect(remove).not.toHaveBeenCalled()

    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledWith('a1')
    expect(hvac.listAcUnits).toHaveBeenCalledTimes(2)
  })

  /** 验证取消删除确认时不发起删除请求。 */
  it('确认框点取消就什么都不做', async () => {
    const remove = vi.spyOn(hvac, 'deleteAcUnit').mockResolvedValue()
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="删除空调"]').trigger('click')
    await flushPromises()
    await clickInConfirm('取消')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证点击新建打开空白空调表单弹窗。 */
  it('点新建打开空表单', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    await clickByText(wrapper, '新建空调')
    expect(document.body.textContent).toContain('新建空调')
    expect(document.body.textContent).toContain('全场唯一的设备编号')
  })

  /** 验证点击编辑打开当前机组并回填序号。 */
  it('点编辑打开的是这一台，序号已经铺好', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="编辑空调"]').trigger('click')
    await flushPromises()
    const first = document.querySelector<HTMLInputElement>('.dt-input__el')
    expect(first?.value).toBe('AC-A-101')
  })

  /** 验证切换车间筛选时按车间标识重新加载台账。 */
  it('换车间筛选会带上 workshop_id 重新取数', async () => {
    const wrapper = await render(['ac:view'])
    await pickInSelect(wrapper, 0, '东车间')
    expect(hvac.listAcUnits).toHaveBeenLastCalledWith(
      expect.objectContaining({ workshop_id: 'w1' }),
    )
  })

  /** 验证选择车间后启用房间筛选并联合查询。 */
  it('选定车间后房间选择器才解禁，选了就一起带上', async () => {
    const wrapper = await render(['ac:view'])
    await pickInSelect(wrapper, 0, '东车间')
    await pickInSelect(wrapper, 1, '注塑房')
    expect(hvac.listAcUnits).toHaveBeenLastCalledWith(
      expect.objectContaining({ workshop_id: 'w1', room_id: 'r1' }),
    )
  })

  /** 验证已选房间时切换车间仅按新车间发起一次查询。 */
  it('⚠ 选着房间时换车间只重取一次，不先拿旧房间去筛新车间', async () => {
    vi.mocked(hvac.listWorkshops).mockResolvedValue({
      items: [workshop(), { ...workshop(), id: 'w2', name: '西车间' }],
      page: 1,
      size: 200,
      total: 2,
    })
    const wrapper = await render(['ac:view'])
    await pickInSelect(wrapper, 0, '东车间')
    await pickInSelect(wrapper, 1, '注塑房')
    vi.mocked(hvac.listRooms).mockResolvedValue({
      items: [],
      page: 1,
      size: 200,
      total: 0,
    })
    vi.mocked(hvac.listAcUnits).mockClear()
    await pickInSelect(wrapper, 0, '西车间')
    expect(hvac.listAcUnits).toHaveBeenCalledTimes(1)
    expect(hvac.listAcUnits).toHaveBeenLastCalledWith(
      expect.objectContaining({ workshop_id: 'w2', room_id: undefined }),
    )
  })

  /** 验证车间列表超出单次拉取上限时给出截断提示。 */
  it('车间超过一次取回的上限时说出来', async () => {
    vi.mocked(hvac.listWorkshops).mockResolvedValue({
      items: [workshop()],
      page: 1,
      size: 200,
      total: 201,
    })
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).toContain('列表仅显示前 200 个')
  })

  /** 验证搜索输入具备防抖并在停止输入后发起查询。 */
  it('搜索要等打字停下来才发请求', async () => {
    vi.useFakeTimers()
    try {
      signIn(['ac:view'])
      const wrapper = mount(UnitsPage)
      await flushPromises()
      const before = vi.mocked(hvac.listAcUnits).mock.calls.length

      await wrapper.find('input[type="search"]').setValue('AC')
      await flushPromises()
      expect(vi.mocked(hvac.listAcUnits).mock.calls.length).toBe(before)

      await vi.advanceTimersByTimeAsync(400)
      expect(hvac.listAcUnits).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: 'AC' }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证删除失败时向用户展示错误提示。 */
  it('删除被后端拒绝时把原因吐给用户', async () => {
    vi.spyOn(hvac, 'deleteAcUnit').mockRejectedValue(new Error('boom'))
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="删除空调"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')
    expect(document.body.textContent).toContain('请求失败')
  })

  /** 验证空台账状态提示前往空间配置创建前提资源。 */
  it('空态告诉人先去建车间与房间，而不是只说没有数据', async () => {
    vi.mocked(hvac.listAcUnits).mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).toContain('空间配置')
  })
})

/** 台账无数据与筛选为空两种空态测试。 */
describe('两种空态', () => {
  /** 验证台账无数据时展示暂无空调引导状态。 */
  it('台账真是空的时候，引导先去建车间与房间', async () => {
    vi.mocked(hvac.listAcUnits).mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    const wrapper = await render(['ac:view'])

    expect(wrapper.text()).toContain('暂无空调')
  })

  /** 验证筛选无结果时展示未匹配提示而不显示建车间引导。 */
  it('⚠ 筛出来是空的时候不许说「先去建车间」：车间早就建好了', async () => {
    vi.mocked(hvac.listAcUnits).mockResolvedValue({
      items: [],
      page: 1,
      size: 20,
      total: 0,
    })
    const wrapper = await render(['ac:view'])

    await pickInSelect(wrapper, 0, '东车间')
    await flushPromises()

    expect(wrapper.text()).toContain('没有匹配的空调')
    expect(wrapper.text()).not.toContain('再来这里逐台建档')
  })
})

/** 验证通过路由参数按机组标识直接打开数据与达标配置。 */
it('从开机事件页按机组 ID 打开数据与达标，不依赖台账当前页', async () => {
  mockConfigurationReads()
  routeQuery.configure = 'other-page-unit'
  const get = vi
    .spyOn(hvac, 'getAcUnit')
    .mockResolvedValue(acUnit({ id: 'other-page-unit', serial: 'K209' }))
  await render(['ac:view', 'ac:manage'])
  expect(get).toHaveBeenCalledWith('other-page-unit', expect.any(AbortSignal))
  expect(document.body.textContent).toContain('数据与达标 · K209')
})

/** 验证无车间时优先提供新建车间入口。 */
it('没有车间时先提供新建车间入口', async () => {
  vi.mocked(hvac.listWorkshops).mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  vi.mocked(hvac.listAcUnits).mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 20,
  })
  const wrapper = await render(['ac:view', 'ac:manage'])
  expect(wrapper.text()).toContain('新建车间')
  expect(wrapper.text()).not.toContain('新建空调')
})

/** 验证仅有车间而无房间时引导新建房间。 */
it('只有车间且无房间时直接引导建房间', async () => {
  vi.mocked(hvac.listWorkshops).mockResolvedValue({
    items: [{ ...workshop(), room_count: 0 }],
    total: 1,
    page: 1,
    size: 200,
  })
  const wrapper = await render(['ac:view', 'ac:manage'])
  expect(wrapper.text()).toContain('新建房间')
  expect(wrapper.text()).not.toContain('新建空调')
})
