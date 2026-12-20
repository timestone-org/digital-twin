/**
 * @fileoverview 通用配置面板的几何、层序、显隐、名称与卡片外观配置测试。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { ref, type Ref } from 'vue'

import { EDITOR_CANVAS_CARD_KEY } from '@/features/dashboard/editorContext'
import type { LayerPosition } from '@/features/dashboard/editorDoc'
import CardStyleFields from '@/components/chrome/CardStyleFields.vue'
import NodeCommonPanel from '@/pages/DashboardEditor/components/NodeCommonPanel.vue'

// 测试用演示模块清单
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用节点载荷。
 *
 * @param over 需要覆盖的节点字段。
 */
function node(over: Partial<DashboardNodePayload> = {}): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 12,
    y: 34,
    w: 56,
    h: 78,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
}

/**
 * 挂载 NodeCommonPanel 测试组件。
 *
 * @param over 需要覆盖的节点字段。
 * @param manifest 模块清单。
 * @param layer 节点层序信息。
 * @param canvasCard 画布级卡片外观配置引用。
 */
function mountPanel(
  over: Partial<DashboardNodePayload> = {},
  manifest: ModuleManifest | undefined = MANIFEST,
  layer: LayerPosition | null = { index: 1, total: 3 },
  canvasCard?: Ref<unknown>,
) {
  return mount(NodeCommonPanel, {
    props: { node: node(over), manifest, layer },
    global:
      canvasCard === undefined
        ? {}
        : { provide: { [EDITOR_CANVAS_CARD_KEY as symbol]: canvasCard } },
  })
}

/**
 * 触发卡片外观字段更新事件。
 *
 * @param wrapper 组件挂载包装器。
 * @param next 新的卡片外观配置对象。
 */
async function pushChrome(
  wrapper: ReturnType<typeof mountPanel>,
  next: Record<string, unknown>,
): Promise<void> {
  const fields = wrapper.getComponent(CardStyleFields)
  fields.vm.$emit('update:modelValue', next)
  await wrapper.vm.$nextTick()
}

/** 验证几何属性与层序操作的显示与事件派发。 */
describe('几何与层序', () => {
  /** 验证几何输入框按节点当前坐标回显。 */
  it('几何四项按节点当前坐标显示', () => {
    const numbers = mountPanel()
      .findAll('[data-test="geometry"] .dt-number__el')
      .map((input) => (input.element as HTMLInputElement).value)

    expect(numbers).toContain('12')
    expect(numbers).toContain('78')
  })

  /** 验证修改几何输入时抛出带连续标记的 geometry 事件。 */
  it('改几何抛 geometry，且是连续输入', async () => {
    const wrapper = mountPanel()

    await wrapper
      .findAll('[data-test="geometry"] .dt-number__el')[0]
      ?.setValue('99')

    expect(wrapper.emitted('geometry')?.[0]).toEqual([
      { x: 99, y: 34, w: 56, h: 78 },
      true,
    ])
  })

  /** 验证钉位区域节点仅允许修改高度字段。 */
  it('钉位节点只留高度可改', () => {
    const wrapper = mountPanel({}, { ...MANIFEST, region: 'header' })
    const disabled = wrapper
      .findAll('[data-test="geometry"] .dt-number__el')
      .map((input) => (input.element as HTMLInputElement).disabled)

    expect(disabled).toEqual([true, true, true, false])
  })

  /** 验证点击五个层序按钮分别抛出对应层序指令。 */
  it('层序五个键各抛各的档位', async () => {
    const wrapper = mountPanel()

    for (const kind of ['front', 'forward', 'backward', 'back', 'center']) {
      await wrapper.find(`[data-test="order-${kind}"]`).trigger('click')
    }

    expect(wrapper.emitted('order')).toEqual([
      ['front'],
      ['forward'],
      ['backward'],
      ['back'],
      ['center'],
    ])
  })

  /** 验证面板展示当前节点所在层级与总层数。 */
  it('标出这一层排第几，方便对着画布数', () => {
    expect(mountPanel().text()).toContain('第 2 / 3 层')
  })

  /** 验证定位按钮使用定位语义的无障碍名称与图标样式。 */
  it('定位键的文案与无障碍名都说「定位」，档位键不变', () => {
    const button = mountPanel().get('[data-test="order-center"]')

    expect(button.classes()).toContain('dt-btn--icon-only')
    expect(button.attributes('aria-label')).toBe('定位到此节点')
    expect(button.find('.dt-icon').exists()).toBe(true)
  })

  /** 验证位于最顶层时置顶与上移按钮禁用而下移操作可用。 */
  it('已经在最上面时置顶与上移置灰，往下的两个照常', () => {
    const wrapper = mountPanel({}, MANIFEST, { index: 2, total: 3 })
    /**
     * 判断指定层序按钮是否处于禁用态。
     *
     * @param kind 层序动作名称。
     */
    const isOff = (kind: string): boolean =>
      wrapper.find(`[data-test="order-${kind}"]`).attributes('disabled') !==
      undefined

    expect([isOff('front'), isOff('forward')]).toEqual([true, true])
    expect([isOff('back'), isOff('backward')]).toEqual([false, false])
  })

  /** 验证位于最底层时置底与下移按钮禁用而上移操作可用。 */
  it('已经在最下面时置底与下移置灰', () => {
    const wrapper = mountPanel({}, MANIFEST, { index: 0, total: 3 })
    /**
     * 判断指定层序按钮是否处于禁用态。
     *
     * @param kind 层序动作名称。
     */
    const isOff = (kind: string): boolean =>
      wrapper.find(`[data-test="order-${kind}"]`).attributes('disabled') !==
      undefined

    expect([isOff('back'), isOff('backward')]).toEqual([true, true])
    expect([isOff('front'), isOff('forward')]).toEqual([false, false])
  })
})

/** 验证节点显隐开关与名称编辑行为。 */
describe('显隐与名字', () => {
  /** 验证切换显隐开关时抛出 visible 事件。 */
  it('改显隐抛 visible', async () => {
    const wrapper = mountPanel()

    await wrapper.find('button[role="switch"]').trigger('click')

    expect(wrapper.emitted('visible')?.[0]).toEqual([false])
  })

  /** 验证节点名称回填别名且缺失时使用模块名作为占位符。 */
  it('名字回填别名，没有别名时占位符是模块名', () => {
    const named = mountPanel({ configJson: { __label: '左上角标题' } })
    const bare = mountPanel()

    expect(named.get('input[data-test="node-name"]').attributes('value')).toBe(
      '左上角标题',
    )
    expect(
      bare.get('input[data-test="node-name"]').attributes('placeholder'),
    ).toBe('演示')
  })

  /** 验证名称输入框失焦时提交 rename 事件。 */
  it('失焦提交名字', async () => {
    const wrapper = mountPanel()
    const input = wrapper.get('input[data-test="node-name"]')

    await input.setValue('新名字')
    await input.trigger('blur')

    expect(wrapper.emitted('rename')?.[0]).toEqual(['新名字'])
  })
})

/** 验证模块级卡片外观配置的回显、写入、清空与过滤规则。 */
describe('模块级卡片外观', () => {
  /** 验证已保存的模块级卡片外观字段正确回显。 */
  it('回填已存的模块级覆盖', () => {
    const wrapper = mountPanel({ configJson: { __cardStyle: { radius: 12 } } })
    const radius = wrapper
      .findAll('.dt-number__el')
      .find((input) => (input.element as HTMLInputElement).value === '12')

    expect(radius).toBeDefined()
  })

  /** 验证修改单项外观属性时整体写入 __cardStyle 配置键。 */
  it('改一项写进 __cardStyle 整袋', async () => {
    const wrapper = mountPanel()

    await pushChrome(wrapper, { radius: 8 })

    expect(wrapper.emitted('config')?.[0]).toEqual([
      ['__cardStyle'],
      { radius: 8 },
      false,
    ])
  })

  /** 验证清空全部外观配置时删除 __cardStyle 键而非写入空对象。 */
  it('清空到一项不剩就把整段删掉，而不是留一只空袋', async () => {
    const wrapper = mountPanel({ configJson: { __cardStyle: { radius: 8 } } })

    await pushChrome(wrapper, { radius: '' })

    expect(wrapper.emitted('config')?.[0]).toEqual([
      ['__cardStyle'],
      undefined,
      false,
    ])
  })

  /** 验证显式设置为 false 的外观开关在写回时得到保留。 */
  it('显式关掉的开关要留住——false 不是「没配」', async () => {
    const wrapper = mountPanel()

    await pushChrome(wrapper, { corners: false })

    expect(wrapper.emitted('config')?.[0]).toEqual([
      ['__cardStyle'],
      { corners: false },
      false,
    ])
  })

  /** 验证禁止配置外观的模块不渲染卡片外观区块。 */
  it('清单显式关掉外观配置的模块不出这一段', () => {
    const wrapper = mountPanel({}, { ...MANIFEST, chromeConfigurable: false })

    expect(wrapper.text()).not.toContain('卡片外观')
  })

  /** 验证写回卡片外观时过滤未登记的未知字段。 */
  it('存量袋子里的野键在任一次写回时被过滤掉', async () => {
    const wrapper = mountPanel({
      configJson: { __cardStyle: { radius: 8, hack: 'boom' } },
    })

    await pushChrome(wrapper, { radius: 8, hack: 'boom', titleGap: 4 })

    expect(wrapper.emitted('config')?.[0]).toEqual([
      ['__cardStyle'],
      { radius: 8, titleGap: 4 },
      false,
    ])
  })
})

/** 验证画布默认配置与模块级外观开关对分组禁用态的联动。 */
describe('画布缺省与禁用联动', () => {
  /** 验证画布默认关闭显示标题时禁用标题条分组并给出提示。 */
  it('画布缺省关了显示标题，模块级面板的标题条组即被禁用并说明', async () => {
    const canvasCard = ref<unknown>({ showTitle: false })
    const wrapper = mountPanel({}, MANIFEST, { index: 1, total: 3 }, canvasCard)

    const head = wrapper
      .findAll('.card-style__group')
      .find((button) => button.text().includes('标题条'))
    await head?.trigger('click')

    expect(wrapper.find('[data-test="card-group-off-title"]').text()).toContain(
      '显示标题',
    )
  })

  /** 验证画布默认配置变化时标题条分组禁用态实时更新。 */
  it('右栏改画布缺省时禁用态即时跟着变，不用重新选中', async () => {
    const canvasCard = ref<unknown>({ showTitle: false })
    const wrapper = mountPanel({}, MANIFEST, { index: 1, total: 3 }, canvasCard)
    const head = wrapper
      .findAll('.card-style__group')
      .find((button) => button.text().includes('标题条'))
    await head?.trigger('click')
    expect(wrapper.find('[data-test="card-group-off-title"]').exists()).toBe(
      true,
    )

    canvasCard.value = {}
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="card-group-off-title"]').exists()).toBe(
      false,
    )
  })

  /** 验证模块级关闭显示标题时同样禁用标题条分组。 */
  it('模块级显式 showTitle=false 也能自己锁掉标题条组——两级合成后判定', async () => {
    const wrapper = mountPanel({
      configJson: { __cardStyle: { showTitle: false } },
    })
    const head = wrapper
      .findAll('.card-style__group')
      .find((button) => button.text().includes('标题条'))
    await head?.trigger('click')

    expect(wrapper.find('[data-test="card-group-off-title"]').exists()).toBe(
      true,
    )
  })
})
