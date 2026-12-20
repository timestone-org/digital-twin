/**
 * @fileoverview 大屏编辑器页面的加载、权限入口、主题、保存冲突、图层控制、属性编辑与右键菜单测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { PERMISSION_CODES, type DashboardPayload } from '@dt/contracts'
import { applyTheme } from '@dt/tokens'

import * as dashboardApi from '@/api/dashboard'
import { BizError } from '@/api/client'
import { VERSION_CONFLICT_MESSAGE } from '@/composables/useDashboardDoc'
import DashboardEditor from '@/pages/DashboardEditor/index.vue'
import { useAuthStore } from '@/stores/auth'
import type * as RealtimeChannel from '@/composables/useRealtimeChannel'

vi.mock('@/composables/useRealtimeChannel', async () => {
  const actual = await vi.importActual<typeof RealtimeChannel>(
    '@/composables/useRealtimeChannel',
  )
  const { fakeRealtimeChannel } = await import('@/testing/realtimeChannel')
  const channel = fakeRealtimeChannel()
  return { ...actual, useRealtimeChannel: () => channel }
})

const route = {
  path: '/dashboards/db1/edit',
  params: { dashboardId: 'db1' },
  query: {},
}

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => route,
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

/** 确认对话框请求参数。 */
interface ConfirmAsk {
  title: string
  message: string
  confirmText?: string
  danger?: boolean
}
const confirmSpy = vi.fn<(request: ConfirmAsk) => Promise<boolean>>()
const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: confirmSpy }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
    }),
  }
})

/**
 * 构造测试用大屏载荷。
 *
 * @param over 需要覆盖的大屏字段。
 */
function payload(over: Partial<DashboardPayload> = {}): DashboardPayload {
  return {
    id: 'db1',
    projectId: 'p1',
    name: '一号大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {},
    rowVersion: 7,
    schemaVersion: 1,
    isPublic: false,
    createdAt: '',
    updatedAt: '',
    nodes: [],
    ...over,
  }
}

/**
 * 构造测试用节点载荷。
 *
 * @param id 节点标识。
 */
function node(id: string) {
  return {
    id,
    dashboardId: 'db1',
    parentId: null,
    clientKey: null,
    moduleType: 'header',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/** 挂载大屏编辑器页面并等待异步初始化完成。 */
async function mountEditor() {
  const wrapper = mount(DashboardEditor, {
    global: { stubs: { Teleport: true } },
  })
  await flushPromises()
  return wrapper
}

/**
 * 按文本或无障碍名称查找按钮元素。
 *
 * @param wrapper 组件挂载包装器。
 * @param text 按钮文本或 aria-label。
 */
function buttonWith(
  wrapper: Awaited<ReturnType<typeof mountEditor>>,
  text: string,
) {
  return wrapper
    .findAll('button')
    .find(
      (item) =>
        item.text().includes(text) || item.attributes('aria-label') === text,
    )
}

beforeEach(() => {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.accessToken = null
  confirmSpy.mockReset()
  confirmSpy.mockResolvedValue(false)
  toastError.mockReset()
  toastSuccess.mockReset()
  vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload())
})

afterEach(() => {
  vi.restoreAllMocks()
  document.documentElement.removeAttribute('style')
})

/** 验证离线点位绑定入口按权限组合控制可见性。 */
describe('离线绑定权限', () => {
  /** 验证不同查看权限组合下离线绑定入口的显隐。 */
  it.each([
    ['仅采集', [PERMISSION_CODES.collectView], true],
    ['仅台账', [PERMISSION_CODES.datasetView], true],
    [
      '同时查看',
      [PERMISSION_CODES.collectView, PERMISSION_CODES.datasetView],
      true,
    ],
    ['均无查看权限', [], false],
  ] as const)(
    '%s时显示相应的入口',
    async (_label, catalogPermissions, shown) => {
      const permissions = [
        PERMISSION_CODES.dashboardEdit,
        ...catalogPermissions,
      ]
      useAuthStore().user = {
        id: 'editor',
        username: 'editor',
        email: 'editor@example.com',
        full_name: null,
        avatar_url: null,
        phone: null,
        is_active: true,
        last_login_at: null,
        created_at: '',
        updated_at: '',
        role: {
          id: 'role1',
          name: '编辑',
          description: null,
          is_builtin: false,
        },
        role_permissions: permissions,
        direct_permissions: [],
        permissions,
      }
      const wrapper = await mountEditor()
      expect(wrapper.find('button[aria-label="离线点位绑定"]').exists()).toBe(
        shown,
      )
      wrapper.unmount()
    },
  )
})

/** 验证单屏主题切换、预览继承、持久化与恢复跟随系统行为。 */
describe('单屏主题设置', () => {
  /** 验证主题选择后立即生效并在保存重开后保持且可恢复默认。 */
  it('选择后画布和预览立即生效，保存重开仍保留，且可以恢复跟随系统', async () => {
    applyTheme(document.documentElement, 'light')
    const globalStyle = document.documentElement.getAttribute('style')
    const saved = payload({ themeJson: { __base: 'emerald' }, rowVersion: 8 })
    const patch = vi
      .spyOn(dashboardApi, 'updateDashboard')
      .mockResolvedValue(saved)
    const wrapper = await mountEditor()
    expect(wrapper.get('[data-test="chrome-theme"]').text()).toContain(
      '跟随系统',
    )

    await wrapper
      .get('[data-test="chrome-theme"] [role="combobox"]')
      .trigger('click')
    const option = wrapper
      .findAll('[role="option"]')
      .find((item) => item.text().includes('翡翠'))
    expect(option).toBeDefined()
    await option?.trigger('click')
    expect(
      wrapper
        .get<HTMLElement>('.dt-canvas__stage')
        .element.style.getPropertyValue('--accent-primary'),
    ).toBe('#2ee6a6')
    expect(wrapper.get('.dt-canvas__stage').classes()).toContain(
      'text-text-primary',
    )
    expect(wrapper.text()).toContain('未保存')

    await buttonWith(wrapper, '预览')?.trigger('click')
    expect(
      wrapper
        .get<HTMLElement>('[role="dialog"][aria-label="预览"]')
        .element.style.getPropertyValue('--accent-primary'),
    ).toBe('#2ee6a6')
    expect(
      wrapper.get('[role="dialog"][aria-label="预览"]').classes(),
    ).toContain('text-text-primary')
    await wrapper.get('[data-test="close-preview"]').trigger('click')
    await buttonWith(wrapper, '保存')?.trigger('click')
    await flushPromises()
    expect(patch).toHaveBeenCalledWith(
      'db1',
      expect.objectContaining({ themeJson: { __base: 'emerald' } }),
    )
    expect(buttonWith(wrapper, '保存')?.attributes('disabled')).toBeDefined()
    wrapper.unmount()

    vi.mocked(dashboardApi.getDashboard).mockResolvedValue(saved)
    const reopened = await mountEditor()
    expect(
      reopened
        .get<HTMLElement>('.dt-canvas__stage')
        .element.style.getPropertyValue('--accent-primary'),
    ).toBe('#2ee6a6')
    await reopened
      .get('[data-test="chrome-theme"] [role="combobox"]')
      .trigger('click')
    const follow = reopened
      .findAll('[role="option"]')
      .find((item) => item.text() === '跟随系统')
    expect(follow).toBeDefined()
    await follow?.trigger('click')
    expect(
      reopened
        .get<HTMLElement>('.dt-canvas__stage')
        .element.style.getPropertyValue('--accent-primary'),
    ).toBe('')
    expect(document.documentElement.getAttribute('style')).toBe(globalStyle)
    reopened.unmount()
  })
})

/** 验证编辑器加载态、成功渲染、错误处理与孤儿节点提示。 */
describe('加载', () => {
  /** 验证首次请求结束后才展示空画布搭建提示。 */
  it('首次取数结束后才显示空画布的搭建提示', async () => {
    /**
     * 释放挂起的加载请求。
     *
     * @param data 要返回的大屏载荷。
     */
    let release = (data: DashboardPayload) => {
      void data
    }
    vi.mocked(dashboardApi.getDashboard).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve
      }),
    )
    const wrapper = await mountEditor()
    try {
      expect(wrapper.text()).toContain('加载中')
      expect(wrapper.text()).not.toContain('从左侧模块库拖入模块开始搭建')

      release(payload())
      await flushPromises()

      expect(wrapper.text()).toContain('从左侧模块库拖入模块开始搭建')
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证大屏标题与已注册模块列表正确渲染。 */
  it('把大屏名放进标题，模块库列出已注册的模块', async () => {
    const wrapper = await mountEditor()

    expect(wrapper.text()).toContain('一号大屏')
    expect(wrapper.findAll('.dt-lib__item').length).toBeGreaterThan(0)
  })

  /** 验证加载失败时展示错误原因。 */
  it('加载失败时把原因显示出来', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockRejectedValue(
      new BizError(40400, '大屏不存在', 404, 't'),
    )
    const wrapper = await mountEditor()

    expect(wrapper.text()).toContain('大屏不存在')
  })

  /** 验证父节点缺失的孤儿节点被过滤并给出提示。 */
  it('父节点不存在的节点不画出来，但要提示有几个', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [{ ...node('orphan'), parentId: 'gone' }] }),
    )
    const wrapper = await mountEditor()

    expect(wrapper.text()).toContain('父节点不存在')
  })
})

/** 验证添加模块置脏与保存提交状态切换。 */
describe('加模块与保存', () => {
  /** 验证初始加载完成后状态干净且保存按钮禁用。 */
  it('刚加载完不脏，保存键是禁用的', async () => {
    const wrapper = await mountEditor()

    expect(buttonWith(wrapper, '保存')?.attributes('disabled')).toBeDefined()
  })

  /** 验证添加模块后标记未保存并在保存请求中携带行版本。 */
  it('从模块库加一个模块之后置脏，保存带上当前行版本', async () => {
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockResolvedValue(payload({ rowVersion: 8 }))
    const wrapper = await mountEditor()

    await wrapper.findAll('.dt-lib__item')[0]?.trigger('click')
    expect(wrapper.text()).toContain('未保存')

    await buttonWith(wrapper, '保存')?.trigger('click')
    await flushPromises()

    expect(replace.mock.calls[0]?.[1]).toMatchObject({ expectedVersion: 7 })
    expect(replace.mock.calls[0]?.[1].nodes).toHaveLength(1)
    expect(toastSuccess).toHaveBeenCalledWith('大屏已保存')
  })

  /** 验证保存成功后恢复未修改状态并禁用保存按钮。 */
  it('保存成功之后回到不脏，保存键重新禁用', async () => {
    vi.spyOn(dashboardApi, 'replaceLayout').mockResolvedValue(
      payload({ rowVersion: 8, nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()
    await wrapper.findAll('.dt-lib__item')[0]?.trigger('click')
    await buttonWith(wrapper, '保存')?.trigger('click')
    await flushPromises()

    expect(buttonWith(wrapper, '保存')?.attributes('disabled')).toBeDefined()
  })
})

/** 验证图层编辑态显隐与持久化可见性互不影响。 */
describe('图层编辑态显隐', () => {
  /** 验证编辑画布隐藏节点不置脏且不改动初始可见属性。 */
  it('图层眼睛只隐藏设计画布，不置脏也不改初始可见', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [{ ...node('n1'), isVisible: false }] }),
    )
    const wrapper = await mountEditor()
    expect(wrapper.find('.dt-node').exists()).toBe(true)
    await buttonWith(wrapper, '图层')?.trigger('click')

    await buttonWith(wrapper, '在编辑画布隐藏节点')?.trigger('click')

    expect(wrapper.find('.dt-node').exists()).toBe(false)
    expect(buttonWith(wrapper, '保存')?.attributes('disabled')).toBeDefined()

    await wrapper.get('[data-test="layer-row"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.find('button[role="switch"]').attributes('aria-checked'),
    ).toBe('false')
  })
})

/** 验证版本冲突拦截、重新加载恢复与未保存变更确认。 */
describe('版本冲突', () => {
  /** 验证保存返回版本冲突时提示重新加载并禁用保存按钮。 */
  it('409 时提示「重新加载」并把保存挡住，绝不静默覆盖', async () => {
    vi.spyOn(dashboardApi, 'replaceLayout').mockRejectedValue(
      new BizError(41007, '版本冲突', 409, 't'),
    )
    const wrapper = await mountEditor()
    await wrapper.findAll('.dt-lib__item')[0]?.trigger('click')

    await buttonWith(wrapper, '保存')?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain(VERSION_CONFLICT_MESSAGE)
    expect(wrapper.text()).toContain('版本已过期')
    expect(buttonWith(wrapper, '保存')?.attributes('disabled')).toBeDefined()
    expect(toastError).toHaveBeenCalledWith(VERSION_CONFLICT_MESSAGE)
  })

  /** 验证确认重新加载后清除冲突提示并同步服务端数据。 */
  it('重新加载之后冲突提示消失，草稿换成库里的那份', async () => {
    vi.spyOn(dashboardApi, 'replaceLayout').mockRejectedValue(
      new BizError(41007, '版本冲突', 409, 't'),
    )
    const load = vi
      .spyOn(dashboardApi, 'getDashboard')
      .mockResolvedValue(payload({ rowVersion: 9, nodes: [node('fresh')] }))
    const wrapper = await mountEditor()
    await wrapper.findAll('.dt-lib__item')[0]?.trigger('click')
    await buttonWith(wrapper, '保存')?.trigger('click')
    await flushPromises()

    confirmSpy.mockResolvedValue(true)
    await buttonWith(wrapper, '重新加载')?.trigger('click')
    await flushPromises()

    expect(confirmSpy.mock.calls.at(-1)?.[0].title).toBe('重新加载')
    expect(wrapper.text()).not.toContain(VERSION_CONFLICT_MESSAGE)
    expect(load).toHaveBeenCalledTimes(2)
  })

  /** 验证存在未保存改动时取消重新加载不会覆盖当前画布。 */
  it('有未保存改动时点重新加载先确认，取消就不重新拉取', async () => {
    const load = vi
      .spyOn(dashboardApi, 'getDashboard')
      .mockResolvedValue(payload({ nodes: [] }))
    const wrapper = await mountEditor()
    await wrapper.findAll('.dt-lib__item')[0]?.trigger('click')

    await buttonWith(wrapper, '重新加载')?.trigger('click')
    await flushPromises()

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('.dt-node')).toHaveLength(1)
  })
})

/** 验证工具条吸附开关与草稿脏状态同步。 */
describe('工具条吸附', () => {
  /** 验证在工具条切换参考线设置会标记为未保存状态。 */
  it('工具条上切参考线与页面设置一样落进草稿，标成未保存', async () => {
    const wrapper = await mountEditor()

    expect(wrapper.text()).not.toContain('未保存')
    await wrapper.get('[data-test="snap-trigger"]').trigger('click')
    await flushPromises()
    await wrapper.get('[data-test="snap-guides"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('未保存')
  })
})

/** 验证添加撤销与节点删除二次确认流程。 */
describe('撤销与删除', () => {
  /** 验证添加模块后可通过撤销恢复空画布并启用重做。 */
  it('加了一个模块之后能撤销回去', async () => {
    const wrapper = await mountEditor()
    await wrapper.findAll('.dt-lib__item')[0]?.trigger('click')

    await buttonWith(wrapper, '撤销')?.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.dt-node')).toHaveLength(0)
    expect(buttonWith(wrapper, '重做')?.attributes('disabled')).toBeUndefined()
  })

  /** 验证删除节点前弹出确认提示且取消时保留节点。 */
  it('删节点前二次确认，文案说清连子树与绑定一起删', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()
    await buttonWith(wrapper, '图层')?.trigger('click')
    const trash = wrapper
      .findAll('button')
      .find((item) => item.attributes('aria-label') === '删除节点')
    expect(trash).toBeDefined()

    await trash?.trigger('click')
    await flushPromises()

    expect(confirmSpy.mock.calls[0]?.[0].message).toContain(
      '全部子节点及相关绑定',
    )
    expect(wrapper.findAll('.dt-node')).toHaveLength(1)
  })

  /** 验证确认删除后节点从画布移除。 */
  it('确认之后节点真的没了', async () => {
    confirmSpy.mockResolvedValue(true)
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()
    await buttonWith(wrapper, '图层')?.trigger('click')
    const trash = wrapper
      .findAll('button')
      .find((item) => item.attributes('aria-label') === '删除节点')
    expect(trash).toBeDefined()

    await trash?.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.dt-node')).toHaveLength(0)
  })
})

/** 验证节点选中后属性、绑定与联动页签的展示逻辑。 */
describe('属性与绑点', () => {
  /** 验证选中节点后展示对应模块清单的属性面板内容。 */
  it('选中一个节点后属性面板按它的清单泛型渲染', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()

    await wrapper.find('.dt-node__surface').trigger('pointerdown')
    await flushPromises()

    expect(wrapper.text()).toContain('初始可见')
  })

  /** 验证无数据绑定声明的模块不显示绑定页签。 */
  it('不取数的模块不出绑定页签', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()

    await wrapper.find('.dt-node__surface').trigger('pointerdown')
    await flushPromises()

    const labels = wrapper.findAll('button').map((item) => item.text().trim())
    expect(labels).toContain('通用')
    expect(labels).toContain('联动')
    expect(labels).not.toContain('绑定')
  })

  /** 验证整屏无交互模块时联动页签展示空态文案。 */
  it('切到联动页：整屏没有能点的模块时给一句空态', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()
    await wrapper.find('.dt-node__surface').trigger('pointerdown')

    const tab = wrapper
      .findAll('button')
      .find((item) => item.text().trim() === '联动')
    await tab?.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('没有可交互的模块')
  })
})

/** 验证多选面板与编辑器页面间的批量尺寸及按类型筛选接线。 */
describe('多选面板的页面接线', () => {
  /**
   * 构造文本块测试节点。
   *
   * @param id 节点标识。
   * @param over 需要覆盖的节点字段。
   */
  function block(id: string, over: Partial<ReturnType<typeof node>> = {}) {
    return { ...node(id), moduleType: 'text-block', ...over }
  }

  /**
   * 选中画布上的前两个节点。
   *
   * @param wrapper 组件挂载包装器。
   */
  async function selectBoth(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
    const surfaces = wrapper.findAll('.dt-node__surface')
    await surfaces[0]?.trigger('pointerdown', { button: 0 })
    await surfaces[1]?.trigger('pointerdown', { button: 0, shiftKey: true })
  }

  /** 验证统一尺寸操作使所选节点宽高与主选中节点保持一致。 */
  it('统一尺寸一路打到文档：其余节点跟上主选中的宽高', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({
        nodes: [
          block('n1', { w: 100, h: 50 }),
          block('n2', { x: 300, w: 220, h: 90, zIndex: 1 }),
        ],
      }),
    )
    const wrapper = await mountEditor()
    await selectBoth(wrapper)

    await wrapper.find('[data-test="multi-size-both"]').trigger('click')

    const styles = wrapper
      .findAll('.dt-node')
      .map((item) => item.attributes('style'))
    expect(styles[0]).toContain('width: 220px')
    expect(styles[0]).toContain('height: 90px')
    expect(styles[1]).toContain('width: 220px')
    expect(styles[0]).toContain('left: 0px')
  })

  /** 验证混合类型多选时按类型收敛选区并显示批量表单。 */
  it('混合类型给「只选这一类」，点了选中集收敛到那一类', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({
        nodes: [
          block('n1'),
          block('n2', { x: 300, zIndex: 1 }),
          { ...node('n3'), moduleType: 'info-card', x: 600, zIndex: 2 },
        ],
      }),
    )
    const wrapper = await mountEditor()
    const surfaces = wrapper.findAll('.dt-node__surface')
    await surfaces[0]?.trigger('pointerdown', { button: 0 })
    await surfaces[1]?.trigger('pointerdown', { button: 0, shiftKey: true })
    await surfaces[2]?.trigger('pointerdown', { button: 0, shiftKey: true })

    expect(wrapper.find('[data-test="multi-count"]').text()).toContain('3')

    await wrapper
      .find('[data-test="multi-select-type-text-block"]')
      .trigger('click')

    expect(wrapper.find('[data-test="multi-count"]').text()).toContain('2')
    expect(wrapper.find('.dt-batch').exists()).toBe(true)
  })
})

/** 验证画布空白处与节点上的右键菜单打开及删除确认接线。 */
describe('画布右键菜单', () => {
  /**
   * 提取当前右键菜单中所有菜单项的 aria-label。
   *
   * @param wrapper 组件挂载包装器。
   */
  function menuLabels(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
    return wrapper
      .findAll('[role="menuitem"]')
      .map((item) => item.attributes('aria-label'))
  }

  /** 验证在画布空白处右键弹出画布菜单项。 */
  it('右键空白处开出画布那套', async () => {
    const wrapper = await mountEditor()

    await wrapper.find('.dt-canvas__grid').trigger('contextmenu')

    expect(menuLabels(wrapper)).toEqual(['粘贴', '全选', '适应窗口'])
  })

  /** 验证在节点上右键弹出节点菜单且删除操作触发二次确认。 */
  it('右键节点开出节点那套，「删除」仍走二次确认', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()

    await wrapper.find('.dt-node__surface').trigger('contextmenu')
    expect(menuLabels(wrapper)).toContain('置顶')

    const remove = wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.attributes('aria-label') === '删除')
    await remove?.trigger('click')
    await flushPromises()

    expect(confirmSpy).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('[role="menuitem"]')).toHaveLength(0)
  })
})

/** 验证节点铺满画布时仍可通过多个入口切回画布配置。 */
describe('满画布时切换回画布配置', () => {
  /** 验证各快捷入口在节点全屏覆盖下均可切换回画布配置面板。 */
  it('节点覆盖全画布后仍可通过画板标签、右栏路径、图层树、右键菜单、工具栏与外围留白选中画布', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({
        nodes: [{ ...node('full'), x: 0, y: 0, w: 1920, h: 1080 }],
      }),
    )
    const wrapper = await mountEditor()

    /** 选中铺满画布的节点并确认画布配置面板隐藏。 */
    async function selectFullNode(): Promise<void> {
      await wrapper.get('.dt-node__surface').trigger('pointerdown', {
        button: 0,
      })
      await flushPromises()
      expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(false)
    }

    await selectFullNode()
    await wrapper.get('[data-test="canvas-select-header"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    await selectFullNode()
    await wrapper.get('[data-test="rail-select-canvas"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    await selectFullNode()
    await wrapper.get('[data-test="select-canvas"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    await selectFullNode()
    await wrapper.get('.dt-node__surface').trigger('contextmenu')
    const selectCanvasItem = wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.attributes('aria-label') === '选中画布')
    expect(selectCanvasItem).toBeDefined()
    await selectCanvasItem?.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    await selectFullNode()
    await wrapper.get('.dt-canvas').trigger('pointerdown', { button: 0 })
    window.dispatchEvent(
      new MouseEvent('pointerup', { clientX: 0, clientY: 0 }),
    )
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    await selectFullNode()
    await buttonWith(wrapper, '图层')?.trigger('click')
    await wrapper.get('[data-test="layer-canvas-row"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    wrapper.unmount()
  })
})
