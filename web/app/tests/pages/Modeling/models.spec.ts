/**
 * @fileoverview 模型库页：不可用要说出原因、孤儿绑定照实标出来、形参按位置
 * 对应特征列、换绑回执里的影响面要报给用户。
 */
import '@/testing/katexDom'
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  DatasetFormulaDef,
  ModelingBinding,
  ModelingVersion,
  ModelingVersionSummary,
} from '@dt/contracts'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as clipboard from '@/utils/clipboard'
import * as modeling from '@/api/modeling'
import * as formulas from '@/api/datasetFormulas'
import ModelsPage from '@/pages/Modeling/Models/index.vue'
import { impactText } from '@/pages/Modeling/Models/scripts/useBindingOps'
import { useAuthStore } from '@/stores/auth'

const STAMP = '2026-01-01T00:00:00.000Z'

/** 地址栏的查询串；带工作流筛选的那条用例会改它。 */
const query: Record<string, string> = {}
const replace = vi.fn()

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useRoute: () => ({ path: '/modeling/models', query }),
  RouterLink: { template: '<a><slot /></a>' },
}))

function version(
  over: Partial<ModelingVersionSummary> = {},
): ModelingVersionSummary {
  return {
    id: 'v1',
    pipeline_id: 'p1',
    run_id: 'r1',
    version: 3,
    name: '能耗回归',
    algo: 'linear',
    task: 'regression',
    is_servable: true,
    serving_channel: 'json',
    unservable_reason: null,
    feature_keys: ['temp', 'load'],
    target_key: 'power',
    created_by_name: '张三',
    created_at: STAMP,
    ...over,
  }
}

function binding(over: Partial<ModelingBinding> = {}): ModelingBinding {
  return {
    id: 'b1',
    fx_code: 'predict_power',
    model_version_id: 'v1',
    param_map: [
      { param: 'a', feature: 'temp' },
      { param: 'b', feature: 'load' },
    ],
    is_enabled: true,
    is_orphaned: false,
    created_by_name: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'u',
    permissions,
    role_permissions: permissions,
    direct_permissions: [],
    role: { name: 'r', description: '' },
  } as never
  auth.accessToken = 'token'
}

function stub(versions: ModelingVersionSummary[], bindings: ModelingBinding[]) {
  vi.spyOn(modeling, 'listModelingVersions').mockResolvedValue({
    items: versions,
    page: 1,
    size: 200,
    total: versions.length,
  })
  vi.spyOn(modeling, 'listModelingBindings').mockResolvedValue({
    items: bindings,
    page: 1,
    size: 200,
    total: bindings.length,
  })
}

function open() {
  return mount(ModelsPage, {
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  for (const key of Object.keys(query)) delete query[key]
  replace.mockReset()
})

enableAutoUnmount(afterEach)
afterEach(() => {
  vi.restoreAllMocks()
})

describe('模型库', () => {
  it('规则计算版本显示规则任务且不给绑定数值公式', async () => {
    stub([version({ task: 'rule_calculation', target_key: null })], [])
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('规则计算（无目标列）')
    const bind = wrapper
      .findAll('button')
      .find((button) => button.text() === '绑公式')
    expect(bind?.attributes('disabled')).toBeDefined()
  })

  async function pickMoreAction(
    wrapper: ReturnType<typeof open>,
    label: string,
    rowIndex = 0,
  ): Promise<void> {
    const trigger = wrapper.findAll('button[aria-label="模型更多操作"]')[
      rowIndex
    ]
    if (!trigger)
      throw new Error(`找不到第 ${rowIndex} 行的「模型更多操作」按钮`)
    await trigger.trigger('click')
    await flushPromises()
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((node) => node.textContent?.trim() === label)
    if (!item) throw new Error(`找不到菜单项：${label}`)
    item.click()
    await flushPromises()
  }

  it('发布权限允许改名并保存名称和说明', async () => {
    stub([version()], [])
    vi.spyOn(modeling, 'updateModelingVersion').mockResolvedValue({
      ...version(),
      signature: {},
      metrics: {},
      fingerprint: {},
      description: '原说明',
    })
    vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue({
      ...version(),
      signature: {},
      metrics: {},
      fingerprint: {},
      description: '原说明',
    })
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    const wrapper = open()
    await flushPromises()
    await pickMoreAction(wrapper, '改名')
    await wrapper
      .get('input[aria-label="模型名称"]')
      .setValue('设备能效评估模型')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '保存名称')
      ?.trigger('click')
    await flushPromises()

    expect(modeling.updateModelingVersion).toHaveBeenCalledWith('v1', {
      name: '设备能效评估模型',
      description: '原说明',
    })
  })

  it('只读账号没有模型版本改名入口', async () => {
    stub([version()], [])
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = open()
    await flushPromises()
    expect(wrapper.find('button[aria-label="模型更多操作"]').exists()).toBe(
      false,
    )
  })

  it('快速切换改名对象时迟到的详情不会覆盖当前对象', async () => {
    const first = version({ id: 'v1', name: '设备异常检测模型' })
    const second = version({ id: 'v2', name: '能耗预测模型' })
    stub([first, second], [])
    let finishFirst: (value: ModelingVersion) => void = () => {}
    vi.spyOn(modeling, 'getModelingVersion').mockImplementation((id) =>
      id === 'v1'
        ? new Promise<ModelingVersion>((resolve) => {
            finishFirst = resolve
          })
        : Promise.resolve({
            ...second,
            signature: {},
            metrics: {},
            fingerprint: {},
            description: null,
          }),
    )
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    const wrapper = open()
    await flushPromises()
    await pickMoreAction(wrapper, '改名', 0)
    await pickMoreAction(wrapper, '改名', 1)
    finishFirst({
      ...first,
      signature: {},
      metrics: {},
      fingerprint: {},
      description: null,
    })
    await flushPromises()

    expect(
      wrapper.get<HTMLInputElement>('input[aria-label="模型名称"]').element
        .value,
    ).toBe('能耗预测模型')
  })

  it('空名称不可提交，取消改名不写入', async () => {
    stub([version()], [])
    vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue({
      ...version(),
      signature: {},
      metrics: {},
      fingerprint: {},
      description: null,
    })
    const update = vi.spyOn(modeling, 'updateModelingVersion')
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])
    const wrapper = open()
    await flushPromises()
    await pickMoreAction(wrapper, '改名')
    await wrapper.get('input[aria-label="模型名称"]').setValue('')
    expect(
      wrapper
        .findAll('button')
        .find((button) => button.text() === '保存名称')
        ?.attributes('disabled'),
    ).toBeDefined()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '取消')
      ?.trigger('click')
    expect(update).not.toHaveBeenCalled()
  })
  it('有数据的列表显示分页器，空绑定列表自动隐藏空分页区', async () => {
    stub([version()], [])
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = open()
    await flushPromises()

    const pagers = wrapper.findAll('nav[aria-label="分页"]')
    expect(pagers).toHaveLength(1)
    expect(pagers[0]?.text()).toContain('共 1 条')
  })

  it.each([
    ['模型版本', 'listModelingVersions', 'listModelingBindings'],
    ['公式绑定', 'listModelingBindings', 'listModelingVersions'],
  ] as const)('%s 的翻页只更新自己的列表', async (title, target, other) => {
    stub([version()], [binding()])
    vi.mocked(modeling.listModelingVersions).mockResolvedValue({
      items: [version()],
      page: 1,
      size: 200,
      total: 400,
    })
    vi.mocked(modeling.listModelingBindings).mockResolvedValue({
      items: [binding()],
      page: 1,
      size: 200,
      total: 400,
    })
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = open()
    await flushPromises()
    await wrapper
      .findAll('[aria-label="模型分区"] button')
      .find((item) => item.text() === title)
      ?.trigger('click')
    const block = wrapper
      .findAll<HTMLElement>('.dt-ml-models__block')
      .find((item) => item.element.style.display !== 'none')
    const next = block
      ?.findAll('button')
      .find((item) => item.text() === '下一页')
    expect(next).toBeDefined()
    vi.mocked(modeling[target]).mockClear()
    vi.mocked(modeling[other]).mockClear()
    await next?.trigger('click')
    await flushPromises()

    if (target === 'listModelingVersions') {
      expect(modeling[target]).toHaveBeenCalledWith(
        { page: 2, size: 20, q: '', pipelineId: undefined },
        expect.any(AbortSignal),
      )
    } else {
      expect(modeling[target]).toHaveBeenCalledWith(
        { page: 2, size: 20, q: '' },
        expect.any(AbortSignal),
      )
    }
    expect(modeling[other]).not.toHaveBeenCalled()

    await block?.get('button[role="combobox"]').trigger('click')
    await wrapper
      .findAll('[role="option"]')
      .find((item) => item.text() === '50 条/页')
      ?.trigger('click')
    await flushPromises()

    if (target === 'listModelingVersions') {
      expect(modeling[target]).toHaveBeenLastCalledWith(
        { page: 1, size: 50, q: '', pipelineId: undefined },
        expect.any(AbortSignal),
      )
    } else {
      expect(modeling[target]).toHaveBeenLastCalledWith(
        { page: 1, size: 50, q: '' },
        expect.any(AbortSignal),
      )
    }
    expect(modeling[other]).not.toHaveBeenCalled()
  })

  it.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])('按版本冻结信息显示历史 UTC 提示（%s）', async (flag, visible) => {
    stub([version()], [])
    signIn([PERMISSION_CODES.modelingView])
    vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue({
      ...version(),
      metrics: {},
      fingerprint: {},
      signature: {},
      description: null,
      ...(flag === undefined ? {} : { has_legacy_utc_time_features: flag }),
    })
    const wrapper = open()
    await flushPromises()
    await wrapper.get('button[aria-label="详情"]').trigger('click')
    await flushPromises()
    expect(wrapper.text().includes('按 UTC 计算时间特征')).toBe(visible)
    expect(wrapper.text().includes('重新训练并发布新版本')).toBe(visible)
  })

  it('不可用的版本要说出原因，不是只标一个「不可用」', async () => {
    stub(
      [
        version({
          is_servable: false,
          unservable_reason: '训练用的特征列 temp 已经不在台账里了',
        }),
      ],
      [],
    )
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('不在台账里')
  })

  it('公式条目被删掉的绑定照实标成孤儿', async () => {
    stub([version()], [binding({ is_orphaned: true })])
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('公式已删')
  })

  it('绑定表里显示的是版本名而不是一串 id', async () => {
    stub([version()], [binding()])
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('能耗回归 v3')
    expect(wrapper.text()).not.toContain('v1")')
  })

  it('形参按位置对应特征列，界面上写出这层关系', async () => {
    stub([version()], [binding()])
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).toContain('1→temp')
    expect(wrapper.text()).toContain('2→load')
  })

  it('没有发布码时启停开关换成只读标签', async () => {
    stub([version()], [binding()])
    signIn([PERMISSION_CODES.modelingView])

    const wrapper = open()
    await flushPromises()

    expect(wrapper.find('button[role="switch"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('启用')
  })

  it('不可用的版本不给绑', async () => {
    stub(
      [version({ is_servable: false, unservable_reason: '还没训练出来' })],
      [],
    )
    signIn([PERMISSION_CODES.modelingView, PERMISSION_CODES.modelingPublish])

    const wrapper = open()
    await flushPromises()

    const bind = wrapper.findAll('button').find((b) => b.text() === '绑公式')
    expect(bind?.attributes('disabled')).toBeDefined()
  })
})

describe('换绑回执里的影响面', () => {
  it('有引用时把台账列一条条说清楚', () => {
    const text = impactText({
      ...binding(),
      usages: [
        { table_code: 'energy_log', column_key: 'pred' },
        { table_code: 'plant', column_key: 'guess' },
      ],
    })

    expect(text).toContain('energy_log.pred')
    expect(text).toContain('plant.guess')
    expect(text).toContain('回填')
  })

  it('一条引用都没有时也明说，不给一句空话', () => {
    const text = impactText({ ...binding(), usages: [] })

    expect(text).toContain('暂无台账列引用')
  })
})

describe('绑公式弹窗', () => {
  /** 带入口契约的版本详情：入口两列，独热之后的特征列有三列。 */
  function detailed(): ModelingVersion {
    return {
      ...version({ feature_keys: ['temp', 'shift=day', 'shift=night'] }),
      signature: {
        format_version: '2.0',
        inputs: [
          {
            key: 'temp',
            label: '温度',
            unit: '',
            dtype: 'float',
            is_required: true,
            default_on_missing: null,
            training_stats: {},
          },
          {
            key: 'shift',
            label: '班次',
            unit: '',
            dtype: 'str',
            is_required: true,
            default_on_missing: null,
            training_stats: {},
          },
        ],
        derived: [],
        output: {
          key: 'power',
          label: '功率',
          unit: '',
          dtype: 'float',
          task: 'regression',
        },
      },
      metrics: {},
      fingerprint: {},
      description: null,
    }
  }

  async function openBind(canReadFormula = false) {
    stub([version({ feature_keys: ['temp', 'shift=day', 'shift=night'] })], [])
    vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue(detailed())
    signIn([
      PERMISSION_CODES.modelingView,
      PERMISSION_CODES.modelingPublish,
      ...(canReadFormula ? [PERMISSION_CODES.formulaView] : []),
    ])
    const wrapper = open()
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '绑公式')
      ?.trigger('click')
    await flushPromises()
    return wrapper
  }

  it('形参按入口契约逐位列出，不是特征工程之后的列', async () => {
    const wrapper = await openBind()

    const items = wrapper
      .findAll('.dt-ml-bind__params li')
      .map((li) => li.text())
    expect(items).toEqual([
      '第 1 个参数 → 温度（temp）',
      '第 2 个参数 → 班次（shift）',
    ])
  })

  it('绑定失败时弹窗不关，填好的编码还在', async () => {
    const wrapper = await openBind()
    vi.spyOn(modeling, 'createModelingBinding').mockRejectedValue(
      new Error('公式库里没有这条条目'),
    )
    await wrapper.get('.dt-modal input').setValue('predict_power')
    expect(wrapper.get('.dt-predict-formula .katex-html').text()).toContain(
      'predict_power',
    )
    await wrapper
      .findAll('button')
      .find((b) => b.text() === '绑定')
      ?.trigger('click')
    await flushPromises()

    expect(wrapper.find('.dt-ml-bind__params').exists()).toBe(true)
    expect(wrapper.get<HTMLInputElement>('.dt-modal input').element.value).toBe(
      'predict_power',
    )
  })

  function mockFormula() {
    const formula: DatasetFormulaDef = {
      id: 'f1',
      code: 'predict_power',
      name: '生产功率预测',
      category: 'energy',
      expression: "PREDICT('predict_power', {进气温度}, {运行班次})",
      params: ['进气温度', '运行班次'].map((name) => ({
        name,
        kind: 'column',
        label: '',
        hint: '',
        default: null,
      })),
      is_builtin: false,
      is_enabled: true,
      description: null,
      signature: '@predict_power(进气温度, 运行班次)',
      created_at: STAMP,
      updated_at: STAMP,
    }
    vi.spyOn(formulas, 'listDatasetFormulas').mockResolvedValue([formula])
  }

  async function pickFormula(searchText: string) {
    document
      .querySelector<HTMLButtonElement>('button[aria-label="选择已有公式"]')
      ?.click()
    await flushPromises()
    const search = document.querySelector<HTMLInputElement>(
      'input[placeholder="搜索公式名称或编码"]',
    )
    expect(search).not.toBeNull()
    if (!search) return
    search.value = searchText
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role=option]'),
    ].find((node) => node.textContent?.includes('生产功率预测'))
    expect(option).toBeDefined()
    option?.click()
    await flushPromises()
  }

  it.each(['重复列', '含 空格'])(
    '注册预览形参不合法或重名时回退入口键 %s',
    async (label) => {
      stub([version()], [])
      const item = detailed()
      for (const input of item.signature.inputs) input.label = label
      vi.spyOn(modeling, 'getModelingVersion').mockResolvedValue(item)
      signIn([
        PERMISSION_CODES.modelingView,
        PERMISSION_CODES.modelingPublish,
        PERMISSION_CODES.datasetManage,
      ])
      const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
      const wrapper = open()
      await flushPromises()
      await wrapper.get('button[aria-label="详情"]').trigger('click')
      await flushPromises()
      await wrapper.get('[aria-label="复制台账公式"]').trigger('click')
      expect(copy).toHaveBeenCalledWith(
        expect.stringContaining('{temp}, {shift}'),
      )
    },
  )

  it('复制已选台账公式保留列形参花括号', async () => {
    mockFormula()
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
    const wrapper = await openBind(true)
    await pickFormula('predict_power')
    await wrapper.get('[aria-label="复制台账公式"]').trigger('click')
    expect(copy).toHaveBeenCalledWith(
      "PREDICT('predict_power', {进气温度}, {运行班次})",
    )
  })

  it('可按编码选已有公式，首次绑定成功后根据绑定回执关闭弹窗', async () => {
    mockFormula()
    const wrapper = await openBind(true)
    const create = vi
      .spyOn(modeling, 'createModelingBinding')
      .mockResolvedValue(binding())
    await pickFormula('predict_power')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === '绑定')
      ?.trigger('click')
    await flushPromises()

    expect(create).toHaveBeenCalledWith({
      fx_code: 'predict_power',
      model_version_id: 'v1',
    })
    expect(wrapper.find('.dt-ml-bind__params').exists()).toBe(false)
  })

  it('可按名称选已有公式，确认旧映射变化后更新原绑定', async () => {
    mockFormula()
    const wrapper = await openBind(true)
    const existing = binding({
      model_version_id: 'v-old',
      param_map: [
        { param: '进气温度', feature: 'inlet' },
        { param: '运行班次', feature: 'period' },
      ],
    })
    vi.spyOn(modeling, 'listModelingBindings').mockResolvedValue({
      items: [existing],
      page: 1,
      size: 20,
      total: 1,
    })
    const create = vi.spyOn(modeling, 'createModelingBinding')
    const update = vi
      .spyOn(modeling, 'updateModelingBinding')
      .mockResolvedValue({
        ...existing,
        model_version_id: 'v1',
        usages: [],
      })
    await pickFormula('生产功率')
    expect(wrapper.text()).toContain('进气温度')
    expect(wrapper.text()).toContain('inlet')
    const submit = wrapper
      .findAll('button')
      .find((button) => button.text() === '确认换版')
    expect(submit?.attributes('disabled')).toBeDefined()
    await wrapper
      .get('input[type=checkbox][aria-label="确认新的形参与入口列对应关系"]')
      .setValue(true)
    await submit?.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('b1', {
      model_version_id: 'v1',
      is_remap_confirmed: true,
    })
    expect(create).not.toHaveBeenCalled()
  })
})

describe('从画布带着工作流筛选进来', () => {
  it('摆出筛选并能一键清掉', async () => {
    query['pipeline_id'] = 'p1'
    stub([version()], [])
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = open()
    await flushPromises()

    const chip = wrapper
      .findAll('button')
      .find((b) => b.text() === '仅当前工作流')
    expect(chip).toBeDefined()
    await chip?.trigger('click')

    expect(replace).toHaveBeenCalledWith({ query: {} })
    expect(wrapper.text()).toContain('公式绑定不按工作流筛选')
  })

  it('没有筛选时不摆', async () => {
    stub([version()], [])
    signIn([PERMISSION_CODES.modelingView])
    const wrapper = open()
    await flushPromises()

    expect(wrapper.text()).not.toContain('仅当前工作流')
  })
})
