/**
 * @fileoverview 公式库页面的行为契约测试，覆盖分类展示、权限控制、本地搜索、引用反查及停用、恢复、删除流程。
 */
import '@/testing/katexDom'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { DatasetFormulaDef, DatasetFormulaUsage } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'
import { DtConfirmHost, DtToastHost, useConfirm, useToast } from '@dt/ui'

import { BizError } from '@/api/client'
import * as formulas from '@/api/datasetFormulas'
import FormulaFormDialog from '@/pages/Dataset/Formulas/components/FormulaFormDialog.vue'
import FormulasPage from '@/pages/Dataset/Formulas/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/formulas', query: {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造库公式定义测试数据。
 * @param over 需要覆盖的公式定义字段
 */
function def(over: Partial<DatasetFormulaDef> = {}): DatasetFormulaDef {
  return {
    id: 'f1',
    code: '折标煤',
    name: '折标煤',
    category: 'energy',
    expression: '{电耗} * 0.1229',
    params: [],
    description: '按 GB/T 2589 等价值口径',
    is_builtin: true,
    is_enabled: true,
    signature: '@折标煤(电耗)',
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/**
 * 构造公式引用记录测试数据。
 * @param over 需要覆盖的引用记录字段
 */
function usage(over: Partial<DatasetFormulaUsage> = {}): DatasetFormulaUsage {
  return {
    table_id: 't1',
    table_code: 'energy',
    table_name: '能耗台账',
    column_id: 'c1',
    column_key: '标煤',
    column_name: '折标煤量',
    formula: '@折标煤({电耗})',
    is_direct: true,
    ...over,
  }
}

/**
 * 为当前会话写入指定权限集合的登录状态。
 * @param codes 赋予测试用户的权限码列表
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
  vi.spyOn(formulas, 'listDatasetFormulas').mockResolvedValue([def()])
  vi.spyOn(formulas, 'listDatasetFormulaUsages').mockResolvedValue([])
  vi.spyOn(formulas, 'updateDatasetFormula').mockResolvedValue({
    ...def(),
    usages: [],
  })
  vi.spyOn(formulas, 'restoreDatasetFormula').mockResolvedValue(def())
  vi.spyOn(formulas, 'deleteDatasetFormula').mockResolvedValue(undefined)
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/**
 * 以指定权限渲染公式库页面。
 * @param codes 测试用户持有的权限码列表
 */
async function render(codes: string[]) {
  signIn(codes)
  const wrapper = mount(FormulasPage)
  await flushPromises()
  return wrapper
}

/**
 * 以指定权限渲染公式库页面并挂载确认框与提示宿主。
 * @param codes 测试用户持有的权限码列表
 */
async function renderWithHosts(codes: string[]) {
  const wrapper = await render(codes)
  mount(DtConfirmHost)
  mount(DtToastHost)
  await flushPromises()
  return wrapper
}

/**
 * 判断页面内是否存在指定无障碍标签的操作按钮。
 * @param wrapper 页面组件包装器
 * @param label 目标按钮的 aria-label
 */
function hasAction(wrapper: VueWrapper, label: string): boolean {
  return wrapper.find(`button[aria-label="${label}"]`).exists()
}

/**
 * 点击页面内指定无障碍标签的操作按钮。
 * @param wrapper 页面组件包装器
 * @param label 目标按钮的 aria-label
 */
async function click(wrapper: VueWrapper, label: string): Promise<void> {
  await wrapper.find(`button[aria-label="${label}"]`).trigger('click')
  await flushPromises()
}

/**
 * 点击文档内文本完全匹配的按钮。
 * @param text 目标按钮的文本内容
 */
async function clickInConfirm(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === text,
  )
  button?.click()
  await flushPromises()
}

/**
 * 构造公式被占用冲突错误对象。
 * @param message 错误提示文案
 */
function inUse(message: string): BizError {
  return new BizError(ERROR_CODES.datasetFormulaInUse, message, 409, 'trace')
}

const MANAGE = ['formula:view', 'formula:manage'] // 具备公式管理能力的权限集合

/** 校验公式库主页面的展示、权限与搜索功能。 */
describe('公式库页', () => {
  /** 验证表格与卡片视图下名称和调用写法的换行与省略行为。 */
  it('表格内的名称和调用写法单行省略，切到卡片后仍可换行', async () => {
    const wrapper = await render(['formula:view'])
    expect(wrapper.get('td p').classes()).toContain('truncate')
    expect(wrapper.get('td .signature').classes()).toContain('truncate')
    await click(wrapper, '卡片视图')
    expect(wrapper.get('p[title="折标煤"]').classes()).toContain('text-wrap')
    expect(wrapper.get('.signature').classes()).not.toContain('truncate')
  })

  /** 验证列表行完整展示名称、调用写法、公式体与状态。 */
  it('一行说清名称、调用写法、公式体与状态', async () => {
    const wrapper = await render(['formula:view'])
    expect(wrapper.text()).toContain('折标煤')
    expect(wrapper.text()).toContain('@折标煤(电耗)')
    expect(wrapper.get('.dt-ledger-formula').attributes('title')).toBe(
      '{电耗} * 0.1229',
    )
    expect(wrapper.get('.dt-ledger-formula .katex-html').text()).toContain('×')
    expect(wrapper.text()).toContain('预设')
  })

  /** 验证公式列表按分类中文名分组展示。 */
  it('按分类分组，组标题是分类的中文名', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def(),
      def({ id: 'f2', code: '同比', name: '同比', category: 'trend' }),
    ])
    const wrapper = await render(['formula:view'])
    expect(wrapper.text()).toContain('能源')
    expect(wrapper.text()).toContain('趋势')
  })

  /** 验证未知分类原样展示且不隐藏对应公式。 */
  it('⚠ 认不出来的分类照原样显示，绝不把那条公式藏起来', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def({ category: '厂里自定的' }),
    ])
    const wrapper = await render(['formula:view'])
    expect(wrapper.text()).toContain('厂里自定的')
    expect(wrapper.text()).toContain('折标煤')
  })

  /** 验证停用状态的公式在列表中展示已停用标识。 */
  it('停用的那条在列表上就看得出来', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def({ is_enabled: false }),
    ])
    const wrapper = await render(['formula:view'])
    expect(wrapper.text()).toContain('已停用')
  })

  /** 验证页面顶部提示公式修改会影响引用它的台账列。 */
  it('页面顶上先把爆炸半径说清楚：改一条，所有引用它的列即刻跟着变', async () => {
    const wrapper = await render(['formula:view'])
    expect(wrapper.text()).toContain('修改公式会影响所有引用该公式的台账列')
  })

  /** 验证只读用户隐藏写入口、展示只读说明并保留查看引用入口。 */
  it('只读账号看不到写入口，但被告知原因；「引用」照旧看得到', async () => {
    const wrapper = await render(['formula:view'])
    expect(wrapper.text()).not.toContain('新建公式')
    expect(hasAction(wrapper, '编辑公式')).toBe(false)
    expect(hasAction(wrapper, '停用公式')).toBe(false)
    expect(wrapper.find('[data-test="perm-readonly"]').exists()).toBe(true)
    expect(hasAction(wrapper, '查看引用')).toBe(true)
  })

  /** 验证仅有台账管理权限时不开放公式写入口。 */
  it('⚠ dataset:manage 不蕴含 formula:manage：拿它进来照样没有写入口', async () => {
    const wrapper = await render(['formula:view', 'dataset:manage'])
    expect(wrapper.text()).not.toContain('新建公式')
    expect(hasAction(wrapper, '编辑公式')).toBe(false)
  })

  /** 验证拥有公式管理权限时展示新建及行内写入口。 */
  it('持 formula:manage 才出现新建与行内写入口', async () => {
    const wrapper = await render(MANAGE)
    expect(wrapper.text()).toContain('新建公式')
    expect(hasAction(wrapper, '编辑公式')).toBe(true)
    expect(hasAction(wrapper, '停用公式')).toBe(true)
  })

  /** 验证预设公式仅提供恢复出厂口径而不提供删除操作。 */
  it('⚠ 预设只给「恢复出厂口径」，没有删除——删掉之后没有恢复入口', async () => {
    const wrapper = await render(MANAGE)
    expect(hasAction(wrapper, '恢复出厂口径')).toBe(true)
    expect(hasAction(wrapper, '删除公式')).toBe(false)
  })

  /** 验证自建公式仅提供删除而不提供恢复出厂口径操作。 */
  it('自建的那条给删除，不给恢复', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def({ is_builtin: false }),
    ])
    const wrapper = await render(MANAGE)
    expect(hasAction(wrapper, '删除公式')).toBe(true)
    expect(hasAction(wrapper, '恢复出厂口径')).toBe(false)
  })

  /** 验证关键词搜索在前端本地过滤且不重复请求列表。 */
  it('搜索在本地筛，不再发一次请求', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def(),
      def({
        id: 'f2',
        code: '同比',
        name: '同比增长率',
        category: 'trend',
        description: '与上一周期同期相比',
        expression: 'PREV({本期}, 1)',
        signature: '@同比(本期)',
      }),
    ])
    const wrapper = await render(['formula:view'])
    const before = vi.mocked(formulas.listDatasetFormulas).mock.calls.length

    await wrapper.find('input[type="search"]').setValue('同比')
    await flushPromises()

    expect(wrapper.text()).toContain('同比增长率')
    expect(wrapper.text()).not.toContain('折标煤')
    expect(vi.mocked(formulas.listDatasetFormulas).mock.calls.length).toBe(
      before,
    )
  })

  /** 验证无匹配结果与列表为空时展示不同空态文案。 */
  it('搜不到与库是空的是两种空态，说的话不一样', async () => {
    const wrapper = await render(['formula:view'])
    await wrapper.find('input[type="search"]').setValue('查无此物')
    await flushPromises()
    expect(wrapper.text()).toContain('没有匹配的公式')

    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([])
    const empty = await render(['formula:view'])
    expect(empty.text()).toContain('暂无可用公式')
  })
})

/** 校验停用与启用公式的确认与冲突处理流程。 */
describe('停用', () => {
  /** 验证停用确认框提示引用表无法解析与录入风险。 */
  it('⚠ 先说清停用不是「藏起来」：引用它的表会连录入带重算一起报错', async () => {
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '停用公式')
    expect(document.body.textContent).toContain('无法解析')
    expect(document.body.textContent).toContain('录入')
  })

  /** 验证确认停用后才发起禁用请求。 */
  it('确认之后才发请求，且发的是 is_enabled=false', async () => {
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '停用公式')
    await clickInConfirm('停用')
    expect(formulas.updateDatasetFormula).toHaveBeenCalledWith('f1', {
      is_enabled: false,
    })
  })

  /** 验证取消停用时不发起修改请求。 */
  it('取消就什么都不发', async () => {
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '停用公式')
    await clickInConfirm('取消')
    expect(formulas.updateDatasetFormula).not.toHaveBeenCalled()
  })

  /** 验证停用被冲突拦截时展示受影响台账且不提供强制入口。 */
  it('⚠ 被 409 拦下时，后端点名的那几张台账留在页面上，且没有强制入口', async () => {
    vi.mocked(formulas.updateDatasetFormula).mockRejectedValue(
      inUse(
        '还有 2 个台账列在用这条公式（能耗台账、水耗台账），停用会让这些表的数据录入、导入与重算一起报错',
      ),
    )
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '停用公式')
    await clickInConfirm('停用')
    expect(wrapper.text()).toContain('能耗台账、水耗台账')
    expect(document.body.textContent).not.toContain('仍然停用')
  })

  /** 验证启用操作直接发起请求而无需二次确认。 */
  it('启用不问：它只会让更多东西算得出来', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def({ is_enabled: false }),
    ])
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '启用公式')
    expect(formulas.updateDatasetFormula).toHaveBeenCalledWith('f1', {
      is_enabled: true,
    })
  })
})

/** 校验预设公式恢复出厂口径流程。 */
describe('恢复出厂口径', () => {
  /** 验证恢复确认框明确启用状态保持不变。 */
  it('⚠ 确认框明写「启用开关不动」——恢复的是口径，不是开关', async () => {
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '恢复出厂口径')
    expect(document.body.textContent).toContain('启用状态保持不变')
  })

  /** 验证确认后调用恢复接口并提示相关列需重算。 */
  it('确认之后调恢复端点，且提示引用它的列要重算', async () => {
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '恢复出厂口径')
    await clickInConfirm('恢复')
    expect(formulas.restoreDatasetFormula).toHaveBeenCalledWith('f1')
    expect(document.body.textContent).toContain('请重算')
  })
})

/** 校验恢复出厂口径失败时的反馈。 */
describe('恢复出厂口径失败', () => {
  /** 验证非占用类错误仅做轻量提示而不保留拦截横幅。 */
  it('不是「还有人用」那一类的失败，就只报一句，不占着页面', async () => {
    vi.mocked(formulas.restoreDatasetFormula).mockRejectedValue(
      new Error('boom'),
    )
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '恢复出厂口径')
    await clickInConfirm('恢复')
    expect(document.body.textContent).toContain('请求失败')
    expect(wrapper.text()).not.toContain('知道了')
  })
})

/** 校验删除自建公式的确认、拦截与刷新流程。 */
describe('删除', () => {
  /** 验证删除确认框说明不支持强制删除。 */
  it('确认框说清后端会拦，且不给强制出口', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def({ is_builtin: false }),
    ])
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '删除公式')
    expect(document.body.textContent).toContain('不支持强制删除公式')
  })

  /** 验证删除被引用冲突拦截时在页面保留原因说明。 */
  it('⚠ 被 409 拦下时同样把原因留在页面上', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def({ is_builtin: false }),
    ])
    vi.mocked(formulas.deleteDatasetFormula).mockRejectedValue(
      inUse('删不了：库里的 @综合能耗 调用了它'),
    )
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '删除公式')
    await clickInConfirm('删除')
    expect(wrapper.text()).toContain('@综合能耗 调用了它')
  })

  /** 验证删除成功后重新加载公式列表。 */
  it('删成了就重新取一次数', async () => {
    vi.mocked(formulas.listDatasetFormulas).mockResolvedValue([
      def({ is_builtin: false }),
    ])
    const wrapper = await renderWithHosts(MANAGE)
    const before = vi.mocked(formulas.listDatasetFormulas).mock.calls.length
    await click(wrapper, '删除公式')
    await clickInConfirm('删除')
    expect(vi.mocked(formulas.listDatasetFormulas).mock.calls.length).toBe(
      before + 1,
    )
  })
})

/** 校验公式引用反查的按需查询与展示。 */
describe('引用反查', () => {
  /** 验证点击查看引用时才发起反查请求。 */
  it('点「引用」才去查——它是一次真实的重新解析，不是列表里现成的字段', async () => {
    const wrapper = await render(['formula:view'])
    expect(formulas.listDatasetFormulaUsages).not.toHaveBeenCalled()
    await click(wrapper, '查看引用')
    expect(formulas.listDatasetFormulaUsages).toHaveBeenCalledWith(
      'f1',
      expect.anything(),
    )
  })

  /** 验证展示引用明细并标记间接引用。 */
  it('列出台账、列名与那一列的公式，并标出「间接」', async () => {
    vi.mocked(formulas.listDatasetFormulaUsages).mockResolvedValue([
      usage(),
      usage({
        column_id: 'c2',
        column_name: '综合能耗',
        is_direct: false,
        formula: '@综合能耗({电耗})',
      }),
    ])
    const wrapper = await render(['formula:view'])
    await click(wrapper, '查看引用')
    expect(document.body.textContent).toContain('能耗台账')
    expect(document.body.textContent).toContain('折标煤量')
    expect(document.body.textContent).toContain('间接')
  })

  /** 验证无引用记录时展示无台账列引用的说明。 */
  it('没人引用时说的是「改它不影响任何数据」，不是一句「暂无数据」', async () => {
    const wrapper = await render(['formula:view'])
    await click(wrapper, '查看引用')
    expect(document.body.textContent).toContain('暂无台账列引用此公式')
  })
})

/** 校验公式表单弹窗与错误横幅的联动行为。 */
describe('弹窗联动', () => {
  /** 验证点击新建公式以空数据打开弹窗。 */
  it('点「新建公式」开的是一张空表单', async () => {
    const wrapper = await render(MANAGE)
    const create = [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === '新建公式',
    )
    create?.click()
    await flushPromises()
    expect(wrapper.findComponent(FormulaFormDialog).props('formula')).toBeNull()
  })

  /** 验证点击编辑公式传入对应公式记录。 */
  it('点「编辑」开的是被点的那一条', async () => {
    const wrapper = await render(MANAGE)
    await click(wrapper, '编辑公式')
    expect(
      wrapper.findComponent(FormulaFormDialog).props('formula'),
    ).toMatchObject({ id: 'f1' })
  })

  /** 验证保存成功后提示回执文案并刷新列表。 */
  it('保存成功后把弹窗给的那句回执报出来，并重新取一次数', async () => {
    const wrapper = await renderWithHosts(MANAGE)
    const before = vi.mocked(formulas.listDatasetFormulas).mock.calls.length
    wrapper
      .findComponent(FormulaFormDialog)
      .vm.$emit('saved', '库公式已更新。2 个台账列跟着它走')
    await flushPromises()
    expect(document.body.textContent).toContain('2 个台账列跟着它走')
    expect(vi.mocked(formulas.listDatasetFormulas).mock.calls.length).toBe(
      before + 1,
    )
  })

  /** 验证点击「知道了」可关闭冲突拦截横幅。 */
  it('「知道了」把拦截横幅收起来——它挡在列表上面', async () => {
    vi.mocked(formulas.updateDatasetFormula).mockRejectedValue(
      inUse('还有 2 个台账列在用这条公式（能耗台账）'),
    )
    const wrapper = await renderWithHosts(MANAGE)
    await click(wrapper, '停用公式')
    await clickInConfirm('停用')
    expect(wrapper.text()).toContain('还有 2 个台账列在用这条公式')
    const dismiss = wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '知道了')
    await dismiss?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('还有 2 个台账列在用这条公式')
  })
})

/** 校验引用反查弹窗的加载失败与关闭重置行为。 */
describe('引用反查的取数三态', () => {
  /** 验证反查失败时展示请求失败提示。 */
  it('取不到时说得出原因，而不是一片空白', async () => {
    vi.mocked(formulas.listDatasetFormulaUsages).mockRejectedValue(
      new Error('boom'),
    )
    const wrapper = await render(['formula:view'])
    await click(wrapper, '查看引用')
    expect(document.body.textContent).toContain('请求失败')
  })

  /** 验证关闭反查弹窗后清空其展示内容。 */
  it('关掉之后弹窗就不在了，再开一次是干净的', async () => {
    vi.mocked(formulas.listDatasetFormulaUsages).mockResolvedValue([usage()])
    const wrapper = await render(['formula:view'])
    await click(wrapper, '查看引用')
    expect(document.body.textContent).toContain('能耗台账')
    await clickInConfirm('关闭')
    expect(document.body.textContent).not.toContain('能耗台账')
  })
})
