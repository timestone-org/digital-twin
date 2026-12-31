/**
 * @fileoverview 采集地址空间树组件的浏览、勾选、分页、导入与层级渲染契约测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DOMWrapper, VueWrapper } from '@vue/test-utils'
import { ROOT, walkFixture } from '@/testing/collectAddressSpace'
import type {
  CollectBrowseItem,
  CollectPoint,
  CollectSource,
} from '@dt/contracts'

import * as collectApi from '@/api/collect'
import BrowsePanel from '@/pages/Collect/components/BrowsePanel.vue'
import BrowseTreeNode from '@/pages/Collect/components/BrowseTreeNode.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/collect/opcua/s1/browse', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastWarning = vi.fn()
const toastInfo = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: vi.fn().mockResolvedValue(true) }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: toastInfo,
      warning: toastWarning,
    }),
  }
})

/** 构造测试用采集数据源对象。 */
function source(): CollectSource {
  return {
    id: 's1',
    name: '一号车间 PLC',
    code: 'plant1',
    protocol: 'opcua',
    description: null,
    endpoint: 'opc.tcp://10.0.0.2:4840',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: 'subscribe',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 0,
    live_point_limit: 1000,
    runtime: {
      state: 'online',
      point_count: 0,
      error_category: null,
      error_detail: null,
      leader_instance: 'c1',
      updated_at: null,
    },
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/**
 * 构造测试用变量节点。
 * @param name 节点名称
 */
function leaf(name: string): CollectBrowseItem {
  return {
    address: `ns=2;s=${name}`,
    name,
    has_children: false,
    is_variable: true,
    data_type: 'float',
  }
}

/**
 * 构造测试用目录分支节点。
 * @param name 节点名称
 */
function branch(name: string): CollectBrowseItem {
  return {
    address: `ns=2;s=${name}`,
    name,
    has_children: true,
    is_variable: false,
    data_type: null,
  }
}

/**
 * 构造测试用已建点位对象。
 * @param address 点位寻址串
 * @param code 点位编码
 */
function point(address: string, code: string): CollectPoint {
  return {
    id: code,
    source_id: 's1',
    node_key: `s1:${code}`,
    code,
    name: code,
    address,
    data_type: 'float',
    unit: null,
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60_000,
    archive_retention_days: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/** 写入具有采集权限的测试登录态。 */
function signIn(): void {
  const codes = ['collect:view', 'collect:operate', 'collect:manage']
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
}

/**
 * 按父节点映射配置懒加载与子树浏览桩。
 * @param tree 父寻址串到子节点列表的映射
 * @param maxNodes 单次子树浏览最大节点数
 */
function browseTree(
  tree: Record<string, CollectBrowseItem[]>,
  maxNodes: number,
): void {
  vi.spyOn(collectApi, 'browseSource').mockImplementation(
    (_sourceId: string, parent: string | null) =>
      Promise.resolve({
        items: tree[parent ?? ROOT] ?? [],
        continuation_token: null,
        has_more: false,
      }),
  )
  vi.spyOn(collectApi, 'browseSubtree').mockImplementation(
    (_sourceId: string, parent: string | null) =>
      Promise.resolve(walkFixture(tree, parent, maxNodes)),
  )
}

/**
 * 配置模拟数据源与点位列表并挂载浏览面板。
 * @param tree 父寻址串到子节点列表的映射
 * @param existing 已创建点位列表
 * @param maxNodes 单次子树浏览最大节点数
 */
async function render(
  tree: Record<string, CollectBrowseItem[]>,
  existing: CollectPoint[] = [],
  maxNodes = 500,
): Promise<VueWrapper> {
  browseTree(tree, maxNodes)
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
    items: existing,
    page: 1,
    size: 100,
    total: existing.length,
  })
  const wrapper = mount(BrowsePanel, { props: { source: source() } })
  await flushPromises()
  return wrapper
}

/**
 * 按节点名称定位其勾选框输入元素。
 * @param wrapper 浏览面板包装器
 * @param name 节点名称
 */
function box(wrapper: VueWrapper, name: string): DOMWrapper<Element> {
  const found = wrapper.findAll('label.dt-checkbox').find((one) => {
    const aria = one.find('input').attributes('aria-label')
    return one.text() === name || aria === `全选「${name}」下的点位`
  })
  if (found === undefined) throw new Error(`找不到「${name}」的勾选框`)
  return found.find('input')
}

/**
 * 判断指定节点是否渲染了勾选框。
 * @param wrapper 浏览面板包装器
 * @param name 节点名称
 */
function hasBox(wrapper: VueWrapper, name: string): boolean {
  try {
    box(wrapper, name)
    return true
  } catch {
    return false
  }
}

/**
 * 获取指定节点勾选框的原生输入元素。
 * @param wrapper 浏览面板包装器
 * @param name 节点名称
 */
function element(wrapper: VueWrapper, name: string): HTMLInputElement {
  return box(wrapper, name).element as HTMLInputElement
}

/**
 * 定位指定序号的展开或收起按钮。
 * @param wrapper 浏览面板包装器
 * @param index 按钮序号
 */
function chevron(wrapper: VueWrapper, index = 0): DOMWrapper<Element> {
  const found = wrapper.findAll(
    'button[aria-label="展开"], button[aria-label="收起"]',
  )[index]
  if (found === undefined) throw new Error(`没有第 ${index} 个展开箭头`)
  return found
}

/**
 * 触发目标元素点击并等待异步更新。
 * @param target 目标元素包装器
 */
async function click(
  target: Pick<DOMWrapper<Element>, 'trigger'>,
): Promise<void> {
  await target.trigger('click')
  await flushPromises()
}

/**
 * 勾选目标复选框并等待异步更新。
 * @param target 目标复选框包装器
 */
async function check(target: DOMWrapper<Element>): Promise<void> {
  await target.setValue(true)
  await flushPromises()
}

/**
 * 取消勾选目标复选框并等待异步更新。
 * @param target 目标复选框包装器
 */
async function uncheck(target: DOMWrapper<Element>): Promise<void> {
  await target.setValue(false)
  await flushPromises()
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  toastError.mockReset()
  toastSuccess.mockReset()
  toastWarning.mockReset()
  toastInfo.mockReset()
  signIn()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证地址空间基础浏览与节点展开行为。 */
describe('浏览', () => {
  /** 验证初始加载后展示根层级节点。 */
  it('列出根一层的节点', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp')] })
    expect(wrapper.text()).toContain('ns=2;s=Temp')
  })

  /** 验证展开目录节点仅请求其直接子层。 */
  it('展开一个对象节点只问它这一层', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [leaf('Temp')],
    })

    await click(chevron(wrapper))

    expect(wrapper.text()).toContain('ns=2;s=Temp')
    expect(vi.mocked(collectApi.browseSource)).toHaveBeenLastCalledWith(
      's1',
      'ns=2;s=Line1',
      expect.any(AbortSignal),
      {},
    )
  })

  /** 验证折叠后再次展开复用已加载结果。 */
  it('⚠ 收起再展开不再打一趟设备——地址空间浏览是实打实的设备负载', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [leaf('Temp')],
    })
    const browse = vi.mocked(collectApi.browseSource)

    await click(chevron(wrapper))
    const afterOpen = browse.mock.calls.length
    await click(chevron(wrapper))
    await click(chevron(wrapper))

    expect(browse.mock.calls.length).toBe(afterOpen)
    expect(wrapper.text()).toContain('ns=2;s=Temp')
  })
})

/** 验证单个变量节点的勾选、取消与已建禁用状态。 */
describe('逐个勾选', () => {
  /** 验证切源后迟到的旧已建点位响应不覆盖当前源状态。 */
  it('切源后旧的已有点位响应不能清掉当前源的已建标记', async () => {
    browseTree({ [ROOT]: [leaf('Temp')] }, 500)
    let resolveOld:
      | ((value: Awaited<ReturnType<typeof collectApi.listPoints>>) => void)
      | undefined
    const old = new Promise<Awaited<ReturnType<typeof collectApi.listPoints>>>(
      (resolve) => {
        resolveOld = resolve
      },
    )
    vi.spyOn(collectApi, 'listPoints').mockImplementation((query) =>
      query?.sourceId === 's1'
        ? old
        : Promise.resolve({
            items: [point('ns=2;s=Temp', 'temp')],
            page: 1,
            size: 100,
            total: 1,
          }),
    )
    const wrapper = mount(BrowsePanel, { props: { source: source() } })
    await flushPromises()
    await wrapper.setProps({ source: { ...source(), id: 's2' } })
    await flushPromises()
    expect(element(wrapper, 'Temp').disabled).toBe(true)

    resolveOld?.({ items: [], page: 1, size: 100, total: 0 })
    await flushPromises()

    expect(element(wrapper, 'Temp').disabled).toBe(true)
  })

  /** 验证勾选单个变量不影响兄弟变量。 */
  it('勾一个变量只勾它自己', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp'), leaf('Flow')] })

    await check(box(wrapper, 'Temp'))

    expect(wrapper.text()).toContain('已选 1')
    expect(element(wrapper, 'Flow').checked).toBe(false)
  })

  /** 验证取消勾选后清除选中状态与计数。 */
  it('再勾一次取消选中', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp')] })

    await check(box(wrapper, 'Temp'))
    await uncheck(box(wrapper, 'Temp'))

    expect(wrapper.text()).not.toContain('已选')
  })

  /** 验证已创建点位对应的变量保持禁用状态。 */
  it('已经建过点位的变量勾不动', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp')] }, [
      point('ns=2;s=Temp', 'temp'),
    ])

    expect(element(wrapper, 'Temp').disabled).toBe(true)
    expect(wrapper.text()).toContain('已建')
  })
})

/** 挂载用于分页浏览测试的浏览面板。 */
async function renderPaged(): Promise<VueWrapper> {
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
    items: [],
    page: 1,
    size: 100,
    total: 0,
  })
  const wrapper = mount(BrowsePanel, { props: { source: source() } })
  await flushPromises()
  return wrapper
}

/** 验证根层与子层的续页浏览及失败恢复。 */
describe('分页浏览', () => {
  /** 验证当前页为空但存在续页时可继续加载。 */
  it('当前页没有可展示节点但有续页时仍能继续浏览', async () => {
    vi.spyOn(collectApi, 'browseSource')
      .mockResolvedValueOnce({
        items: [],
        continuation_token: 'root-next',
        has_more: true,
      })
      .mockResolvedValueOnce({
        items: [leaf('Temp')],
        continuation_token: null,
        has_more: false,
      })
    const wrapper = await renderPaged()
    await click(wrapper.get('button[aria-label="继续浏览「根节点」"]'))
    expect(wrapper.text()).toContain('ns=2;s=Temp')
  })

  /** 验证根层续读保留既有节点与勾选态。 */
  it('根层续读保留已有节点与选择', async () => {
    const browse = vi
      .spyOn(collectApi, 'browseSource')
      .mockResolvedValueOnce({
        items: [leaf('Temp')],
        continuation_token: 'root-next',
        has_more: true,
      })
      .mockResolvedValueOnce({
        items: [leaf('Flow')],
        continuation_token: null,
        has_more: false,
      })
    const wrapper = await renderPaged()
    await check(box(wrapper, 'Temp'))

    await click(wrapper.get('button[aria-label="继续浏览「根节点」"]'))

    expect(element(wrapper, 'Temp').checked).toBe(true)
    expect(wrapper.text()).toContain('已选 1')
    expect(wrapper.text()).toContain('ns=2;s=Flow')
    expect(browse).toHaveBeenLastCalledWith(
      's1',
      null,
      expect.any(AbortSignal),
      { continuationToken: 'root-next' },
    )
  })

  /** 验证子层尚有续页时保持半选且续读保留已选项。 */
  it('子层续读保留已选节点，尚有续页时不能显示全选', async () => {
    vi.spyOn(collectApi, 'browseSource')
      .mockResolvedValueOnce({
        items: [branch('Line1')],
        continuation_token: null,
        has_more: false,
      })
      .mockResolvedValueOnce({
        items: [leaf('Temp')],
        continuation_token: 'child-next',
        has_more: true,
      })
      .mockResolvedValueOnce({
        items: [leaf('Flow')],
        continuation_token: null,
        has_more: false,
      })
    const wrapper = await renderPaged()
    await click(chevron(wrapper))
    await check(box(wrapper, 'Temp'))
    expect(element(wrapper, 'Line1').indeterminate).toBe(true)

    await click(wrapper.get('button[aria-label="继续浏览「Line1」"]'))

    expect(element(wrapper, 'Temp').checked).toBe(true)
    expect(wrapper.text()).toContain('已选 1')
    expect(wrapper.text()).toContain('ns=2;s=Flow')
  })

  /** 验证根层续读失败后保留已有节点并允许再次续读。 */
  it('根层续读失败仍显示当前节点与继续浏览入口，可再次继续', async () => {
    vi.spyOn(collectApi, 'browseSource')
      .mockResolvedValueOnce({
        items: [leaf('Temp')],
        continuation_token: 'root-next',
        has_more: true,
      })
      .mockRejectedValueOnce(new Error('本次浏览超时'))
      .mockResolvedValueOnce({
        items: [leaf('Flow')],
        continuation_token: null,
        has_more: false,
      })
    const wrapper = await renderPaged()
    await click(wrapper.get('button[aria-label="继续浏览「根节点」"]'))
    expect(wrapper.text()).toContain('请求失败，请重试')
    expect(wrapper.text()).toContain('ns=2;s=Temp')
    await click(wrapper.get('button[aria-label="继续浏览「根节点」"]'))
    expect(wrapper.text()).toContain('ns=2;s=Flow')
  })
})

/** 验证目录节点的子树批量勾选与反馈提示。 */
describe('按子树批量勾选', () => {
  /** 验证目录节点也提供勾选框。 */
  it('上层节点也有勾选框', async () => {
    const wrapper = await render({ [ROOT]: [branch('Line1')] })
    expect(hasBox(wrapper, 'Line1')).toBe(true)
  })

  /** 验证勾选目录选中其已加载的全部变量。 */
  it('勾上层把它下面已加载的变量全勾上', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [leaf('Temp'), leaf('Flow')],
    })
    await click(chevron(wrapper))

    await check(box(wrapper, 'Line1'))

    expect(wrapper.text()).toContain('已选 2')
    expect(element(wrapper, 'Temp').checked).toBe(true)
    expect(element(wrapper, 'Flow').checked).toBe(true)
  })

  /** 验证勾选未展开目录时通过单次子树请求收集全部后代变量。 */
  it('⚠ 没展开过也能勾——整棵子树由采集侧一次收齐', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [branch('Zone'), leaf('Temp')],
      'ns=2;s=Zone': [leaf('Deep')],
    })
    const browse = vi.mocked(collectApi.browseSource)
    const afterRoot = browse.mock.calls.length

    await check(box(wrapper, 'Line1'))

    expect(wrapper.text()).toContain('已选 2')
    expect(vi.mocked(collectApi.browseSubtree)).toHaveBeenCalledExactlyOnceWith(
      's1',
      'ns=2;s=Line1',
      expect.any(AbortSignal),
    )
    expect(browse.mock.calls.length).toBe(afterRoot)
  })

  /** 验证批量勾选后保留树层级结构并按层展开。 */
  it('⚠ 收齐之后层级还在，不是一张平铺的清单', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [branch('Zone')],
      'ns=2;s=Zone': [leaf('Deep')],
    })

    await check(box(wrapper, 'Line1'))
    expect(wrapper.text()).toContain('ns=2;s=Zone')
    expect(wrapper.text()).not.toContain('ns=2;s=Deep')

    await click(chevron(wrapper, 1))

    expect(wrapper.text()).toContain('ns=2;s=Deep')
    expect(element(wrapper, 'Deep').checked).toBe(true)
  })

  /** 验证子层已全部加载时勾选目录不重复请求子树。 */
  it('⚠ 已经全在手上时不再打设备——逐层展开过的那些再问一遍是白跑', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [leaf('Temp')],
    })
    await click(chevron(wrapper))

    await check(box(wrapper, 'Line1'))

    expect(vi.mocked(collectApi.browseSubtree)).not.toHaveBeenCalled()
  })

  /** 验证取消全选目录直接清空选中且不发起请求。 */
  it('已经全勾上时再点是取消，且不再打设备', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [leaf('Temp')],
    })
    await check(box(wrapper, 'Line1'))
    const browse = vi.mocked(collectApi.browseSource)
    const afterPick = browse.mock.calls.length

    await uncheck(box(wrapper, 'Line1'))

    expect(wrapper.text()).not.toContain('已选')
    expect(browse.mock.calls.length).toBe(afterPick)
  })

  /** 验证仅选中部分子变量时目录呈半选状态。 */
  it('⚠ 只勾了一部分时上层是半选，不是全选', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [leaf('Temp'), leaf('Flow')],
    })
    await click(chevron(wrapper))

    await check(box(wrapper, 'Temp'))

    expect(element(wrapper, 'Line1').indeterminate).toBe(true)
    expect(element(wrapper, 'Line1').checked).toBe(false)
  })

  /** 验证存在未加载子层时目录仅呈半选状态。 */
  it('⚠ 下面还有没拉过的层时也只算半选——全选等于替用户担保他没看过的那些', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [leaf('Temp'), branch('Zone')],
      'ns=2;s=Zone': [leaf('Deep')],
    })
    await click(chevron(wrapper))

    await check(box(wrapper, 'Temp'))

    expect(element(wrapper, 'Line1').indeterminate).toBe(true)
  })

  /** 验证批量勾选自动跳过已创建点位。 */
  it('批量勾选跳过已经建过点位的变量', async () => {
    const wrapper = await render(
      {
        [ROOT]: [branch('Line1')],
        'ns=2;s=Line1': [leaf('Temp'), leaf('Flow')],
      },
      [point('ns=2;s=Temp', 'temp')],
    )

    await check(box(wrapper, 'Line1'))

    expect(wrapper.text()).toContain('已选 1')
    expect(element(wrapper, 'Flow').checked).toBe(true)
  })

  /** 验证子树浏览被截断时提示用户未完全选中。 */
  it('⚠ 采集侧没走完时要说出来，不静默只勾一半', async () => {
    const deep: Record<string, CollectBrowseItem[]> = { [ROOT]: [branch('n0')] }
    for (let index = 0; index < 10; index += 1) {
      deep[`ns=2;s=n${index}`] = [branch(`n${index + 1}`), leaf(`v${index}`)]
    }
    const wrapper = await render(deep, [], 3)

    await check(box(wrapper, 'n0'))

    expect(toastWarning).toHaveBeenCalledTimes(1)
    expect(toastWarning.mock.calls[0]?.[0]).toContain('已达到数量或时间上限')
  })

  /** 验证勾选空目录时弹出无可选点位提示。 */
  it('⚠ 勾了一个空节点要说出来，不许一声不吭', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Empty')],
      'ns=2;s=Empty': [],
    })

    await check(box(wrapper, 'Empty'))

    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(toastInfo.mock.calls[0]?.[0]).toContain('当前节点下无可选点位')
    expect(wrapper.text()).not.toContain('已选')
  })

  /** 验证目录下点位已全部创建时给出提示。 */
  it('⚠ 下面的点位全建过了也要说出来', async () => {
    const wrapper = await render(
      {
        [ROOT]: [branch('Line1')],
        'ns=2;s=Line1': [leaf('Temp')],
      },
      [point('ns=2;s=Temp', 'temp')],
    )

    await check(box(wrapper, 'Line1'))

    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(toastInfo.mock.calls[0]?.[0]).toContain('均已创建')
  })

  /** 验证确认空目录无子节点后移除其勾选框。 */
  it('⚠ 空节点收齐之后连勾选框都不该留着', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Empty')],
      'ns=2;s=Empty': [],
    })

    await click(chevron(wrapper))

    expect(hasBox(wrapper, 'Empty')).toBe(false)
  })
})

/**
 * 按文本正则查找弹窗中的按钮。
 * @param pattern 按钮文本匹配正则
 */
function dialogButton(pattern: RegExp): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find((one) =>
    pattern.test(one.textContent?.trim() ?? ''),
  )
}

/** 获取弹窗中全部点位编码输入框。 */
function codeInputs(): HTMLInputElement[] {
  return [
    ...document.body.querySelectorAll<HTMLInputElement>(
      'input[aria-label$="的点位编码"]',
    ),
  ]
}

beforeAll(async () => {
  await import('pinyin-pro')
})

/**
 * 点击导入选中按钮并等待导入弹窗渲染就绪。
 * @param wrapper 浏览面板包装器
 */
async function openImport(wrapper: VueWrapper): Promise<void> {
  const open = wrapper
    .findAll('button')
    .find((one) => one.text().startsWith('导入选中'))
  if (open === undefined) throw new Error('没有「导入选中」按钮')
  await click(open)
  for (let tries = 0; tries < 20; tries += 1) {
    if (dialogButton(/^导入 \d+ 个节点$/) !== undefined) return
    await flushPromises()
  }
  throw new Error('弹窗没有开出来')
}

/** 验证选中节点导入弹窗、批次处理与切源隔离。 */
describe('导入选中', () => {
  /** 验证已建点位清单加载失败时提示并禁用导入入口。 */
  it('已建点位清单没取到时如实说出来，并且先不让导入', async () => {
    browseTree({ [ROOT]: [leaf('Temp')] }, 500)
    vi.spyOn(collectApi, 'listPoints').mockRejectedValue(new Error('超时'))
    const wrapper = mount(BrowsePanel, { props: { source: source() } })
    await flushPromises()
    await check(box(wrapper, 'Temp'))
    expect(wrapper.text()).toContain('已有点位列表加载失败')
    expect(wrapper.text()).toContain('导入功能暂不可用')
    const open = wrapper
      .findAll('button')
      .find((one) => one.text().startsWith('导入选中'))
    expect(open?.attributes('disabled')).toBeDefined()
  })

  /** 验证切换数据源会关闭旧源导入草稿。 */
  it('切换数据源会关闭旧源的导入草稿，防止提交到新源', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp')] })
    await check(box(wrapper, 'Temp'))
    await openImport(wrapper)
    await wrapper.setProps({ source: { ...source(), id: 's2' } })
    await flushPromises()
    expect(dialogButton(/^导入 \d+ 个节点$/)).toBeUndefined()
    expect(wrapper.text()).not.toContain('已选')
  })

  /** 验证取消导入会关闭弹窗并保留树选中状态。 */
  it('取消导入关闭草稿弹窗且保留树上的选择', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp')] })
    await check(box(wrapper, 'Temp'))
    await openImport(wrapper)
    dialogButton(/^取消$/)?.click()
    await flushPromises()
    expect(dialogButton(/^导入 \d+ 个节点$/)).toBeUndefined()
    expect(wrapper.text()).toContain('已选 1')
  })

  /** 验证确认导入时携带默认采样归档配置与原始寻址串。 */
  it('先开导入弹窗统一设采样与归档默认，确认后寻址串原样带过去', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp'), leaf('Flow')] })
    const create = vi.spyOn(collectApi, 'createPoints').mockResolvedValue({
      items: [],
      address_checks: [],
    })

    await check(box(wrapper, 'Temp'))
    await check(box(wrapper, 'Flow'))
    await openImport(wrapper)

    dialogButton(/^导入 \d+ 个节点$/)?.click()
    await flushPromises()

    expect(create).toHaveBeenCalledTimes(1)
    const items = create.mock.calls[0]?.[0]?.items ?? []
    expect(items.map((one) => one.address)).toEqual([
      'ns=2;s=Temp',
      'ns=2;s=Flow',
    ])
    expect(items.every((one) => one.sampling_interval_ms === 1000)).toBe(true)
    expect(items.every((one) => one.archive_enabled === true)).toBe(true)
  })

  /** 验证导入点位保留节点原有数据类型。 */
  it('现场读到的类型跟着点位建下去，不再一律 float', async () => {
    const wrapper = await render({
      [ROOT]: [{ ...leaf('Note'), data_type: 'string' }],
    })
    const create = vi.spyOn(collectApi, 'createPoints').mockResolvedValue({
      items: [],
      address_checks: [],
    })

    await check(box(wrapper, 'Note'))
    await openImport(wrapper)
    dialogButton(/^导入 \d+ 个节点$/)?.click()
    await flushPromises()

    expect(create.mock.calls[0]?.[0]?.items[0]?.data_type).toBe('string')
  })

  /** 验证中文名节点可正常进入导入弹窗并生成拼音编码。 */
  it('⚠ 中文名的节点照样进弹窗，编码按拼音推出来', async () => {
    const wrapper = await render({ [ROOT]: [leaf('出口温度')] })
    const create = vi.spyOn(collectApi, 'createPoints').mockResolvedValue({
      items: [],
      address_checks: [],
    })

    await check(box(wrapper, '出口温度'))
    await openImport(wrapper)

    expect(codeInputs().map((one) => one.value)).toEqual(['chu_kou_wen_du'])
    dialogButton(/^导入 \d+ 个节点$/)?.click()
    await flushPromises()

    expect(create.mock.calls[0]?.[0]?.items[0]?.code).toBe('chu_kou_wen_du')
    expect(toastWarning).not.toHaveBeenCalled()
  })

  /** 验证部分导入批次失败时保留失败项弹窗与对应勾选。 */
  it('⚠ 部分批次没进去时弹窗留着失败的那些，勾选也只剩它们', async () => {
    const leaves = Array.from({ length: 205 }, (_, index) => leaf(`P${index}`))
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': leaves,
    })
    vi.spyOn(collectApi, 'createPoints')
      .mockImplementationOnce((input) =>
        Promise.resolve({
          items: input.items.map((item) => point(item.address, item.code)),
          address_checks: [],
        }),
      )
      .mockRejectedValueOnce(new Error('编码冲突'))
    await check(box(wrapper, 'Line1'))
    await openImport(wrapper)
    dialogButton(/^导入 \d+ 个节点$/)?.click()
    await flushPromises()
    await flushPromises()

    expect(dialogButton(/^导入 5 个节点$/)).toBeDefined()
    expect(wrapper.text()).toContain('已选 5')
    expect(toastError).toHaveBeenCalledWith(
      expect.stringContaining('第 2 批没进去'),
    )
  })

  /** 验证存在非法编码时禁止提交导入。 */
  it('⚠ 编码改成不合法的就不许提交：后端一批原子，一条不合规是整批被拒', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp')] })
    const create = vi.spyOn(collectApi, 'createPoints').mockResolvedValue({
      items: [],
      address_checks: [],
    })

    await check(box(wrapper, 'Temp'))
    await openImport(wrapper)

    const input = codeInputs()[0]
    if (input === undefined) throw new Error('弹窗里没有编码输入框')
    input.value = '出口温度'
    input.dispatchEvent(new Event('input'))
    await flushPromises()

    const confirm = dialogButton(/^导入 \d+ 个节点$/)
    expect(confirm?.disabled).toBe(true)
    confirm?.click()
    await flushPromises()
    expect(create).not.toHaveBeenCalled()
  })

  /** 验证导入在途切源后旧回执不干扰新源状态。 */
  it('批量导入在途时切换数据源，旧源回执不清空新源选择也不弹窗或提示', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp'), leaf('Flow')] })
    let resolveCreate:
      | ((value: Awaited<ReturnType<typeof collectApi.createPoints>>) => void)
      | undefined
    vi.spyOn(collectApi, 'createPoints').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )

    await check(box(wrapper, 'Temp'))
    await openImport(wrapper)
    dialogButton(/^导入 \d+ 个节点$/)?.click()
    await flushPromises()

    await wrapper.setProps({ source: { ...source(), id: 's2' } })
    await flushPromises()
    await check(box(wrapper, 'Flow'))
    expect(wrapper.text()).toContain('已选 1')

    resolveCreate?.({
      items: [point('ns=2;s=Temp', 'temp')],
      address_checks: [],
    })
    await flushPromises()

    expect(wrapper.text()).toContain('已选 1')
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
    expect(dialogButton(/^导入 \d+ 个节点$/)).toBeUndefined()
  })
})

/** 验证大规模节点文件夹下的虚拟挂载与状态表引用稳定性。 */
describe('几万点位的文件夹', () => {
  /** 验证展开两千节点文件夹时仅挂载可见窗口节点。 */
  it('展开 2000 点位文件夹只挂载可见窗口的节点', async () => {
    const wrapper = await render({
      [ROOT]: [branch('Large')],
      'ns=2;s=Large': Array.from({ length: 2000 }, (_, index) =>
        leaf(`Point${index}`),
      ),
    })

    await click(chevron(wrapper))

    expect(wrapper.findAllComponents(BrowseTreeNode).length).toBeLessThan(100)
    expect(wrapper.text()).toContain('ns=2;s=Point0')
    expect(wrapper.text()).not.toContain('ns=2;s=Point1999')
  })

  /** 验证单次勾选保持状态表引用稳定并正确更新选中态。 */
  it('⚠ 勾一下不许换掉那张勾选态表：换一张就是让树上每个节点都重渲染一遍', async () => {
    const wrapper = await render({ [ROOT]: [leaf('Temp'), leaf('Flow')] })
    const first = wrapper.findComponent(BrowseTreeNode)
    const before: unknown = first.props('states')

    await check(box(wrapper, 'Temp'))

    expect(first.props('states')).toBe(before)
    expect(element(wrapper, 'Temp').checked).toBe(true)
  })
})

/** 验证树节点的层级缩进与占位对齐。 */
describe('层级', () => {
  /**
   * 定位指定节点名称对应的树行元素。
   * @param wrapper 浏览面板包装器
   * @param name 节点名称
   */
  function row(wrapper: VueWrapper, name: string): DOMWrapper<Element> {
    const found = wrapper
      .findAll('.tree-row')
      .find((one) => one.text().includes(`ns=2;s=${name}`))
    if (found === undefined) throw new Error(`找不到「${name}」那一行`)
    return found
  }

  /** 渲染并展开三层深度的测试树。 */
  async function deepTree(): Promise<VueWrapper> {
    const wrapper = await render({
      [ROOT]: [branch('Line1')],
      'ns=2;s=Line1': [branch('Sub'), leaf('Temp')],
      'ns=2;s=Sub': [leaf('Deep')],
    })
    await click(chevron(wrapper))
    await click(chevron(wrapper, 1))
    return wrapper
  }

  /** 验证各层级缩进引导格数量与节点深度一致。 */
  it('缩进格子数等于深度', async () => {
    const wrapper = await deepTree()

    /**
     * 读取指定节点的缩进引导格数量。
     * @param name 节点名称
     */
    const depthOf = (name: string): number =>
      row(wrapper, name).findAll('.tree-guide').length

    expect(depthOf('Line1')).toBe(0)
    expect(depthOf('Sub')).toBe(1)
    expect(depthOf('Temp')).toBe(1)
    expect(depthOf('Deep')).toBe(2)
  })

  /** 验证无箭头的叶子节点保留折叠占位格以对齐同级兄弟。 */
  it('⚠ 没有箭头的叶子也占一格折叠钮位：少一格，同一层的兄弟就对不齐', async () => {
    const wrapper = await deepTree()

    expect(row(wrapper, 'Sub').findAll('.tree-caret')).toHaveLength(1)
    expect(row(wrapper, 'Temp').findAll('.tree-caret')).toHaveLength(1)
  })
})
