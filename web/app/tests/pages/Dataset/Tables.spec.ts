/**
 * @fileoverview 台账列表的导航、权限、筛选、删除和运行开关展示契约。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetTableSummary, RuntimeParamItem } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'

import {
  DtConfirmHost,
  DtPagination,
  DtToastHost,
  useConfirm,
  useToast,
} from '@dt/ui'

import { BizError } from '@/api/client'
import * as dataset from '@/api/dataset'
import * as runtimeApi from '@/api/runtimeParams'
import TableFormDialog from '@/pages/Dataset/Tables/components/TableFormDialog.vue'
import TablesPage from '@/pages/Dataset/Tables/index.vue'
import { useAuthStore } from '@/stores/auth'

const routerMock = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))

vi.mock('vue-router', () => ({
  useRouter: () => routerMock,
  useRoute: () => ({ path: '/datasets', query: {} }),
  RouterLink: {
    props: { to: { type: String, required: true } },
    template: '<a :href="to"><slot /></a>',
  },
}))

/**
 * 构造测试用台账摘要对象。
 * @param over 需要覆盖的摘要字段
 */
function table(over: Partial<DatasetTableSummary> = {}): DatasetTableSummary {
  return {
    id: 't1',
    code: 'energy_log',
    name: '一号机组能耗台账',
    description: '每小时一行，供能耗看板取数',
    collect_mode: 'aggregate',
    collect_interval_ms: 3_600_000,
    retention_days: null,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 6,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 写入指定权限集合的登录态用户信息。
 * @param codes 授予的权限码列表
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

/**
 * 包装台账列表分页响应。
 * @param items 当前页台账列表
 * @param total 总记录数
 */
function pageOf(items: DatasetTableSummary[], total = items.length) {
  return { items, page: 1, size: 200, total }
}

/**
 * 构造测试用运行参数开关条目。
 * @param key 参数键名
 * @param value 开关当前值
 */
function paramSwitch(key: string, value: boolean): RuntimeParamItem {
  return {
    section: 'dataset',
    key,
    envName: `PLATFORM_${key.toUpperCase()}`,
    writeCode: 'dataset:manage',
    label: key,
    hint: '',
    kind: 'switch',
    unit: '',
    step: 1,
    minimum: 0,
    maximum: 1,
    tier: 'instant',
    danger: key === 'dataset_enabled' ? 'off' : 'on',
    value,
    defaultValue: false,
    overridden: value,
    updatedBy: null,
    updatedAt: null,
    previousValue: null,
  }
}

/**
 * 构造采集与清理两个总开关的参数列表。
 * @param collect 采集总开关状态
 * @param retention 清理总开关状态
 */
function switches(collect: boolean, retention = false): RuntimeParamItem[] {
  return [
    paramSwitch('dataset_enabled', collect),
    paramSwitch('dataset_retention_enabled', retention),
  ]
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  routerMock.push.mockClear()
  vi.spyOn(dataset, 'listDatasetTables').mockResolvedValue(pageOf([table()]))
  vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue(switches(false))
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/**
 * 以指定权限挂载台账列表页并等待异步初始化完成。
 * @param codes 授予的权限码列表
 */
async function render(codes: string[]) {
  signIn(codes)
  const wrapper = mount(TablesPage)
  await flushPromises()
  return wrapper
}

/**
 * 以指定权限挂载台账列表页及全局确认与提示宿主。
 * @param codes 授予的权限码列表
 */
async function renderWithHosts(codes: string[]) {
  const wrapper = await render(codes)
  mount(DtConfirmHost)
  mount(DtToastHost)
  await flushPromises()
  return wrapper
}

/**
 * 点击确认弹窗中文本完全匹配的按钮。
 * @param text 目标按钮文本
 */
async function clickInConfirm(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === text,
  )
  button?.click()
  await flushPromises()
}

/**
 * 构造台账非空冲突业务错误。
 * @param rows 剩余数据行数
 */
function notEmpty(rows: number): BizError {
  return new BizError(
    ERROR_CODES.datasetTableNotEmpty,
    `这张台账下还有 ${rows} 行数据`,
    409,
    'trace',
  )
}

/** 验证台账列表的基础字段展示、导航链接、权限控制与搜索过滤。 */
describe('台账列表页', () => {
  /** 验证台账行同时展示名称、编码、取数方式、列数与保留期。 */
  it('一行里同时给出名称、编码、取数方式、列数与保留期', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('一号机组能耗台账')
    expect(wrapper.text()).toContain('energy_log')
    expect(wrapper.text()).toContain('自动采集 · 每 1 小时')
    expect(wrapper.text()).toContain('6')
    expect(wrapper.text()).toContain('永久')
  })

  /** 验证台账名称链接指向对应的详情页路径。 */
  it('台账名就是进详情的链接——不进详情配不了列，也配不了公式', async () => {
    const wrapper = await render(['dataset:view'])
    const link = wrapper
      .findAll('a')
      .find((node) => node.text() === '一号机组能耗台账')
    expect(link?.attributes('href')).toBe('/datasets/t1')
  })

  /** 验证行尾详情入口在只读权限下仍可点击跳转。 */
  it('行尾另留一枚入口，且只读账号照样点得进去', async () => {
    const wrapper = await render(['dataset:view'])
    const entry = wrapper.find('[aria-label="配置列与查看数据"]')
    expect(entry.exists()).toBe(true)
    expect(entry.attributes('href')).toBe('/datasets/t1')
  })

  /** 验证空列台账显示未配列提示并链接至列配置页面。 */
  it('⚠ 一列都没有的台账标成「未配列」，那三个字直接去列配置', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table({ column_count: 0 })]),
    )
    const wrapper = await render(['dataset:view'])
    const link = wrapper.findAll('a').find((node) => node.text() === '未配列')
    expect(link?.attributes('href')).toBe('/datasets/t1/columns')
  })

  /** 验证已配置列的台账不展示未配列提示。 */
  it('配好了列就只报数目，不再多摆一句提示', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).not.toContain('未配列')
  })

  /** 验证人工录入台账不展示采集周期文本。 */
  it('人工录入的台账不显示采集周期——它根本不按周期采', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table({ collect_mode: 'manual' })]),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('人工录入')
    expect(wrapper.text()).not.toContain('每 1 小时')
  })

  /** 验证停用状态的台账在列表中清晰标注。 */
  it('停用的台账在列表上就看得出来', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table({ is_enabled: false })]),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('停用')
  })

  /** 验证只读账号隐藏全部写操作入口并展示只读说明。 */
  it('只读账号看不到任何写入口，但被告知原因', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).not.toContain('新建台账')
    expect(wrapper.find('[aria-label="编辑台账"]').exists()).toBe(false)
    expect(wrapper.find('[aria-label="删除台账"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="perm-readonly"]').exists()).toBe(true)
  })

  /** 验证拥有管理权限时展示新建及行内编辑删除入口且不展示只读标记。 */
  it('持 dataset:manage 才出现新建与行内操作', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    expect(wrapper.text()).toContain('新建台账')
    expect(wrapper.find('[aria-label="编辑台账"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="删除台账"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-test="perm-readonly"]')).toHaveLength(0)
  })

  /** 验证关键词搜索在本地执行且不触发额外列表请求。 */
  it('搜索在本地筛，不再发一次请求', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table(), table({ id: 't2', code: 'gas', name: '燃气台账' })]),
    )
    const wrapper = await render(['dataset:view'])
    const before = vi.mocked(dataset.listDatasetTables).mock.calls.length

    await wrapper.find('input[type="search"]').setValue('燃气')
    await flushPromises()

    expect(wrapper.text()).toContain('燃气台账')
    expect(wrapper.text()).not.toContain('一号机组能耗台账')
    expect(vi.mocked(dataset.listDatasetTables).mock.calls.length).toBe(before)
  })

  /** 验证本地搜索同时匹配台账编码。 */
  it('编码也在搜索范围内：大屏绑定键里露出来的是它，不是名称', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table(), table({ id: 't2', code: 'gas', name: '燃气台账' })]),
    )
    const wrapper = await render(['dataset:view'])
    await wrapper.find('input[type="search"]').setValue('energy_log')
    await flushPromises()
    expect(wrapper.text()).toContain('一号机组能耗台账')
    expect(wrapper.text()).not.toContain('燃气台账')
  })

  /** 验证列表未加载全量与采集开关关闭警告可在顶栏面板中同时查看。 */
  it('未取全与采集开关关闭同时出现时都能在顶栏查看', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table()], 205),
    )
    const wrapper = await render(['dataset:view'])
    await wrapper.get('[aria-label="查看本页警告，共 2 条"]').trigger('click')
    const panel = document.querySelector(
      '[role="dialog"][aria-label="本页警告"]',
    )
    expect(panel?.textContent).toContain('有 204 张台账未加载')
    expect(panel?.textContent).toContain('台账采集总开关当前是关的')
    expect(wrapper.get('main').text()).not.toContain('没取回来')
  })

  /** 验证列表全量加载后不显示未加载完整提示。 */
  it('取全了就不摆那句提示', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).not.toContain('没取回来')
  })
})

/** 验证采集与清理运行开关在列表页的状态展示、加载态与错误处理。 */
describe('两个总开关的实话', () => {
  /** 验证采集开关关闭时对自动采集台账展示未生效标识与顶部提示。 */
  it('⚠ 采集总开关关着时，自动采集的台账标「未生效」并在页顶说清后果', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('未生效')
    expect(wrapper.text()).toContain('台账采集总开关当前是关的')
  })

  /** 验证采集开关开启后隐藏未生效标识与关闭警告。 */
  it('开关打开之后不许再说未生效——措辞跟着有效值走，不是写死的', async () => {
    vi.mocked(runtimeApi.listRuntimeParams).mockResolvedValue(switches(true))
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).not.toContain('未生效')
    expect(wrapper.text()).not.toContain('台账采集总开关当前是关的')
  })

  /** 验证人工录入台账不受采集总开关状态影响。 */
  it('人工录入的台账不受这个开关管，一句都不标', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table({ collect_mode: 'manual' })]),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).not.toContain('未生效')
    expect(wrapper.text()).not.toContain('台账采集总开关当前是关的')
  })

  /** 验证运行参数读取失败时展示未知状态与错误原因。 */
  it('运行参数取不到显示未知和原因，不能声称关闭或未清理', async () => {
    vi.mocked(runtimeApi.listRuntimeParams).mockRejectedValue(
      new Error('平台服务开小差'),
    )
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table({ retention_days: 90 })]),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('一号机组能耗台账')
    expect(wrapper.text()).toContain('采集状态未知')
    expect(wrapper.text()).toContain('清理状态未知')
    expect(wrapper.get('header').text()).toContain('平台服务开小差')
    expect(wrapper.get('main').text()).not.toContain('平台服务开小差')
    expect(wrapper.text()).not.toContain('未生效')
    expect(wrapper.text()).not.toContain('未清理')
    expect(wrapper.text()).not.toContain('台账采集总开关当前是关的')
  })

  /** 验证读取失败无错误信息时显示兜底文案与重试按钮。 */
  it.each([new Error(''), null])(
    '读取错误没有说明时提供重试提示',
    async (cause) => {
      vi.mocked(runtimeApi.listRuntimeParams).mockRejectedValue(cause)
      const wrapper = await render(['dataset:view'])
      expect(wrapper.text()).toContain('读取失败，请重试')
      expect(wrapper.get('[data-test="retry-dataset-switches"]').text()).toBe(
        '重试读取',
      )
    },
  )

  /** 验证运行开关读取期间展示加载状态而不误报关闭。 */
  it('读取期间显示正在读取，不能把未返回的开关显示成关闭', async () => {
    /** 默认占位的异步完成回调。 */
    let resolve: (rows: RuntimeParamItem[]) => void = () => undefined
    const pending = new Promise<RuntimeParamItem[]>((done) => {
      resolve = done
    })
    vi.mocked(runtimeApi.listRuntimeParams).mockReturnValue(pending)
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('正在读取运行开关状态')
    expect(wrapper.text()).not.toContain('未生效')
    expect(wrapper.text()).not.toContain('台账采集总开关当前是关的')
    resolve(switches(false))
    await flushPromises()
    expect(wrapper.text()).toContain('台账采集总开关当前是关的')
  })

  /** 验证部分开关缺失或类型异常时仅对应项保持未知状态。 */
  it('缺失或错误类型的开关保持未知，已读到的另一项保持真实值', async () => {
    const rows = switches(true, false).filter(
      (row) => row.key !== 'dataset_retention_enabled',
    )
    vi.mocked(runtimeApi.listRuntimeParams).mockResolvedValue(rows)
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table({ retention_days: 90 })]),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('清理状态未知')
    expect(wrapper.text()).not.toContain('采集状态未知')
    expect(wrapper.text()).not.toContain('未清理')

    vi.mocked(runtimeApi.listRuntimeParams).mockResolvedValue(
      switches(true, true).map((row) => ({ ...row, value: 0 })),
    )
    await wrapper.find('[data-test="retry-dataset-switches"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('采集状态未知')
    expect(wrapper.text()).not.toContain('未生效')
  })

  /** 验证重试读取成功后恢复真实开关状态并清除错误提示。 */
  it('失败后重试恢复服务端真实关闭状态，移除未知和错误提示', async () => {
    vi.mocked(runtimeApi.listRuntimeParams)
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValue(switches(false, false))
    const wrapper = await render(['dataset:view'])

    await wrapper.find('[data-test="retry-dataset-switches"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('台账采集总开关当前是关的')
    expect(wrapper.text()).not.toContain('网络错误')
    expect(wrapper.text()).not.toContain('采集状态未知')
  })

  /** 验证卸载列表页时中止尚未完成的运行开关请求。 */
  it('卸载页面中止在途开关读取', async () => {
    vi.mocked(runtimeApi.listRuntimeParams).mockReturnValue(
      new Promise<RuntimeParamItem[]>(() => undefined),
    )
    const wrapper = await render(['dataset:view'])
    const signal = vi.mocked(runtimeApi.listRuntimeParams).mock.calls[0]?.[1]

    expect(signal?.aborted).toBe(false)
    wrapper.unmount()
    expect(signal?.aborted).toBe(true)
  })

  /** 验证有限保留期台账随清理开关状态展示或隐藏未清理提示。 */
  it('保留期那一格在清理开关关着时补一句，开着就不补', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(
      pageOf([table({ retention_days: 90 })]),
    )
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('未清理')

    vi.mocked(runtimeApi.listRuntimeParams).mockResolvedValue(
      switches(false, true),
    )
    const opened = await render(['dataset:view'])
    expect(opened.text()).not.toContain('未清理')
  })

  /** 验证永久保留台账不显示未清理提示。 */
  it('永久保留的台账不提清理：它本来就没有过期的行', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('永久')
    expect(wrapper.text()).not.toContain('未清理')
  })

  /** 验证页面移除独立参数弹窗入口并引导至系统管理运行参数页。 */
  it('台账列表不再提供独立运行参数弹窗，告警文案引导至系统管理运行参数页', async () => {
    const wrapper = await render(['dataset:view'])
    expect(wrapper.find('[data-test="open-dataset-params"]').exists()).toBe(
      false,
    )
    expect(wrapper.text()).toContain('系统管理 → 运行参数')
  })
})

/** 验证删除台账时的两段式确认与异常提示流程。 */
describe('两段式删除', () => {
  /** 验证首次确认仅执行非强制删除并在完成后刷新列表。 */
  it('第一段只说会删掉列定义，且先不带 force 试一次', async () => {
    const remove = vi.spyOn(dataset, 'deleteDatasetTable').mockResolvedValue()
    const wrapper = await renderWithHosts(['dataset:view', 'dataset:manage'])
    await wrapper.find('[aria-label="删除台账"]').trigger('click')
    await flushPromises()

    expect(document.body.textContent).toContain('全部列定义')
    expect(remove).not.toHaveBeenCalled()

    await clickInConfirm('删除')
    expect(remove).toHaveBeenCalledWith('t1')
    expect(dataset.listDatasetTables).toHaveBeenCalledTimes(2)
  })

  /** 验证服务端返回非空冲突时弹窗展示行数并等待二次确认后强制删除。 */
  it('⚠ 后端回 409 时不算失败，而是把它给的行数原样问回去', async () => {
    const remove = vi
      .spyOn(dataset, 'deleteDatasetTable')
      .mockRejectedValueOnce(notEmpty(1240))
      .mockResolvedValueOnce()
    const wrapper = await renderWithHosts(['dataset:view', 'dataset:manage'])
    await wrapper.find('[aria-label="删除台账"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')

    expect(document.body.textContent).toContain('这张台账下还有 1240 行数据')
    expect(document.body.textContent).toContain('仍然删除')
    expect(remove).toHaveBeenCalledTimes(1)

    await clickInConfirm('仍然删除')
    expect(remove).toHaveBeenLastCalledWith('t1', true)
  })

  /** 验证冲突详情列出历史数据与公式引用并依据用户选择执行或取消强制删除。 */
  it.each([true, false])(
    '列出跨表公式与历史，按确认结果决定强制删除 %s',
    async (confirmed) => {
      const remove = vi
        .spyOn(dataset, 'deleteDatasetTable')
        .mockRejectedValueOnce(
          new BizError(41209, '有 1 列公式引用这张台账', 409, 'trace', [
            {
              field: 'records',
              code: 'table_not_empty',
              message: '共 9 行历史数据会被一并删除',
            },
            {
              field: 'columns[plant.total]',
              code: 'table_referenced',
              message: '全厂汇总的总产量将无法从这张台账取数',
            },
          ]),
        )
        .mockResolvedValueOnce()
      const wrapper = await renderWithHosts(['dataset:view', 'dataset:manage'])
      await wrapper.find('[aria-label="删除台账"]').trigger('click')
      await flushPromises()
      await clickInConfirm('删除')

      expect(document.body.textContent).toContain('共 9 行历史数据会被一并删除')
      expect(document.body.textContent).toContain('全厂汇总的总产量')
      expect(remove).toHaveBeenCalledTimes(1)
      await clickInConfirm(confirmed ? '仍然删除' : '取消')
      if (confirmed) expect(remove).toHaveBeenLastCalledWith('t1', true)
      else expect(remove).toHaveBeenCalledTimes(1)
    },
  )

  /** 验证二次确认取消时不发送强制删除请求。 */
  it('第二段点取消就到此为止，历史一行不动', async () => {
    const remove = vi
      .spyOn(dataset, 'deleteDatasetTable')
      .mockRejectedValue(notEmpty(9))
    const wrapper = await renderWithHosts(['dataset:view', 'dataset:manage'])
    await wrapper.find('[aria-label="删除台账"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')
    await clickInConfirm('取消')

    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).not.toHaveBeenCalledWith('t1', true)
  })

  /** 验证强制删除失败时提示错误原因且不显示删除成功反馈。 */
  it('确认之后连 force 那次也失败时，如实说一句，不假装删掉了', async () => {
    const remove = vi
      .spyOn(dataset, 'deleteDatasetTable')
      .mockRejectedValueOnce(notEmpty(3))
      .mockRejectedValueOnce(new BizError(50000, '服务端开小差', 500, 'trace'))
    const wrapper = await renderWithHosts(['dataset:view', 'dataset:manage'])
    await wrapper.find('[aria-label="删除台账"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')
    await clickInConfirm('仍然删除')

    expect(remove).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('服务端开小差')
    expect(document.body.textContent).not.toContain('台账已删除')
  })

  /** 验证首次确认取消时不发起任何删除请求。 */
  it('第一段点取消就什么都不做', async () => {
    const remove = vi.spyOn(dataset, 'deleteDatasetTable').mockResolvedValue()
    const wrapper = await renderWithHosts(['dataset:view', 'dataset:manage'])
    await wrapper.find('[aria-label="删除台账"]').trigger('click')
    await flushPromises()
    await clickInConfirm('取消')
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证非冲突错误直接展示失败提示而不进入二次确认。 */
  it('不是「还有数据」的失败照旧吐给用户，不会莫名其妙问第二遍', async () => {
    vi.spyOn(dataset, 'deleteDatasetTable').mockRejectedValue(
      new BizError(41201, '台账不存在', 404, 'trace'),
    )
    const wrapper = await renderWithHosts(['dataset:view', 'dataset:manage'])
    await wrapper.find('[aria-label="删除台账"]').trigger('click')
    await flushPromises()
    await clickInConfirm('删除')

    expect(document.body.textContent).toContain('台账不存在')
    expect(document.body.textContent).not.toContain('仍然删除')
  })
})

/** 验证无台账与筛选无结果两种空状态文案。 */
describe('两种空态', () => {
  /** 验证无数据时展示功能引导说明。 */
  it('一张都没有时给的是「这东西是干什么的」，不是一句「暂无数据」', async () => {
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(pageOf([]))
    const wrapper = await render(['dataset:view'])
    expect(wrapper.text()).toContain('暂无台账')
    expect(wrapper.text()).toContain('创建台账后，可配置人工录入')
  })

  /** 验证搜索无匹配结果时提示无匹配而不显示新建引导。 */
  it('⚠ 筛出来是空的时候不许再劝人建表：表早就建好了', async () => {
    const wrapper = await render(['dataset:view'])
    await wrapper.find('input[type="search"]').setValue('查无此表')
    await flushPromises()

    expect(wrapper.text()).toContain('没有匹配的台账')
    expect(wrapper.text()).not.toContain('创建台账后，可配置人工录入')
  })
})

/** 验证新建与编辑台账弹窗触发及保存后的后续行为。 */
describe('建表与改表', () => {
  /** 验证点击新建按钮打开空白表单弹窗。 */
  it('点新建打开空表单', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    const button = wrapper
      .findAll('button')
      .find((node) => node.text().includes('新建台账'))
    await button?.trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain('新建台账')
    expect(document.body.textContent).toContain(
      '在列配置中定义数据来源和计算规则',
    )
  })

  /** 验证新建保存成功后直接跳转至新台账的列配置页面。 */
  it('⚠ 建完直接进列配置：新表一列都没有，停在列表上等于让人再找一次入口', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    wrapper
      .findComponent(TableFormDialog)
      .vm.$emit('saved', '台账「新表」已创建', 'new-id')
    await flushPromises()
    expect(routerMock.push).toHaveBeenCalledWith('/datasets/new-id/columns')
  })

  /** 验证编辑保存成功后停留在列表页并重新拉取列表数据。 */
  it('改完不跳，就地重取——改个名字被扔进详情页是没道理的', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    wrapper.findComponent(TableFormDialog).vm.$emit('saved', '台账已更新', null)
    await flushPromises()
    expect(routerMock.push).not.toHaveBeenCalled()
    expect(dataset.listDatasetTables).toHaveBeenCalledTimes(2)
  })

  /** 验证点击编辑按钮打开弹窗并回填目标台账名称。 */
  it('点编辑打开的是这一张，名称已经铺好', async () => {
    const wrapper = await render(['dataset:view', 'dataset:manage'])
    await wrapper.find('[aria-label="编辑台账"]').trigger('click')
    await flushPromises()
    const first = document.querySelector<HTMLInputElement>('.dt-input__el')
    expect(first?.value).toBe('一号机组能耗台账')
  })
})

/** 验证台账列表的本地分页、搜索重置与每页条数切换。 */
describe('本地分页', () => {
  /** 验证翻页、关键词重置至首页及切换每页条数时的展示数量。 */
  it('默认每页 20 张，支持翻页、改每页条数与搜索自动回第一页', async () => {
    const rows = Array.from({ length: 25 }, (_unused, idx) =>
      table({
        id: `t-${idx + 1}`,
        code: `ds_${idx + 1}`,
        name: `台账 ${String(idx + 1).padStart(2, '0')}`,
      }),
    )
    vi.mocked(dataset.listDatasetTables).mockResolvedValue(pageOf(rows))
    const wrapper = await render(['dataset:view'])

    expect(wrapper.text()).toContain('共 25 张 · 本页 20 张')
    expect(wrapper.text()).toContain('台账 01')
    expect(wrapper.text()).not.toContain('台账 21')

    const nav = wrapper.get('nav[aria-label="分页"]')
    expect(nav.text()).toContain('第 1–20 条，共 25 条')
    const nextBtn = nav
      .findAll('button')
      .find((node) => node.text().includes('下一页'))
    await nextBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('台账 21')
    expect(wrapper.text()).toContain('共 25 张 · 本页 5 张')

    await wrapper.find('input[type="search"]').setValue('台账 01')
    await flushPromises()
    expect(wrapper.text()).toContain('台账 01')
    expect(wrapper.text()).toContain('共 1 张 · 本页 1 张')

    await wrapper.find('input[type="search"]').setValue('')
    await flushPromises()
    wrapper.getComponent(DtPagination).vm.$emit('update:size', 50)
    await flushPromises()
    expect(wrapper.text()).toContain('共 25 张 · 本页 25 张')
    expect(wrapper.text()).toContain('台账 25')
  })
})
