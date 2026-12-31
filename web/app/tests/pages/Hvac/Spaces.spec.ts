/**
 * @fileoverview 空间配置页的容器展示、改派、增删管理与权限门禁测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { AcUnit, Room, Workshop } from '@dt/contracts'

import { DtConfirmHost, DtToastHost, useConfirm, useToast } from '@dt/ui'

import * as hvac from '@/api/hvac'
import SpacesPage from '@/pages/Hvac/Spaces/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/hvac/spaces', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造车间测试数据。
 * @param id 车间标识
 * @param name 车间名称
 * @param rooms 车间下的房间数量
 */
function workshop(id: string, name: string, rooms: number): Workshop {
  return {
    id,
    name,
    room_count: rooms,
    ac_unit_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造房间测试数据。
 * @param id 房间标识
 * @param name 房间名称
 * @param workshopId 所属车间标识
 */
function room(id: string, name: string, workshopId = 'w1'): Room {
  return {
    id,
    name,
    workshop: { id: workshopId, name: '东车间' },
    ac_unit_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造空调机组测试数据。
 * @param id 机组标识
 * @param serial 机组序列号
 * @param roomId 所属房间标识
 */
function acUnit(id: string, serial: string, roomId: string): AcUnit {
  return {
    id,
    serial,
    name: `机 ${id}`,
    room: { id: roomId, name: '房' },
    workshop: { id: 'w1', name: '东车间' },
    created_at: STAMP,
    updated_at: STAMP,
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
  localStorage.clear()
  vi.spyOn(hvac, 'listWorkshops').mockResolvedValue({
    items: [workshop('w1', '东车间', 2), workshop('w2', '西车间', 0)],
    page: 1,
    size: 200,
    total: 2,
  })
  vi.spyOn(hvac, 'listRooms').mockImplementation((query = {}) =>
    Promise.resolve({
      items:
        query.workshop_id === 'w1'
          ? [room('r1', '注塑房'), room('r2', '装配房'), room('r3', '备件房')]
          : [],
      page: 1,
      size: 200,
      total: query.workshop_id === 'w1' ? 3 : 0,
    }),
  )
  vi.spyOn(hvac, 'listAcUnits').mockImplementation((query = {}) =>
    Promise.resolve({
      items:
        query.workshop_id === 'w1'
          ? [
              acUnit('a1', 'AC-1', 'r1'),
              acUnit('a2', 'AC-2', 'r1'),
              acUnit('a3', 'AC-3', 'r2'),
            ]
          : [],
      page: 1,
      size: 200,
      total: query.workshop_id === 'w1' ? 3 : 0,
    }),
  )
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/**
 * 以指定权限挂载空间配置页并等待异步加载完成。
 * @param codes 权限编码列表
 */
async function render(codes: string[]) {
  signIn(codes)
  const wrapper = mount(SpacesPage)
  await flushPromises()
  return wrapper
}

/**
 * 以指定权限挂载空间配置页及其全局反馈宿主。
 * @param codes 权限编码列表
 */
async function renderWithHosts(codes: string[]) {
  const wrapper = await render(codes)
  mount(DtConfirmHost)
  mount(DtToastHost)
  await flushPromises()
  return wrapper
}

/** 空间配置页交互与管理测试。 */
describe('空间配置页', () => {
  /** 验证车间与房间区域之间提供可聚焦的尺寸分隔线。 */
  it('车间和房间之间提供可聚焦的尺寸分隔线', async () => {
    const wrapper = await render(['ac:view'])
    const splitter = wrapper.get('[role="separator"]')
    expect(splitter.attributes('tabindex')).toBe('0')
    expect(splitter.attributes('aria-label')).toContain('车间列表')
    expect(wrapper.findAll('.room-group')).toHaveLength(3)
  })

  /** 验证每个房间包括空房间都渲染为独立容器。 */
  it('每个房间画成一个容器，空房间也照样画', async () => {
    const wrapper = await render(['ac:view'])
    const groups = wrapper.findAll('.room-group')
    expect(groups).toHaveLength(3)
    expect(wrapper.text()).toContain('注塑房')
    expect(wrapper.text()).toContain('装配房')
  })

  /** 验证同房间的空调机组归在同一容器内展示。 */
  it('同一个房间的空调框在同一个容器里', async () => {
    const wrapper = await render(['ac:view'])
    const groups = wrapper.findAll('.room-group')
    const first = groups[0]?.findAll('.ac-chip').map((chip) => chip.text())
    const second = groups[1]?.findAll('.ac-chip').map((chip) => chip.text())
    expect(first?.join(' ')).toContain('AC-1')
    expect(first?.join(' ')).toContain('AC-2')
    expect(second?.join(' ')).toContain('AC-3')
    expect(second?.join(' ')).not.toContain('AC-1')
  })

  /** 验证房间内空调达到两台及以上时展示热耦合提示。 */
  it('两台以上才提示热耦合——一台没有互相影响可言', async () => {
    const wrapper = await render(['ac:view'])
    const groups = wrapper.findAll('.room-group')
    expect(groups[0]?.text()).toContain('2 台')
    expect(groups[1]?.text()).toContain('1 台')
    expect(groups[0]?.find('[aria-label="热耦合"]').exists()).toBe(true)
    expect(groups[1]?.find('[aria-label="热耦合"]').exists()).toBe(false)
  })

  /** 验证车间栏展示的统计计数直接来自服务端返回值。 */
  it('车间栏的两个计数取自后端，不按已加载的数据现数', async () => {
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).toContain('2 房')
  })

  /** 验证只读权限下隐藏写操作入口并禁用机组选择。 */
  it('只读账号看不到任何写入口，空调也点不动', async () => {
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).not.toContain('新建房间')
    expect(wrapper.find('[aria-label^="删除房间"]').exists()).toBe(false)
    expect(wrapper.find('.ac-chip').attributes('disabled')).toBeDefined()
  })

  /** 验证选中空调后出现改派条并展示已选台数。 */
  it('选中几台就出现改派条并报出台数', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    expect(wrapper.find('.relocate-bar').exists()).toBe(false)

    const chips = wrapper.findAll('.ac-chip')
    await chips[0]?.trigger('click')
    await chips[1]?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.relocate-bar').text()).toContain('已选 2 台')
  })

  /** 验证未选择目标房间时禁用确认改派按钮。 */
  it('没选目标房间时改派按钮是禁用的', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.findAll('.ac-chip')[0]?.trigger('click')
    await flushPromises()
    const submit = wrapper
      .findAll('.relocate-bar button')
      .find((node) => node.text().includes('确认改派'))
    expect(submit?.attributes('disabled')).toBeDefined()
  })

  /** 验证再次点击已选中空调可取消选中。 */
  it('再点一次就取消选中', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    const chip = wrapper.findAll('.ac-chip')[0]
    await chip?.trigger('click')
    await flushPromises()
    expect(chip?.attributes('aria-pressed')).toBe('true')
    await chip?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.relocate-bar').exists()).toBe(false)
  })

  /** 验证选择目标房间后执行改派并清空当前选中。 */
  it('选好目标房间才能改派，改派后清空选择并重取', async () => {
    const relocate = vi.spyOn(hvac, 'relocateAcUnits').mockResolvedValue({
      moved_count: 1,
      room: { id: 'r2', name: '装配房' },
      workshop: { id: 'w1', name: '东车间' },
    })
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.findAll('.ac-chip')[0]?.trigger('click')
    await flushPromises()
    await pickRoom(wrapper, '装配房')
    await clickByText(wrapper, '确认改派')
    expect(relocate).toHaveBeenCalledWith(['a1'], 'r2')
    expect(wrapper.find('.relocate-bar').exists()).toBe(false)
  })

  /** 验证切换车间时清空已有空调选择。 */
  it('换车间会清掉已选——留着的话「已选 N 台」指的是别的车间', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.findAll('.ac-chip')[0]?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.relocate-bar').exists()).toBe(true)

    await wrapper.findAll('.workshop-rail__pick')[1]?.trigger('click')
    await flushPromises()
    expect(wrapper.find('.relocate-bar').exists()).toBe(false)
  })

  /** 验证删除非空房间时提示其中包含的空调数量。 */
  it('删有空调的房间会先说清它会被后端拒绝', async () => {
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label^="删除房间"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('2 台空调')
  })

  /** 验证删除非空车间时提示其下的房间数量。 */
  it('删有房间的车间同样先说清', async () => {
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="删除 东车间"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('2 个房间')
  })

  /** 验证新建车间提交后刷新车间及房间列表。 */
  it('新建车间填完名字就落库，并把两栏都重取', async () => {
    const create = vi
      .spyOn(hvac, 'createWorkshop')
      .mockResolvedValue(workshop('w3', '北车间', 0))
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="新建车间"]').trigger('click')
    await flushPromises()
    await typeName('北车间')
    await clickInBody('保存')
    expect(create).toHaveBeenCalledWith('北车间')
    expect(hvac.listWorkshops).toHaveBeenCalledTimes(2)
  })

  /** 验证新建房间携带当前选中的车间标识提交。 */
  it('新建房间带着当前车间提交', async () => {
    const create = vi
      .spyOn(hvac, 'createRoom')
      .mockResolvedValue(room('r3', '打包房'))
    const wrapper = await render(['ac:view', 'ac:manage'])
    await clickInWrapper(wrapper, '新建房间')
    await typeName('打包房')
    await clickInBody('保存')
    expect(create).toHaveBeenCalledWith({
      workshop_id: 'w1',
      name: '打包房',
    })
  })

  /** 验证重命名房间弹窗回填当前名称并提交更新。 */
  it('重命名房间打开即带出现名', async () => {
    const update = vi
      .spyOn(hvac, 'updateRoom')
      .mockResolvedValue(room('r1', '注塑一房'))
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label^="重命名房间"]').trigger('click')
    await flushPromises()
    expect(nameInput()?.value).toBe('注塑房')
    await typeName('注塑一房')
    await clickInBody('保存')
    expect(update).toHaveBeenCalledWith('r1', { name: '注塑一房' })
  })

  /** 验证确认后删除空房间并刷新相关列表。 */
  it('确认后才真的删房间，删完两栏一起重取', async () => {
    const remove = vi.spyOn(hvac, 'deleteRoom').mockResolvedValue()
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.findAll('[aria-label^="删除房间"]')[2]?.trigger('click')
    await flushPromises()
    await clickInBody('删除')
    expect(remove).toHaveBeenCalledWith('r3')
    expect(hvac.listWorkshops).toHaveBeenCalledTimes(2)
  })

  /** 验证确认后删除空车间并展示不可恢复提示。 */
  it('确认后才真的删车间', async () => {
    const remove = vi.spyOn(hvac, 'deleteWorkshop').mockResolvedValue()
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="删除 西车间"]').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('不可恢复')
    await clickInBody('删除')
    expect(remove).toHaveBeenCalledWith('w2')
  })

  /** 验证删除房间失败时向用户展示失败提示。 */
  it('删除被后端拒绝时把原因吐给用户', async () => {
    vi.spyOn(hvac, 'deleteRoom').mockRejectedValue(new Error('boom'))
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.findAll('[aria-label^="删除房间"]')[2]?.trigger('click')
    await flushPromises()
    await clickInBody('删除')
    expect(document.body.textContent).toContain('请求失败')
  })

  /** 验证改派失败时提示错误并保留当前选中状态。 */
  it('改派失败时把原因吐给用户，选择不清空', async () => {
    vi.spyOn(hvac, 'relocateAcUnits').mockRejectedValue(new Error('boom'))
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])
    await wrapper.findAll('.ac-chip')[0]?.trigger('click')
    await flushPromises()
    await pickRoom(wrapper, '装配房')
    await clickInWrapper(wrapper, '确认改派')
    expect(document.body.textContent).toContain('请求失败')
    expect(wrapper.find('.relocate-bar').exists()).toBe(true)
  })

  /** 验证车间列表加载失败时提示错误且不再请求房间列表。 */
  it('车间列表取回失败时说出来，且不去取房间', async () => {
    vi.mocked(hvac.listWorkshops).mockRejectedValue(new Error('boom'))
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).toContain('车间列表加载失败')
    expect(wrapper.text()).not.toContain('先选一个车间')
    expect(hvac.listRooms).not.toHaveBeenCalled()
  })

  /** 验证重命名车间弹窗回填当前名称并提交更新。 */
  it('重命名车间打开即带出现名并走 updateWorkshop', async () => {
    const update = vi
      .spyOn(hvac, 'updateWorkshop')
      .mockResolvedValue(workshop('w1', '东一车间', 2))
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="重命名 东车间"]').trigger('click')
    await flushPromises()
    expect(nameInput()?.value).toBe('东车间')
    await typeName('东一车间')
    await clickInBody('保存')
    expect(update).toHaveBeenCalledWith('w1', '东一车间')
  })

  /** 验证弹窗点击取消后不发起创建请求并关闭弹窗。 */
  it('弹窗点取消不发请求', async () => {
    const create = vi.spyOn(hvac, 'createWorkshop')
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="新建车间"]').trigger('click')
    await flushPromises()
    await clickInBody('取消')
    expect(create).not.toHaveBeenCalled()
    expect(nameInput()).toBeNull()
  })

  /** 验证房间数据加载失败时提供重试入口并可恢复。 */
  it('取数失败时给的是重试，不是一个空白面板', async () => {
    vi.mocked(hvac.listRooms).mockRejectedValue(new Error('boom'))
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).toContain('重试')
    vi.mocked(hvac.listRooms).mockResolvedValue({
      items: [room('r1', '注塑房')],
      page: 1,
      size: 200,
      total: 1,
    })
    await clickInWrapper(wrapper, '重试')
    expect(wrapper.findAll('.room-group')).toHaveLength(1)
  })

  /** 验证空调列表未完整拉取时明确提示当前数量与总数。 */
  it('房间或空调没取全时明说，不静默少画', async () => {
    vi.mocked(hvac.listAcUnits).mockResolvedValue({
      items: [acUnit('a1', 'AC-1', 'r1')],
      page: 1,
      size: 200,
      total: 260,
    })
    const wrapper = await render(['ac:view'])
    expect(wrapper.text()).toContain('空调 1/260')
  })

  /** 验证创建车间失败时保留弹窗以便用户修改后重试。 */
  it('重名被拒时弹窗留在原地并说明原因', async () => {
    vi.spyOn(hvac, 'createWorkshop').mockRejectedValue(new Error('boom'))
    const wrapper = await render(['ac:view', 'ac:manage'])
    await wrapper.find('[aria-label="新建车间"]').trigger('click')
    await flushPromises()
    await typeName('东车间')
    await clickInBody('保存')
    expect(nameInput()).not.toBeNull()
  })
})

/** 获取当前打开弹窗中的名称输入框元素。 */
function nameInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('.dt-input__el')
}

/**
 * 在名称输入框中填入文本并等待界面更新。
 * @param value 待输入的名称文本
 */
async function typeName(value: string): Promise<void> {
  const field = nameInput()
  if (field === null) throw new Error('名称输入框不存在')
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/**
 * 点击页面中文本匹配的按钮并等待界面更新。
 * @param text 按钮文本关键字
 */
async function clickInBody(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((node) =>
    node.textContent?.trim().includes(text),
  )
  button?.click()
  await flushPromises()
}

/**
 * 点击组件包装器内文本匹配的按钮并等待界面更新。
 * @param wrapper 组件测试包装器
 * @param text 按钮文本关键字
 */
async function clickInWrapper(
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
 * 在改派条的房间选择器中选择目标房间。
 * @param wrapper 组件测试包装器
 * @param label 目标房间名称
 */
async function pickRoom(
  wrapper: ReturnType<typeof mount>,
  label: string,
): Promise<void> {
  await wrapper.find('.relocate-bar .dt-select__trigger').trigger('click')
  await flushPromises()
  const option = [...document.querySelectorAll('.dt-select-menu__item')].find(
    (node) => node.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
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

/** 不可删除场景的引导提示测试。 */
describe('删不成的时候不问，直接说清下一步', () => {
  /** 验证房间内仍有空调时不弹删除确认也不发起删除请求。 */
  it('房间里还有空调时不弹确认，也不发请求', async () => {
    const remove = vi.spyOn(hvac, 'deleteRoom').mockResolvedValue()
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])

    await wrapper.findAll('[aria-label^="删除房间"]')[0]?.trigger('click')
    await flushPromises()

    expect(remove).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('先将空调改派至其他房间')
    expect(document.body.textContent).not.toContain('不可恢复')
  })

  /** 验证车间下仍有房间时不弹删除确认也不发起删除请求。 */
  it('车间下还有房间时不弹确认，也不发请求', async () => {
    const remove = vi.spyOn(hvac, 'deleteWorkshop').mockResolvedValue()
    const wrapper = await renderWithHosts(['ac:view', 'ac:manage'])

    await wrapper.find('[aria-label="删除 东车间"]').trigger('click')
    await flushPromises()

    expect(remove).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('先移出或删除所有房间')
  })
})

/** 房间操作按钮无障碍名称测试。 */
describe('房间按钮的读屏名', () => {
  /** 验证房间操作按钮的可访问名称包含对应房间名。 */
  it('带上房间名，几个房间的按钮读出来不再一模一样', async () => {
    const wrapper = await render(['ac:view', 'ac:manage'])
    expect(wrapper.find('[aria-label="删除房间 注塑房"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="重命名房间 装配房"]').exists()).toBe(true)
  })
})

/** 车间列表加载失败状态测试。 */
describe('车间列表加载失败', () => {
  /** 验证车间列表加载失败时显示错误提示及重试入口。 */
  it('⚠ 照实报错并给重试，不冒充「还没有车间」', async () => {
    vi.mocked(hvac.listWorkshops).mockRejectedValueOnce(new Error('boom'))
    const wrapper = await render(['ac:view', 'ac:manage'])
    expect(wrapper.text()).toContain('请求失败')
    expect(wrapper.text()).not.toContain('暂无车间')
    expect(wrapper.text()).not.toContain('左侧还没有车间时')
    const retry = wrapper
      .findAll('button')
      .find((node) => node.text() === '重试')
    await retry?.trigger('click')
    await flushPromises()
    expect(hvac.listWorkshops).toHaveBeenCalledTimes(2)
  })
})
