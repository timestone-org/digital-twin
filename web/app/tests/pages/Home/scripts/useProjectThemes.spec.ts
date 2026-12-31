/**
 * @fileoverview 验证项目主题的加载、新增、删除确认、卸载保护及切换项目时的在途请求隔离。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import type { ProjectThemePayload } from '@dt/contracts'

import * as themesApi from '@/api/projectThemes'
import { useProjectThemes } from '@/pages/Home/scripts/useProjectThemes'
import type { ProjectThemes } from '@/pages/Home/scripts/useProjectThemes'

const toastSuccess = vi.fn()
const toastError = vi.fn()
const confirmAsk = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmAsk }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
      warning: vi.fn(),
    }),
  }
})

/**
 * 构造项目主题摘要数据。
 * @param id 主题标识
 */
function theme(id: string): ProjectThemePayload {
  return { id, name: `主题 ${id}`, mode: 'dark', tokens: {} }
}

/**
 * 在宿主组件中挂载项目主题组合式函数。
 * @param projectId 目标项目标识
 */
function host(projectId: string | null = 'p-1') {
  let api: ProjectThemes | null = null
  const wrapper = mount(
    defineComponent({
      /** 初始化项目主题组合式函数并返回空渲染节点。 */
      setup() {
        api = useProjectThemes(() => projectId)
        return () => h('div')
      },
    }),
  )
  if (api === null) throw new Error('组合式函数没挂上')
  return { wrapper, api: api as ProjectThemes }
}

beforeEach(() => {
  toastSuccess.mockReset()
  toastError.mockReset()
  confirmAsk.mockReset()
  confirmAsk.mockResolvedValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 项目主题列表加载契约。 */
describe('取数', () => {
  /** 验证按当前项目标识加载主题列表。 */
  it('按当前项目拉，拉到什么就是什么', async () => {
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([theme('t-1')])
    const { api } = host()
    await api.load()
    expect(themesApi.listProjectThemes).toHaveBeenCalledWith('p-1')
    expect(api.items.value).toHaveLength(1)
  })

  /** 验证未选中项目时不发起主题查询。 */
  it('没选项目时一个请求都不发', async () => {
    const list = vi.spyOn(themesApi, 'listProjectThemes')
    const { api } = host(null)
    await api.load()
    expect(list).not.toHaveBeenCalled()
  })

  /** 验证查询失败时保持列表为空且不弹出错误提示。 */
  it('拉不到不算错，列表留空让设置弹窗其余两档照常能用', async () => {
    vi.spyOn(themesApi, 'listProjectThemes').mockRejectedValue(new Error('403'))
    const { api } = host()
    await api.load()
    expect(api.items.value).toEqual([])
    expect(toastError).not.toHaveBeenCalled()
  })
})

/** 项目主题创建与删除写回契约。 */
describe('写回', () => {
  /** 验证新增主题后重新加载当前项目的完整主题列表。 */
  it('加一套主题之后整组重拉，而不是就地往本地数组里塞', async () => {
    const create = vi
      .spyOn(themesApi, 'createProjectTheme')
      .mockResolvedValue(theme('t-9'))
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([theme('t-9')])
    const { api } = host()

    await api.add({ name: '新主题', mode: 'dark', tokens: {} })

    expect(create).toHaveBeenCalledWith('p-1', {
      name: '新主题',
      mode: 'dark',
      tokens: {},
    })
    expect(themesApi.listProjectThemes).toHaveBeenCalledWith('p-1')
    expect(api.items.value.map((item) => item.id)).toEqual(['t-9'])
    expect(toastSuccess).toHaveBeenCalledWith('主题已创建')
  })

  /** 验证更新主题后重新加载列表并提示更新成功。 */
  it('更新主题后重拉列表并提示成功', async () => {
    const update = vi
      .spyOn(themesApi, 'updateProjectTheme')
      .mockResolvedValue({ ...theme('t-1'), name: '新名字' })
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([
      { ...theme('t-1'), name: '新名字' },
    ])
    const { api } = host()

    await api.edit('t-1', { name: '新名字' })

    expect(update).toHaveBeenCalledWith('p-1', 't-1', { name: '新名字' })
    expect(api.items.value[0]?.name).toBe('新名字')
    expect(toastSuccess).toHaveBeenCalledWith('主题已更新')
  })

  /** 验证确认删除主题后重新加载列表并提示删除成功。 */
  it('确认删除主题后重拉列表并提示成功', async () => {
    const remove = vi
      .spyOn(themesApi, 'deleteProjectTheme')
      .mockResolvedValue(undefined)
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([])
    const { api } = host()

    await api.drop(theme('t-1'))

    expect(remove).toHaveBeenCalledWith('p-1', 't-1')
    expect(api.items.value).toEqual([])
    expect(toastSuccess).toHaveBeenCalledWith('主题已删除')
  })

  /** 验证删除失败时提示错误且保留现有主题列表。 */
  it('写失败报错，且不把列表清掉', async () => {
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([theme('t-1')])
    const { api } = host()
    await api.load()

    vi.spyOn(themesApi, 'deleteProjectTheme').mockRejectedValue(
      new Error('没权限'),
    )
    await api.drop(theme('t-1'))

    expect(toastError).toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(api.items.value).toHaveLength(1)
  })
})

/** 删除主题确认流程契约。 */
describe('删除要先问', () => {
  /** 验证确认提示说明回退影响且取消时不发起删除请求。 */
  it('说清引用它的大屏会回退配色；不同意就不删', async () => {
    confirmAsk.mockResolvedValue(false)
    const remove = vi.spyOn(themesApi, 'deleteProjectTheme')
    const { api } = host()
    await api.drop(theme('t-1'))
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({ danger: true }),
    )
    expect(confirmAsk).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('改用项目默认配色或内置配色'),
      }),
    )
    expect(remove).not.toHaveBeenCalled()
  })
})

/** 写操作完成回调契约。 */
describe('写回结果回执', () => {
  /** 验证新增成功与失败时向回调传入对应的布尔结果。 */
  it('成功回 true，失败回 false 供表单决定是否收起', async () => {
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([])
    vi.spyOn(themesApi, 'createProjectTheme')
      .mockResolvedValueOnce(theme('t-1'))
      .mockRejectedValueOnce(new Error('422'))
    const { api } = host()
    const done = vi.fn()
    await api.add({ name: 'a', mode: 'dark', tokens: {} }, done)
    await api.add({ name: 'b', mode: 'dark', tokens: {} }, done)
    expect(done.mock.calls).toEqual([[true], [false]])
  })
})

/** 宿主组件卸载后的状态保护契约。 */
describe('卸载之后不再写状态', () => {
  /** 验证卸载后完成的在途请求不再更新列表与忙碌状态。 */
  it('在途那次回来时组件已经拆了，就不写了', async () => {
    /**
     * 结束挂起的主题列表请求。
     * @param rows 返回的主题列表
     */
    let settle: (rows: ProjectThemePayload[]) => void = () => undefined
    vi.spyOn(themesApi, 'listProjectThemes').mockReturnValue(
      new Promise<ProjectThemePayload[]>((resolve) => {
        settle = resolve
      }),
    )
    const { wrapper, api } = host()
    const pending = api.load()

    wrapper.unmount()
    settle([theme('t-late')])
    await pending
    await flushPromises()

    expect(api.items.value).toEqual([])
    expect(api.busy.value).toBe(true)
  })
})

/** 切换项目时的在途请求隔离契约。 */
describe('切换项目隔离在途请求', () => {
  /** 验证旧项目晚到的查询结果不覆盖新项目列表且不提前结束忙碌状态。 */
  it('旧项目在途拉取晚到时不覆盖新项目列表，也不提前清空忙碌态', async () => {
    /**
     * 结束首个挂起的主题列表请求。
     * @param rows 返回的主题列表
     */
    let settleFirst: (rows: ProjectThemePayload[]) => void = () => undefined
    /**
     * 结束第二个挂起的主题列表请求。
     * @param rows 返回的主题列表
     */
    let settleSecond: (rows: ProjectThemePayload[]) => void = () => undefined
    vi.spyOn(themesApi, 'listProjectThemes')
      .mockImplementationOnce(
        () =>
          new Promise<ProjectThemePayload[]>((resolve) => {
            settleFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<ProjectThemePayload[]>((resolve) => {
            settleSecond = resolve
          }),
      )

    const projectId = ref<string | null>('p-1')
    let api: ProjectThemes | null = null
    mount(
      defineComponent({
        /** 初始化项目主题组合式函数并返回空渲染节点。 */
        setup() {
          api = useProjectThemes(() => projectId.value)
          return () => h('div')
        },
      }),
    )
    if (api === null) throw new Error('组合式函数没挂上')
    const themes: ProjectThemes = api

    const firstLoad = themes.load()
    projectId.value = 'p-2'
    await flushPromises()
    const secondLoad = themes.load()

    settleFirst([theme('t-from-p1')])
    await firstLoad
    await flushPromises()

    expect(themes.items.value).toEqual([])
    expect(themes.busy.value).toBe(true)

    settleSecond([theme('t-from-p2')])
    await secondLoad
    await flushPromises()

    expect(themes.items.value.map((item) => item.id)).toEqual(['t-from-p2'])
    expect(themes.busy.value).toBe(false)
  })

  /** 验证旧项目晚到的写操作结果不污染新项目列表且不触发过期回调。 */
  it('旧项目写回重拉晚到时不污染新项目主题也不触发过期回调', async () => {
    /**
     * 结束挂起的主题创建请求。
     * @param row 创建后的主题记录
     */
    let settleCreate: (row: ProjectThemePayload) => void = () => undefined
    vi.spyOn(themesApi, 'createProjectTheme').mockImplementationOnce(
      () =>
        new Promise<ProjectThemePayload>((resolve) => {
          settleCreate = resolve
        }),
    )
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([
      theme('t-from-p1'),
    ])

    const projectId = ref<string | null>('p-1')
    let api: ProjectThemes | null = null
    mount(
      defineComponent({
        /** 初始化项目主题组合式函数并返回空渲染节点。 */
        setup() {
          api = useProjectThemes(() => projectId.value)
          return () => h('div')
        },
      }),
    )
    if (api === null) throw new Error('组合式函数没挂上')
    const themes: ProjectThemes = api
    const done = vi.fn()

    const pendingWrite = themes.add(
      { name: '蓝', mode: 'dark', tokens: {} },
      done,
    )
    projectId.value = 'p-2'
    await flushPromises()

    settleCreate(theme('t-from-p1'))
    await pendingWrite
    await flushPromises()

    expect(themes.items.value).toEqual([])
    expect(done).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})
