/**
 * @fileoverview 编辑器主体的行为契约。最要紧的三条不是渲染对不对，而是：
 * 保存必带 `expected_version` 且 **409 走「重新加载」而不是静默覆盖**；
 * 换大屏时按序号防竞态、慢的那次回来不许覆盖新屏；
 * 删节点前二次确认，且文案说清连子树一起删（ADR-0012）。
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

// ⚠ 通道必须打桩：不桩的话挂载就真的开一条 WebSocket，它排下的重连定时器
// 会在测试环境拆掉之后到点，整轮 vitest 因此报一条未处理异常（见 testing/realtimeChannel）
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
  // 草稿流会注册离开守卫；这里只验证「注册不炸」，守卫行为在 useEditorDraftFlow.spec 里守
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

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

async function mountEditor() {
  const wrapper = mount(DashboardEditor, {
    global: { stubs: { Teleport: true } },
  })
  await flushPromises()
  return wrapper
}

function buttonWith(
  wrapper: Awaited<ReturnType<typeof mountEditor>>,
  text: string,
) {
  // 图标键没有文字，按 aria-label 兜底认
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

describe('离线绑定权限', () => {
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

describe('单屏主题设置', () => {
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

describe('加载', () => {
  it('首次取数结束后才显示空画布的搭建提示', async () => {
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

  it('把大屏名放进标题，模块库列出已注册的模块', async () => {
    const wrapper = await mountEditor()

    expect(wrapper.text()).toContain('一号大屏')
    expect(wrapper.findAll('.dt-lib__item').length).toBeGreaterThan(0)
  })

  it('加载失败时把原因显示出来', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockRejectedValue(
      new BizError(40400, '大屏不存在', 404, 't'),
    )
    const wrapper = await mountEditor()

    expect(wrapper.text()).toContain('大屏不存在')
  })

  it('父节点不存在的节点不画出来，但要提示有几个', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [{ ...node('orphan'), parentId: 'gone' }] }),
    )
    const wrapper = await mountEditor()

    expect(wrapper.text()).toContain('父节点不存在')
  })
})

describe('加模块与保存', () => {
  it('刚加载完不脏，保存键是禁用的', async () => {
    const wrapper = await mountEditor()

    expect(buttonWith(wrapper, '保存')?.attributes('disabled')).toBeDefined()
  })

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

describe('图层编辑态显隐', () => {
  it('图层眼睛只隐藏设计画布，不置脏也不改初始可见', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [{ ...node('n1'), isVisible: false }] }),
    )
    const wrapper = await mountEditor()
    // 运行时初始隐藏不妨碍设计态编辑它。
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

describe('版本冲突', () => {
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

  // ⚠ 重新加载用服务器版本整份盖掉画布与撤销栈，且就摆在保存旁边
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

describe('工具条吸附', () => {
  // ⚠ 工具条与页面设置是同一份吸附设置：一边存得下、一边重开就丢，两处会对不上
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

describe('撤销与删除', () => {
  it('加了一个模块之后能撤销回去', async () => {
    const wrapper = await mountEditor()
    await wrapper.findAll('.dt-lib__item')[0]?.trigger('click')

    await buttonWith(wrapper, '撤销')?.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.dt-node')).toHaveLength(0)
    expect(buttonWith(wrapper, '重做')?.attributes('disabled')).toBeUndefined()
  })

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

describe('属性与绑点', () => {
  it('选中一个节点后属性面板按它的清单泛型渲染', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({ nodes: [node('n1')] }),
    )
    const wrapper = await mountEditor()

    await wrapper.find('.dt-node__surface').trigger('pointerdown')
    await flushPromises()

    expect(wrapper.text()).toContain('初始可见')
  })

  // 不取数的模块不给「绑定」页：点进去只能看到一句「不取数」的空页签，
  // 比少一个页签更像是坏了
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

// 守 index.vue 上新接的两条多选绑定（@size-batch / @select-type）真有人接：
// 模板里绑错事件名 typecheck 与 lint 双双放行，只会「点了没反应」
describe('多选面板的页面接线', () => {
  function block(id: string, over: Partial<ReturnType<typeof node>> = {}) {
    return { ...node(id), moduleType: 'text-block', ...over }
  }

  async function selectBoth(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
    const surfaces = wrapper.findAll('.dt-node__surface')
    await surfaces[0]?.trigger('pointerdown', { button: 0 })
    await surfaces[1]?.trigger('pointerdown', { button: 0, shiftKey: true })
  }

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
    // 主选中（后点的 n2）与各自的位置都不动
    expect(styles[1]).toContain('width: 220px')
    expect(styles[0]).toContain('left: 0px')
  })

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
    // 收敛成同类型后批量表单出现（混合类型时没有）
    expect(wrapper.find('.dt-batch').exists()).toBe(true)
  })
})

// 守画布上抛的 `canvas-menu` 真有人接：没人接时右键静默不出菜单，也不报错
describe('画布右键菜单', () => {
  function menuLabels(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
    return wrapper
      .findAll('[role="menuitem"]')
      .map((item) => item.attributes('aria-label'))
  }

  it('右键空白处开出画布那套', async () => {
    const wrapper = await mountEditor()

    await wrapper.find('.dt-canvas__grid').trigger('contextmenu')

    expect(menuLabels(wrapper)).toEqual(['粘贴', '全选', '适应窗口'])
  })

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

describe('满画布时切换回画布配置', () => {
  it('节点覆盖全画布后仍可通过画板标签、右栏路径、图层树、右键菜单、工具栏与外围留白选中画布', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(
      payload({
        nodes: [{ ...node('full'), x: 0, y: 0, w: 1920, h: 1080 }],
      }),
    )
    const wrapper = await mountEditor()

    async function selectFullNode(): Promise<void> {
      await wrapper.get('.dt-node__surface').trigger('pointerdown', {
        button: 0,
      })
      await flushPromises()
      expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(false)
    }

    // 1. 画板顶栏标签
    await selectFullNode()
    await wrapper.get('[data-test="canvas-select-header"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    // 2. 右栏顶部面包屑「画布」
    await selectFullNode()
    await wrapper.get('[data-test="rail-select-canvas"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    // 3. 顶栏工具条「画布配置」
    await selectFullNode()
    await wrapper.get('[data-test="select-canvas"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    // 4. 节点右键菜单「选中画布」
    await selectFullNode()
    await wrapper.get('.dt-node__surface').trigger('contextmenu')
    const selectCanvasItem = wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.attributes('aria-label') === '选中画布')
    expect(selectCanvasItem).toBeDefined()
    await selectCanvasItem?.trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    // 5. 画布外围工作区点击
    await selectFullNode()
    await wrapper.get('.dt-canvas').trigger('pointerdown', { button: 0 })
    window.dispatchEvent(
      new MouseEvent('pointerup', { clientX: 0, clientY: 0 }),
    )
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    // 6. 图层树置顶「画布」根节点
    await selectFullNode()
    await buttonWith(wrapper, '图层')?.trigger('click')
    await wrapper.get('[data-test="layer-canvas-row"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="chrome-theme"]').exists()).toBe(true)

    wrapper.unmount()
  })
})
