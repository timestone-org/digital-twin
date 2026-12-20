/** @fileoverview 验证算子与可视化目录的分类筛选、关键词检索、只读限制及拖放契约。 */
import type { ModelingOperator } from '@dt/contracts'
import { DtInput, DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import OperatorPalette from '@/pages/Modeling/Canvas/components/OperatorPalette.vue'
import {
  OBSERVER_KINDS,
  OBSERVER_LABELS,
} from '@/pages/Modeling/Canvas/scripts/observerCatalog'

/**
 * 构造示例算子定义。
 * @param code 算子编码
 * @param name 算子名称
 * @param category 算子分类
 */
function operator(
  code: string,
  name: string,
  category: string,
): ModelingOperator {
  return {
    code,
    name,
    category,
    description: `${name}说明`,
    spec_version: '1.0',
    icon: 'table',
    inputs: [],
    outputs: [],
    config_schema: {},
    fit_required: false,
    serving_enabled: false,
    serving_window_required: false,
    serving_channel: '',
  }
}
// 默认测试算子列表
const operators = [
  operator('ledger_source', '台账取数', 'source'),
  operator('deduplicate', '去重', 'preprocess'),
  operator('numeric_transform', '数值变换', 'feature'),
]

/** 算子目录分类与关键词筛选行为。 */
describe('算子目录筛选', () => {
  /** 验证分类与名称组合搜索、拖拽载荷及清空恢复行为。 */
  it('组合分类和名称搜索，清空后恢复全部算子', async () => {
    const wrapper = mount(OperatorPalette, {
      props: { operators, isReadonly: false },
    })
    const category = wrapper.getComponent(DtSelect)
    expect(category.props('options')).toContainEqual({
      value: '',
      label: '全部分类（3）',
    })
    category.vm.$emit('update:modelValue', 'preprocess')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.dt-ml-palette__item')).toHaveLength(1)
    expect(wrapper.text()).toContain('去重')
    wrapper.getComponent(DtInput).vm.$emit('update:modelValue', 'numeric')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('没有匹配的算子')
    category.vm.$emit('update:modelValue', '')
    await wrapper.vm.$nextTick()
    await wrapper.get('.dt-ml-palette__item').trigger('click')
    expect(wrapper.emitted('pick')).toBeUndefined()
    const dataTransfer = new DataTransfer()
    await wrapper
      .get('.dt-ml-palette__item')
      .trigger('dragstart', { dataTransfer })
    expect(dataTransfer.getData('application/x-dt-modeling-operator')).toBe(
      'numeric_transform',
    )
    wrapper.getComponent(DtInput).vm.$emit('update:modelValue', '')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.dt-ml-palette__item')).toHaveLength(3)
    wrapper.unmount()
  })
  /** 验证后处理分类排序位于模型与评估之间。 */
  it('后处理排在模型之后、评估之前', () => {
    const wrapper = mount(OperatorPalette, {
      props: {
        operators: [
          operator('regression_metrics', '回归评估', 'evaluate'),
          operator('clamp_prediction', '预测限幅', 'postprocess'),
          operator('linear_regression', '线性回归', 'model'),
        ],
        isReadonly: false,
      },
    })
    const names = wrapper.findAll('.dt-ml-palette__item').map((item) => {
      return item.text()
    })
    expect(names[0]).toContain('线性回归')
    expect(names[1]).toContain('预测限幅')
    expect(names[2]).toContain('回归评估')
    wrapper.unmount()
  })
  /** 验证未知分类保留展示且只读模式禁止添加和拖拽。 */
  it('目录保留新增分类，且只读时不能添加算子', () => {
    const wrapper = mount(OperatorPalette, {
      props: {
        operators: [operator('custom', '扩展统计', 'statistics')],
        isReadonly: true,
      },
    })
    expect(wrapper.getComponent(DtSelect).props('options')).toContainEqual({
      value: 'statistics',
      label: 'statistics（1）',
    })
    const item = wrapper.get<HTMLButtonElement>('.dt-ml-palette__item')
    expect(item.element.disabled).toBe(true)
    expect(item.attributes('draggable')).toBe('false')
    wrapper.unmount()
  })
})

/** 验证按算法英文值或中文名检索时仍展示单个算子族入口。 */
it('检索族内算法的英文值和中文名，目录只保留一个族入口', async () => {
  const family = operator('regression_model', '通用回归', 'model')
  family.config_schema = {
    properties: {
      algorithm: {
        type: 'string',
        enum: ['ridge', 'knn', 'svr'],
        description: 'ridge=岭回归；knn=近邻回归；svr=支持向量回归',
      },
    },
  }
  const wrapper = mount(OperatorPalette, {
    props: { operators: [family], isReadonly: false },
  })
  for (const keyword of ['SVR', 'KNN', '支持向量', '近邻']) {
    await wrapper.get('input').setValue(keyword)
    expect(wrapper.findAll('.dt-ml-palette__item')).toHaveLength(1)
  }
  expect(wrapper.get('.dt-ml-palette__item').text()).toContain('3')
  await wrapper.get('.dt-ml-palette__item').trigger('click')
  expect(wrapper.emitted('pick')).toBeUndefined()
  const dataTransfer = new DataTransfer()
  await wrapper
    .get('.dt-ml-palette__item')
    .trigger('dragstart', { dataTransfer })
  expect(dataTransfer.getData('application/x-dt-modeling-operator')).toBe(
    'regression_model',
  )
  wrapper.unmount()
})

/** 验证按模型品牌名与缩写可同时定位回归和分类入口。 */
it('品牌模型和英文缩写定位到两个任务入口', async () => {
  const schema = {
    properties: {
      algorithm: {
        type: 'string',
        enum: ['xgboost', 'lightgbm', 'catboost'],
        description: 'xgboost=XGBoost；lightgbm=LightGBM；catboost=CatBoost',
      },
    },
  }
  const families = ['regression_model', 'classification_model'].map((code) => ({
    ...operator(code, code, 'model'),
    config_schema: schema,
  }))
  const wrapper = mount(OperatorPalette, {
    props: { operators: families, isReadonly: false },
  })
  for (const query of ['XGBoost', 'LightGBM', 'CatBoost', 'XGB', 'LGBM']) {
    await wrapper.get('input').setValue(query)
    expect(wrapper.findAll('.dt-ml-palette__item')).toHaveLength(2)
  }
  wrapper.unmount()
})

/**
 * 挂载算子目录组件。
 * @param isReadonly 是否以只读模式挂载
 */
function palette(isReadonly = false) {
  return mount(OperatorPalette, { props: { operators, isReadonly } })
}

/**
 * 切换目录左侧节点类别页签并断言激活态。
 * @param wrapper 已挂载的目录组件包装器
 * @param label 目标页签显示文本
 */
async function switchPane(
  wrapper: ReturnType<typeof palette>,
  label: string,
): Promise<void> {
  const group = wrapper.get('[role="group"][aria-label="节点类型"]')
  const button = group
    .findAll('button')
    .find((option) => option.text() === label)
  if (!button) throw new Error('缺少节点类别：' + label)
  await button.trigger('click')
  expect(button.attributes('aria-pressed')).toBe('true')
}

/** 验证可视化页签列出全部八种图型且点击仅上报图型选择。 */
it('左侧切换可视化后列出八种现有图，点击通知图型且不新增计算算子', async () => {
  const wrapper = palette()
  await switchPane(wrapper, '可视化（8）')
  const items = wrapper.findAll('[data-palette-observer]')
  expect(items.map((item) => item.text())).toEqual(
    OBSERVER_KINDS.map((kind) => OBSERVER_LABELS[kind]),
  )
  expect(items).toHaveLength(8)
  for (const item of items) await item.trigger('click')
  expect(wrapper.emitted('pickObserver')).toEqual(
    OBSERVER_KINDS.map((kind) => [kind]),
  )
  expect(wrapper.emitted('pick')).toBeUndefined()
  wrapper.unmount()
})

/** 验证算子与可视化页签各自保留独立的检索条件。 */
it('分别保留算子与图型的检索条件，图名、编码与来源用途均可查', async () => {
  const wrapper = palette()
  await wrapper.get('input').setValue('numeric')
  await switchPane(wrapper, '可视化（8）')
  const search = wrapper.get('input[aria-label="搜可视化"]')
  for (const word of ['箱线', 'QUANTILE_BOX', '描述统计']) {
    await search.setValue(word)
    expect(
      wrapper.findAll('[data-palette-observer]').map((el) => el.text()),
    ).toEqual(['分位箱线图'])
  }
  await search.setValue('没有这个图')
  expect(wrapper.text()).toContain('没有匹配的可视化')
  await switchPane(wrapper, '算子')
  expect(wrapper.get('input').element.value).toBe('numeric')
  expect(
    wrapper.findAll('.dt-ml-palette__item').map((el) => el.text()),
  ).toEqual(['数值变换'])
  wrapper.unmount()
})

/** 验证图型拖放载荷及只读模式下禁用创建与拖放的行为。 */
it('拖动图型只传观察 MIME 和类型；只读仍可浏览并筛选但不接受创建和拖放', async () => {
  const wrapper = palette()
  await switchPane(wrapper, '可视化（8）')
  const item = wrapper.get<HTMLButtonElement>(
    '[data-palette-observer="missing_rate"]',
  )
  const transfer = { setData: vi.fn(), effectAllowed: 'none' }
  await item.trigger('dragstart', { dataTransfer: transfer })
  expect(transfer.setData.mock.calls).toEqual([
    ['application/x-dt-modeling-observation', 'missing_rate'],
  ])
  expect(transfer.effectAllowed).toBe('copy')
  await wrapper.setProps({ isReadonly: true })
  await wrapper.get('input').setValue('缺失')
  expect(item.element.disabled).toBe(true)
  expect(item.attributes('draggable')).toBe('false')
  transfer.setData.mockClear()
  await item.trigger('click')
  await item.trigger('dragstart', { dataTransfer: transfer })
  expect(wrapper.emitted('pickObserver')).toBeUndefined()
  expect(transfer.setData).not.toHaveBeenCalled()
  await switchPane(wrapper, '算子')
  expect(wrapper.findAll('.dt-ml-palette__item')).toHaveLength(3)
  wrapper.unmount()
})

/** 验证计算算子拖放携带算子标识并在宽卡场景附加尺寸标记。 */
it('计算算子的拖放继续使用原端口专用类型，宽卡另带尺寸标记', async () => {
  const spec = operator('split_dataset', '训练测试切分', 'model')
  spec.outputs = ['train', 'test'].map((name) => ({
    name,
    label: name,
    description: '',
    is_required: true,
    contract: 'frame',
  }))
  const wrapper = mount(OperatorPalette, {
    props: { operators: [spec], isReadonly: false },
  })
  const transfer = { setData: vi.fn(), effectAllowed: 'none' }
  await wrapper
    .get('.dt-ml-palette__item')
    .trigger('dragstart', { dataTransfer: transfer })
  expect(transfer.setData.mock.calls).toEqual([
    ['application/x-dt-modeling-operator', 'split_dataset'],
    ['application/x-dt-modeling-wide-operator', '1'],
  ])
  await wrapper.setProps({ isReadonly: true })
  transfer.setData.mockClear()
  await wrapper
    .get('.dt-ml-palette__item')
    .trigger('dragstart', { dataTransfer: transfer })
  expect(transfer.setData).not.toHaveBeenCalled()
  wrapper.unmount()
})
