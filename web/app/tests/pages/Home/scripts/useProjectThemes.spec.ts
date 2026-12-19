/**
 * @fileoverview 项目主题的取数与写回。
 * ⚠ 最要紧的一条是卸载之后不许再写状态。持有它的是 WorkbenchDialogs，**关掉设置
 * 弹窗并不会卸载它**——真正卸载的是切走整个工作台；那一刻在途的请求回来照样会写
 * items 与 busy，写进一棵已经没人看的树。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import type { ProjectThemePayload } from '@dt/contracts'

import * as themesApi from '@/api/projectThemes'
import { useProjectThemes } from '@/pages/Home/scripts/useProjectThemes'
import type { ProjectThemes } from '@/pages/Home/scripts/useProjectThemes'

const toastError = vi.fn()
const confirmAsk = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmAsk }),
    useToast: () => ({
      success: vi.fn(),
      error: toastError,
      info: vi.fn(),
      warning: vi.fn(),
    }),
  }
})

function theme(id: string): ProjectThemePayload {
  return { id, name: `主题 ${id}`, mode: 'dark', tokens: {} }
}

/** 把组合式函数挂进一个真组件里，才拿得到 `onUnmounted`。 */
function host(projectId: string | null = 'p-1') {
  let api: ProjectThemes | null = null
  const wrapper = mount(
    defineComponent({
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
  toastError.mockReset()
  confirmAsk.mockReset()
  confirmAsk.mockResolvedValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('取数', () => {
  it('按当前项目拉，拉到什么就是什么', async () => {
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([theme('t-1')])
    const { api } = host()
    await api.load()
    expect(themesApi.listProjectThemes).toHaveBeenCalledWith('p-1')
    expect(api.items.value).toHaveLength(1)
  })

  it('没选项目时一个请求都不发', async () => {
    const list = vi.spyOn(themesApi, 'listProjectThemes')
    const { api } = host(null)
    await api.load()
    expect(list).not.toHaveBeenCalled()
  })

  it('拉不到不算错，列表留空让设置弹窗其余两档照常能用', async () => {
    vi.spyOn(themesApi, 'listProjectThemes').mockRejectedValue(new Error('403'))
    const { api } = host()
    await api.load()
    expect(api.items.value).toEqual([])
    expect(toastError).not.toHaveBeenCalled()
  })
})

describe('写回', () => {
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
  })

  it('写失败报错，且不把列表清掉', async () => {
    vi.spyOn(themesApi, 'listProjectThemes').mockResolvedValue([theme('t-1')])
    const { api } = host()
    await api.load()

    vi.spyOn(themesApi, 'deleteProjectTheme').mockRejectedValue(
      new Error('没权限'),
    )
    await api.drop(theme('t-1'))

    expect(toastError).toHaveBeenCalled()
    expect(api.items.value).toHaveLength(1)
  })
})

describe('删除要先问', () => {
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

describe('写回结果回执', () => {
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

describe('卸载之后不再写状态', () => {
  it('在途那次回来时组件已经拆了，就不写了', async () => {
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
    // busy 也停在 true：`finally` 那一笔同样落在死实例上，哨兵要连它一起挡
    expect(api.busy.value).toBe(true)
  })
})

describe('切换项目隔离在途请求', () => {
  it('旧项目在途拉取晚到时不覆盖新项目列表，也不提前清空忙碌态', async () => {
    let settleFirst: (rows: ProjectThemePayload[]) => void = () => undefined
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

  it('旧项目写回重拉晚到时不污染新项目主题也不触发过期回调', async () => {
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
  })
})
