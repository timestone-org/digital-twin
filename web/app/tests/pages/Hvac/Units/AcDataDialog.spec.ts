/**
 * @fileoverview 空调数据与达标范围弹窗的绑定、限值校验、季节配置及竞态防护测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  AcDataBinding,
  AcCompliancePolicy,
  AcDataset,
  AcMetricLimit,
  AcSourceObject,
  AcUnit,
} from '@dt/contracts'
import { DtConfirmHost, useConfirm } from '@dt/ui'

import * as hvac from '@/api/hvac'
import AcDataDialog from '@/pages/Hvac/Units/components/AcDataDialog.vue'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试固定时间戳

/**
 * 构造测试用的空调达标策略数据。
 * @param non_winter 非冬季指标限值列表
 */
function policy(non_winter: AcMetricLimit[] = []): AcCompliancePolicy {
  return {
    non_winter,
    winter: [],
    winter_period: null,
    effective_season: 'non_winter',
    effective_at: STAMP,
    timezone: 'Asia/Shanghai',
  }
}

/**
 * 构造测试用的空调台账记录。
 * @param id 空调标识
 * @param serial 空调序号
 */
function acUnit(id = 'a1', serial = 'AC-A-101'): AcUnit {
  return {
    id,
    serial,
    name: '东侧机',
    room: { id: 'r1', name: '注塑房' },
    workshop: { id: 'w1', name: '东车间' },
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造测试用的数据集目录及指标定义。
 * @param key 数据集键名
 * @param name 数据集显示名称
 */
function catalog(key = 'raw_minute', name = '原始数据'): AcDataset {
  return {
    key,
    name,
    description: '逐分钟记录',
    metrics: [
      {
        key: 'workshop_temp_avg',
        name: '车间温度',
        unit: '℃',
        group: 'temperature',
        is_limitable: true,
        is_charted_by_default: true,
      },
      {
        key: 'workshop_humidity_avg',
        name: '车间湿度',
        unit: '%',
        group: 'humidity',
        is_limitable: true,
        is_charted_by_default: true,
      },
      {
        key: 'fresh_air_temp',
        name: '新风温度',
        unit: '℃',
        group: 'temperature',
        is_limitable: false,
        is_charted_by_default: false,
      },
    ],
  }
}

/**
 * 构造测试用的数据源对象条目。
 * @param name 对象名称
 * @param caption 对象补充说明
 */
function sourceObject(name: string, caption: string | null): AcSourceObject {
  return { name, caption, row_count_hint: 100 }
}

/**
 * 构造测试用的空调数据绑定记录。
 * @param source 数据源对象名称
 */
function binding(source = 'KTStartData_K01'): AcDataBinding {
  return {
    dataset: 'raw_minute',
    source_object: source,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/** 创建可手动控制的异步结果句柄，用于模拟异步响应乱序。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let settle: ((value: T) => void) | null = null
  const promise = new Promise<T>((done) => {
    settle = done
  })
  return { promise, resolve: (value) => settle?.(value) }
}

/**
 * 按可访问名称或关联标签文本查找表单控件。
 * @param text 标签文本前缀
 */
function controlByLabel(text: string): HTMLElement | null {
  const aria = [...document.querySelectorAll('[aria-label]')].find((node) =>
    node.getAttribute('aria-label')?.startsWith(text),
  )
  if (aria instanceof HTMLElement) return aria
  const label = [...document.querySelectorAll('label')].find((node) =>
    node.textContent?.trim().startsWith(text),
  )
  const id = label?.getAttribute('for')
  return id === null || id === undefined ? null : document.getElementById(id)
}

/**
 * 按标签文本查找输入框元素，未找到时抛出错误。
 * @param text 标签文本前缀
 */
function inputByLabel(text: string): HTMLInputElement {
  const found = controlByLabel(text)
  if (!(found instanceof HTMLInputElement)) {
    throw new Error(`找不到叫「${text}」的输入框`)
  }
  return found
}

/**
 * 向指定标签对应的输入框填入内容并触发更新。
 * @param label 标签文本前缀
 * @param value 要填入的文本值
 */
async function fill(label: string, value: string): Promise<void> {
  const field = inputByLabel(label)
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/**
 * 按按钮文字或可访问名称查找按钮，未找到时抛出错误。
 * @param name 按钮名称
 */
function buttonByName(name: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(
    (node) =>
      node.textContent?.trim() === name ||
      node.getAttribute('aria-label') === name,
  )
  if (found === undefined) throw new Error(`找不到叫「${name}」的按钮`)
  return found
}

/**
 * 点击指定名称的按钮并等待异步更新完成。
 * @param name 按钮名称
 */
async function click(name: string): Promise<void> {
  buttonByName(name).click()
  await flushPromises()
}

/**
 * 打开指定字段的下拉框并选中匹配标签的选项。
 * @param field 下拉字段的标签前缀
 * @param label 目标选项的显示文本
 */
async function pick(field: string, label: string): Promise<void> {
  controlByLabel(field)?.dispatchEvent(
    new MouseEvent('click', { bubbles: true }),
  )
  await flushPromises()
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/** 获取当前已展开下拉菜单中的全部选项文本。 */
function optionLabels(): string[] {
  return [...document.querySelectorAll('[role="option"]')].map(
    (node) => node.textContent?.trim() ?? '',
  )
}

beforeEach(() => {
  vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([catalog()])
  vi.spyOn(hvac, 'listAcDataBindings').mockResolvedValue([])
  vi.spyOn(hvac, 'getAcCompliancePolicy').mockResolvedValue(policy())
  vi.spyOn(hvac, 'listAcSourceObjects').mockResolvedValue([
    sourceObject('KTStartData_K01', '一号空调'),
    sourceObject('KTStartData_K02', null),
  ])
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载并打开指定空调的配置弹窗。
 * @param unit 要配置的空调记录
 */
async function open(unit: AcUnit = acUnit()) {
  const wrapper = mount(AcDataDialog, { props: { modelValue: true, unit } })
  await flushPromises()
  return wrapper
}

/** 未选中空调时的弹窗行为测试。 */
describe('还没选中空调时', () => {
  /** 验证未选中空调时不触发绑定与对象清单查询。 */
  it('不发任何请求——台账页在点开某一行之前 unit 就是 null', async () => {
    mount(AcDataDialog, { props: { modelValue: true, unit: null } })
    await flushPromises()
    expect(vi.mocked(hvac.listAcDataBindings)).not.toHaveBeenCalled()
    expect(vi.mocked(hvac.listAcSourceObjects)).not.toHaveBeenCalled()
  })
})

/** 数据源绑定相关行为测试。 */
describe('数据源绑定', () => {
  /** 验证下拉选项展示对象名称及次要说明。 */
  it('对象清单来自后端，caption 作为次要说明跟在名字后', async () => {
    await open()
    await pick('数据源对象', '')
    expect(optionLabels()).toEqual([
      'KTStartData_K01（一号空调）',
      'KTStartData_K02',
    ])
  })

  /** 验证对象清单按当前数据集范围获取。 */
  it('清单按数据集拉，不是全库对象', async () => {
    await open()
    expect(vi.mocked(hvac.listAcSourceObjects)).toHaveBeenCalledWith(
      'raw_minute',
    )
  })

  /** 验证打开弹窗时回显已绑定的数据源对象。 */
  it('已经绑过的对象打开即选中', async () => {
    vi.mocked(hvac.listAcDataBindings).mockResolvedValue([binding()])
    await open()
    expect(document.body.textContent).toContain('KTStartData_K01（一号空调）')
  })

  /** 验证保存绑定时携带空调、数据集与数据源对象。 */
  it('选定后保存走 PUT，数据集与对象名一起给', async () => {
    const put = vi
      .spyOn(hvac, 'putAcDataBinding')
      .mockResolvedValue(binding('KTStartData_K02'))
    await open()
    await pick('数据源对象', 'KTStartData_K02')
    await click('保存绑定')
    expect(put).toHaveBeenCalledWith('a1', 'raw_minute', 'KTStartData_K02')
  })

  /** 验证未选择数据源对象时禁止保存绑定。 */
  it('没选对象时保存按钮是禁的，点不出请求', async () => {
    const put = vi.spyOn(hvac, 'putAcDataBinding')
    await open()
    expect(buttonByName('保存绑定').disabled).toBe(true)
    await click('保存绑定')
    expect(put).not.toHaveBeenCalled()
  })

  /** 验证未绑定对象时不展示解除绑定操作。 */
  it('没绑过时不出「解除绑定」——那是个没有对象可解的动作', async () => {
    await open()
    expect(() => buttonByName('解除绑定')).toThrow()
  })

  /** 验证取消二次确认后不会解除已有绑定。 */
  it('解除绑定要先二次确认，点掉确认框就什么都不做', async () => {
    vi.mocked(hvac.listAcDataBindings).mockResolvedValue([binding()])
    const remove = vi.spyOn(hvac, 'deleteAcDataBinding')
    mount(DtConfirmHost)
    await open()
    await click('解除绑定')
    useConfirm().resolve(false)
    await flushPromises()
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证通过二次确认后执行解除绑定。 */
  it('确认后才真的解除', async () => {
    vi.mocked(hvac.listAcDataBindings).mockResolvedValue([binding()])
    const remove = vi
      .spyOn(hvac, 'deleteAcDataBinding')
      .mockResolvedValue(undefined)
    mount(DtConfirmHost)
    await open()
    await click('解除绑定')
    useConfirm().resolve(true)
    await flushPromises()
    expect(remove).toHaveBeenCalledWith('a1', 'raw_minute')
  })

  /** 验证对象清单加载失败时展示错误提示。 */
  it('对象清单取不回来时说出原因，而不是给一个空下拉', async () => {
    vi.mocked(hvac.listAcSourceObjects).mockRejectedValue(
      new Error('外库连不上'),
    )
    await open()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      '请求失败',
    )
  })
})

/** 数据源对象清单加载失败提示位置测试。 */
describe('对象清单取不回来的落点', () => {
  /** 查找数据源绑定分区容器。 */
  function bindingSection(): Element | null | undefined {
    return [...document.querySelectorAll('h3')]
      .find((node) => node.textContent?.trim() === '数据源绑定')
      ?.closest('section')
  }

  /** 验证清单加载失败在绑定分区就地提示并支持重试。 */
  it('⚠ 说在数据源对象那一格下并给重试，不挂到达标范围的保存键底下', async () => {
    vi.mocked(hvac.listAcSourceObjects)
      .mockRejectedValueOnce(new Error('外库连不上'))
      .mockResolvedValue([])
    await open()
    expect(bindingSection()?.textContent).toContain('请求失败')
    const retry = [
      ...(bindingSection()?.querySelectorAll('button') ?? []),
    ].find((node) => node.textContent?.trim() === '重试')
    retry?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(hvac.listAcSourceObjects).toHaveBeenCalledTimes(2)
    expect(bindingSection()?.textContent).not.toContain('请求失败')
  })

  /** 验证保存达标范围成功后底部不再残留对象清单错误。 */
  it('保存达标范围成功后，底部不再挂着对象清单那句失败', async () => {
    vi.mocked(hvac.listAcSourceObjects).mockRejectedValue(
      new Error('外库连不上'),
    )
    vi.spyOn(hvac, 'putAcCompliancePolicy').mockResolvedValue(policy())
    await open()
    await click('保存达标范围')
    const sections = [...document.querySelectorAll('section')]
    const tail = sections.at(-1)?.parentElement?.lastElementChild
    expect(tail?.textContent ?? '').not.toContain('请求失败')
  })
})

/** 达标范围表单与校验行为测试。 */
describe('达标范围', () => {
  /** 验证仅为可配置限值的指标渲染带单位的输入框。 */
  it('只给 is_limitable 的指标出输入框，量纲写在标签上', async () => {
    await open()
    expect(inputByLabel('非冬季车间温度下限（℃）')).toBeDefined()
    expect(inputByLabel('非冬季车间湿度上限（%）')).toBeDefined()
    expect(controlByLabel('新风温度下限')).toBeNull()
  })

  /** 验证可见标签精简展示上下限且保留完整可访问名称。 */
  it('指标名一行只说一次，两个框的可见标签就是「下限 / 上限」', async () => {
    await open()
    const visible = [...document.querySelectorAll('label')].map((node) =>
      node.textContent?.trim(),
    )
    expect(visible).toContain('下限')
    expect(visible).toContain('上限')
    expect(visible).not.toContain('非冬季车间温度下限（℃）')
    expect(inputByLabel('非冬季车间温度下限（℃）')).toBeDefined()
    expect(inputByLabel('非冬季车间湿度下限（%）')).toBeDefined()
  })

  /** 验证温湿度范围填反时展示提醒。 */
  it('温湿度填反时给出提醒——上下限校验对这种错完全无能为力', async () => {
    await open()
    await fill('非冬季车间温度上限（℃）', '53')
    await fill('非冬季车间湿度下限（%）', '27')
    expect(document.body.textContent).toContain('填反')
  })

  /** 验证非常识范围提醒不阻止用户保存。 */
  it('提醒只是提醒，不拦保存——范围终究是用户自己定的', async () => {
    const put = vi
      .spyOn(hvac, 'putAcCompliancePolicy')
      .mockResolvedValue(policy())
    await open()
    await fill('非冬季车间温度上限（℃）', '53')
    await click('保存达标范围')
    expect(put).toHaveBeenCalled()
  })

  /** 验证温湿度填写合理时不展示提醒。 */
  it('填对时一句提醒都不出', async () => {
    await open()
    await fill('非冬季车间温度下限（℃）', '23')
    await fill('非冬季车间温度上限（℃）', '27')
    await fill('非冬季车间湿度下限（%）', '53')
    await fill('非冬季车间湿度上限（%）', '63')
    expect(document.body.textContent).not.toContain('填反')
  })

  /** 验证打开弹窗时回显已保存的达标范围。 */
  it('打开即铺好已存的取值', async () => {
    const saved: AcMetricLimit[] = [
      { metric: 'workshop_temp_avg', lower_limit: '20.15', upper_limit: '24' },
    ]
    vi.mocked(hvac.getAcCompliancePolicy).mockResolvedValue(policy(saved))
    await open()
    expect(inputByLabel('非冬季车间温度下限（℃）').value).toBe('20.15')
  })

  /** 验证留空的限值侧提交为 null。 */
  it('留空的一侧送 null——空是「不限制」，不是 0', async () => {
    const put = vi
      .spyOn(hvac, 'putAcCompliancePolicy')
      .mockResolvedValue(policy())
    await open()
    await fill('非冬季车间温度上限（℃）', '24')
    await click('保存达标范围')
    expect(put).toHaveBeenCalledWith('a1', {
      winter_period: null,
      winter: [],
      non_winter: [
        { metric: 'workshop_temp_avg', lower_limit: null, upper_limit: '24' },
        {
          metric: 'workshop_humidity_avg',
          lower_limit: null,
          upper_limit: null,
        },
      ],
    })
  })

  /** 验证被清空的指标仍包含在覆盖式提交载荷中。 */
  it('被清空的指标照样出现在载荷里，由后端删掉而不是漏送', async () => {
    vi.mocked(hvac.getAcCompliancePolicy).mockResolvedValue(
      policy([
        { metric: 'workshop_temp_avg', lower_limit: '20', upper_limit: '24' },
      ]),
    )
    const put = vi
      .spyOn(hvac, 'putAcCompliancePolicy')
      .mockResolvedValue(policy())
    await open()
    await fill('非冬季车间温度下限（℃）', '')
    await fill('非冬季车间温度上限（℃）', '')
    await click('保存达标范围')
    expect(put).toHaveBeenCalledWith('a1', {
      winter_period: null,
      winter: [],
      non_winter: [
        { metric: 'workshop_temp_avg', lower_limit: null, upper_limit: null },
        {
          metric: 'workshop_humidity_avg',
          lower_limit: null,
          upper_limit: null,
        },
      ],
    })
  })

  /** 验证精确小数文本原样提交而不丢失精度。 */
  it('精确小数原样送出去，不经过一次数字化', async () => {
    const put = vi
      .spyOn(hvac, 'putAcCompliancePolicy')
      .mockResolvedValue(policy())
    await open()
    await fill('非冬季车间温度下限（℃）', '20.150')
    await click('保存达标范围')
    const sent = vi.mocked(put).mock.calls[0]?.[1]
    expect(sent?.non_winter[0]?.lower_limit).toBe('20.150')
  })

  /** 验证下限大于上限时阻止提交并展示提示。 */
  it('下限大于上限时就地拦下，不发请求', async () => {
    const put = vi.spyOn(hvac, 'putAcCompliancePolicy')
    await open()
    await fill('非冬季车间温度下限（℃）', '25')
    await fill('非冬季车间温度上限（℃）', '24')
    await click('保存达标范围')
    expect(put).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      '下限不能大于上限',
    )
  })

  /** 验证保存达标范围失败时在表单内提示原因。 */
  it('后端拒绝时把原因显示在表单里', async () => {
    vi.spyOn(hvac, 'putAcCompliancePolicy').mockRejectedValue(new Error('boom'))
    await open()
    await click('保存达标范围')
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      '请求失败',
    )
  })
})

/** 异步竞态防护相关测试。 */
describe('竞态', () => {
  /** 验证切换数据集时较晚返回的旧对象清单不会覆盖新清单。 */
  it('换数据集时慢的那次后返回不许盖掉新清单', async () => {
    vi.mocked(hvac.listAcDatasets).mockResolvedValue([
      catalog(),
      catalog('hourly', '小时数据'),
    ])
    const slow = deferred<AcSourceObject[]>()
    const fast = deferred<AcSourceObject[]>()
    vi.mocked(hvac.listAcSourceObjects)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    await open()

    await pick('数据集', '小时数据')
    fast.resolve([sourceObject('HOURLY_K01', null)])
    await flushPromises()
    slow.resolve([sourceObject('过期清单', null)])
    await flushPromises()

    await pick('数据源对象', '')
    expect(optionLabels()).toEqual(['HOURLY_K01'])
  })

  /** 验证连续切换空调时旧响应不会覆盖当前空调状态。 */
  it('连着换两台空调时，先发起那次的现状不许盖掉后一台的', async () => {
    const slow = deferred<AcDataBinding[]>()
    const fast = deferred<AcDataBinding[]>()
    vi.mocked(hvac.listAcDataBindings)
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)

    const wrapper = mount(AcDataDialog, {
      props: { modelValue: true, unit: acUnit('a1') },
    })
    await wrapper.setProps({ unit: acUnit('a2', 'AC-B-202') })
    fast.resolve([binding('KTStartData_K02')])
    await flushPromises()
    slow.resolve([binding('KTStartData_K01')])
    await flushPromises()

    expect(document.body.textContent).toContain('KTStartData_K02')
    expect(document.body.textContent).not.toContain('KTStartData_K01')
  })

  /** 验证切换空调加载失败时清空旧空调绑定并禁止写入或解绑。 */
  it('切换空调读取失败时清空上一台绑定并禁止保存或解除绑定', async () => {
    vi.mocked(hvac.listAcDataBindings).mockResolvedValueOnce([
      binding('KTStartData_K01'),
    ])
    const put = vi.spyOn(hvac, 'putAcDataBinding')
    const remove = vi.spyOn(hvac, 'deleteAcDataBinding')
    const wrapper = await open(acUnit('a1', 'AC-A-101'))
    expect(document.body.textContent).toContain('KTStartData_K01（一号空调）')
    expect(buttonByName('解除绑定')).toBeDefined()
    expect(hvac.listAcSourceObjects).toHaveBeenCalledTimes(1)

    await wrapper.setProps({ modelValue: false })
    await flushPromises()
    vi.mocked(hvac.getAcCompliancePolicy).mockRejectedValueOnce(
      new Error('策略读取失败'),
    )
    await wrapper.setProps({
      modelValue: true,
      unit: acUnit('a2', 'AC-B-202'),
    })
    await flushPromises()

    expect(document.body.textContent).not.toContain('KTStartData_K01')
    expect(buttonByName('保存绑定').disabled).toBe(true)
    expect(() => buttonByName('解除绑定')).toThrow()
    expect(hvac.listAcSourceObjects).toHaveBeenCalledTimes(1)
    await click('保存绑定')
    expect(put).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证切换空调加载在途期间立即清空旧绑定并禁用绑定写操作。 */
  it('切换空调读取在途时清空旧绑定并禁用数据源选择与保存按钮', async () => {
    vi.mocked(hvac.listAcDataBindings).mockResolvedValueOnce([
      binding('KTStartData_K01'),
    ])
    const put = vi.spyOn(hvac, 'putAcDataBinding')
    const remove = vi.spyOn(hvac, 'deleteAcDataBinding')
    const wrapper = await open(acUnit('a1', 'AC-A-101'))
    expect(document.body.textContent).toContain('KTStartData_K01（一号空调）')

    const pending = deferred<AcDataBinding[]>()
    vi.mocked(hvac.listAcDataBindings).mockReturnValueOnce(pending.promise)
    await wrapper.setProps({ unit: acUnit('a2', 'AC-B-202') })
    await flushPromises()

    expect(document.body.textContent).not.toContain('KTStartData_K01')
    expect(buttonByName('保存绑定').disabled).toBe(true)
    expect(() => buttonByName('解除绑定')).toThrow()
    await click('保存绑定')
    expect(put).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })
})

/** 逐台冬季达标范围配置相关测试。 */
describe('逐台冬季配置', () => {
  /** 点击冬季配置开关以启用冬季范围编辑。 */
  async function enableWinter(): Promise<void> {
    const checkbox = document.querySelector('input[type="checkbox"]')
    if (!(checkbox instanceof HTMLInputElement)) throw new Error('没有冬季开关')
    checkbox.click()
    await flushPromises()
  }

  /** 验证启用冬季配置后两季范围未填全时禁止保存。 */
  it('开启冬季后缺少两季范围不能保存', async () => {
    const put = vi.spyOn(hvac, 'putAcCompliancePolicy')
    await open()
    await enableWinter()
    await fill('冬季开始（月-日）', '11-15')
    await fill('冬季结束（月-日）', '03-15')
    await click('保存达标范围')
    expect(put).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('都必须填写')
  })

  /** 验证可一次性提交跨年冬季日期与两季完整范围。 */
  it('两季范围和跨年日期一次提交到当前空调', async () => {
    const put = vi
      .spyOn(hvac, 'putAcCompliancePolicy')
      .mockResolvedValue(policy())
    await open()
    await enableWinter()
    await fill('冬季开始（月-日）', '11-15')
    await fill('冬季结束（月-日）', '03-15')
    for (const season of ['非冬季', '冬季']) {
      await fill(`${season}车间温度下限（℃）`, '20')
      await fill(`${season}车间温度上限（℃）`, '24')
      await fill(`${season}车间湿度下限（%）`, '45')
      await fill(`${season}车间湿度上限（%）`, '55')
    }
    await click('保存达标范围')
    expect(put).toHaveBeenCalledWith('a1', {
      winter_period: { start: '11-15', end: '03-15' },
      non_winter: [
        { metric: 'workshop_temp_avg', lower_limit: '20', upper_limit: '24' },
        {
          metric: 'workshop_humidity_avg',
          lower_limit: '45',
          upper_limit: '55',
        },
      ],
      winter: [
        { metric: 'workshop_temp_avg', lower_limit: '20', upper_limit: '24' },
        {
          metric: 'workshop_humidity_avg',
          lower_limit: '45',
          upper_limit: '55',
        },
      ],
    })
  })

  /** 验证读取当前策略失败时禁止以空草稿覆盖保存。 */
  it('读取失败时不能把空草稿覆盖到空调上', async () => {
    vi.mocked(hvac.getAcCompliancePolicy).mockRejectedValue(new Error('failed'))
    const put = vi.spyOn(hvac, 'putAcCompliancePolicy')
    await open()
    await click('保存达标范围')
    expect(put).not.toHaveBeenCalled()
  })
})

/** 验证保存过程中切换空调时旧结果不会覆盖新空调取值。 */
it('保存中的空调被切换后，旧保存结果不能覆盖新空调', async () => {
  const slow = deferred<AcCompliancePolicy>()
  vi.spyOn(hvac, 'putAcCompliancePolicy').mockReturnValue(slow.promise)
  const wrapper = await open()
  await fill('非冬季车间温度下限（℃）', '20')
  await click('保存达标范围')
  vi.mocked(hvac.getAcCompliancePolicy).mockResolvedValue(
    policy([
      { metric: 'workshop_temp_avg', lower_limit: '28', upper_limit: '30' },
    ]),
  )
  await wrapper.setProps({ unit: acUnit('a2', 'K02') })
  await flushPromises()
  slow.resolve(
    policy([
      { metric: 'workshop_temp_avg', lower_limit: '20', upper_limit: '24' },
    ]),
  )
  await flushPromises()
  expect(inputByLabel('非冬季车间温度下限（℃）').value).toBe('28')
})
