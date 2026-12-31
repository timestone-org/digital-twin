/** @fileoverview 线上试算的任务路由、输入校验、停用状态与竞态隔离。 */
import type { OpenModelPredict, OpenModelSignature } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BizError } from '@/api/client'
import * as api from '@/api/modelingServing'
import DeploymentTrial from '@/pages/Modeling/Services/components/DeploymentTrial.vue'
import { deployment } from '@/testing/modelingTemplateFixtures'

const signature: OpenModelSignature = {
  task: 'regression',
  invoke_url: '/api/v1/platform/open-models/energy-forecast:predict',
  timestamp_key: '__ts__',
  output: { task: 'regression' },
  inputs: [
    {
      key: 'temperature',
      label: '温度',
      unit: '℃',
      dtype: 'number',
      is_required: true,
    },
  ],
  requires_timestamp: true,
}
const answer: OpenModelPredict = {
  model: { code: deployment.code, version: 1 },
  predictions: [42],
  warnings: [],
}
const wrappers: VueWrapper[] = []
beforeEach(() => {
  vi.spyOn(api, 'getOpenModelSignature').mockResolvedValue(signature)
  vi.spyOn(api, 'callOpenModel').mockResolvedValue(answer)
})
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
})
/**
 * 挂载线上试算组件并等待初始状态就绪。
 * @param over 需要覆盖的部署字段
 */
async function open(
  over: Partial<typeof deployment> = {},
): Promise<VueWrapper> {
  const wrapper = mount(DeploymentTrial, {
    props: { deployment: { ...deployment, ...over } },
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}
/**
 * 获取试算提交按钮。
 * @param wrapper 试算组件包装器
 */
const run = (wrapper: VueWrapper) => wrapper.get('button')

/** 验证按签名声明的任务类型调用对应接口并展示字段提示与试算结果。 */
it.each([
  ['regression', 'predict'],
  ['classification', 'predict'],
  ['anomaly_detection', 'detect'],
  ['rule_calculation', 'calculate'],
] as const)(
  '按签名任务 %s 调用 %s 并展示结果与字段提示',
  async (task, action) => {
    vi.mocked(api.getOpenModelSignature).mockResolvedValue({
      ...signature,
      task,
      output: { task },
    })
    const wrapper = await open()
    expect(wrapper.text()).toContain('temperature')
    expect(wrapper.text()).toContain('必填')
    expect(wrapper.text()).toContain('__ts__')
    const rows = [{ temperature: 26, __ts__: '2026-10-30T00:00:00Z' }]
    await wrapper.get('textarea').setValue(JSON.stringify({ rows }))
    await run(wrapper).trigger('click')
    await flushPromises()
    expect(api.callOpenModel).toHaveBeenCalledWith(
      deployment.code,
      action,
      rows,
      expect.any(AbortSignal),
    )
    expect(wrapper.get('[aria-label="试算结果"]').text()).toContain('42')
  },
)

/** 验证无效 JSON 或不合规输入结构禁止发起试算并提示原因。 */
it.each([
  ['{', 'JSON 格式不完整'],
  ['[]', 'rows'],
  ['{"rows":[]}', '1–200'],
  ['{"rows":[null]}', '每一行都必须是对象'],
  ['{"rows":[{"temperature":{}}]}', '只接受数字、文本、布尔值或 null'],
  ['{"rows":[{}],"other":1}', 'rows'],
])('无效输入 %s 禁止发起试算', async (text, reason) => {
  const wrapper = await open()
  await wrapper.get('textarea').setValue(text)
  expect(wrapper.text()).toContain(reason)
  expect(run(wrapper).attributes('disabled')).toBeDefined()
  await run(wrapper).trigger('click')
  expect(api.callOpenModel).not.toHaveBeenCalled()
})

/** 验证试算行数上限随当前部署配额生效。 */
it('行数上限来自当前部署配额', async () => {
  const wrapper = await open({ max_rows_per_call: 1 })
  await wrapper.get('textarea').setValue('{"rows":[{},{}]}')
  expect(wrapper.text()).toContain('1–1')
  expect(run(wrapper).attributes('disabled')).toBeDefined()
})

/** 验证停用或不可用部署不会加载签名也不允许提交试算。 */
it.each([{ is_enabled: false }, { is_servable: false }])(
  '不可调用部署 %o 不读取签名、不提交试算',
  async (over) => {
    const wrapper = await open(over)
    expect(api.getOpenModelSignature).not.toHaveBeenCalled()
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(run(wrapper).attributes('disabled')).toBeDefined()
  },
)

/** 验证无法识别的任务签名不会误按默认任务发起调用。 */
it('无法识别的签名不能按默认任务误调接口', async () => {
  vi.mocked(api.getOpenModelSignature).mockResolvedValue({
    ...signature,
    // @ts-expect-error 服务端未来任务仍须经过运行时校验。
    output: { task: 'future_task' },
  })
  const wrapper = await open()
  expect(wrapper.text()).toContain('未声明可识别的任务类型')
  expect(run(wrapper).attributes('disabled')).toBeDefined()
  expect(api.callOpenModel).not.toHaveBeenCalled()
})

/** 验证签名加载失败支持重试，试算业务失败时保留输入并展示原因。 */
it('签名加载失败可重试，试算业务失败保留输入并展示原因', async () => {
  vi.mocked(api.getOpenModelSignature).mockRejectedValueOnce(
    new Error('签名暂不可用'),
  )
  const wrapper = await open()
  expect(wrapper.text()).toContain('签名暂不可用')
  const retry = wrapper
    .findAll('button')
    .find((button) => button.text() === '重新读取签名')
  if (!retry) throw new Error('没有重试入口')
  await retry.trigger('click')
  await flushPromises()
  vi.mocked(api.callOpenModel).mockRejectedValueOnce(
    new BizError(41423, 'temperature 是必填输入', 400, 'test'),
  )
  const text = '{"rows":[{}]}'
  await wrapper.get('textarea').setValue(text)
  await run(wrapper).trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('temperature 是必填输入')
  expect(wrapper.get<HTMLTextAreaElement>('textarea').element.value).toBe(text)
  expect(run(wrapper).attributes('disabled')).toBeUndefined()
})

/** 验证切换部署时丢弃旧部署签名的迟到响应。 */
it('切换部署时丢弃旧签名的迟到响应', async () => {
  let finish: ((value: OpenModelSignature) => void) | undefined
  vi.mocked(api.getOpenModelSignature).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const wrapper = await open()
  const signal = vi.mocked(api.getOpenModelSignature).mock.calls[0]?.[1]
  await wrapper.setProps({
    deployment: {
      ...deployment,
      code: 'next-model',
      model_version_id: 'next-version',
    },
  })
  await flushPromises()
  if (!finish) throw new Error('签名未请求')
  finish({ ...signature, inputs: [{ key: 'stale_input' }] })
  await flushPromises()
  expect(signal?.aborted).toBe(true)
  expect(wrapper.text()).not.toContain('未声明可识别')
  expect(wrapper.text()).not.toContain('stale_input')
  expect(wrapper.text()).toContain('next-model:predict')
})

/** 验证切换部署后旧试算结果不会覆盖新部署视图。 */
it('切换部署后旧试算结果不能覆盖新部署', async () => {
  let finish: ((value: OpenModelPredict) => void) | undefined
  vi.mocked(api.callOpenModel).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const wrapper = await open()
  await wrapper.get('textarea').setValue('{"rows":[{"temperature":26}]}')
  await run(wrapper).trigger('click')
  const signal = vi.mocked(api.callOpenModel).mock.calls[0]?.[3]
  await wrapper.setProps({ deployment: { ...deployment, code: 'next-model' } })
  await flushPromises()
  if (!finish) throw new Error('试算未提交')
  finish(answer)
  await flushPromises()
  expect(signal?.aborted).toBe(true)
  expect(wrapper.find('[aria-label="试算结果"]').exists()).toBe(false)
  expect(run(wrapper).attributes('disabled')).toBeUndefined()
})

/** 验证组件卸载时取消进行中的签名与试算请求。 */
it('卸载时取消签名与试算，完成的请求不再更新页面', async () => {
  let finish: ((value: OpenModelPredict) => void) | undefined
  vi.mocked(api.callOpenModel).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const wrapper = await open()
  await run(wrapper).trigger('click')
  const signal = vi.mocked(api.callOpenModel).mock.calls[0]?.[3]
  wrapper.unmount()
  if (!finish) throw new Error('试算未提交')
  finish(answer)
  await flushPromises()
  expect(signal?.aborted).toBe(true)
})

/** 验证试算完成后通知外部刷新调用量，并按从 1 开始的行号展示告警且切换版本时清空。 */
it('试算跑完通知外面刷新调用量，告警按第 N 行（从 1 数）列出来', async () => {
  vi.mocked(api.callOpenModel).mockResolvedValueOnce({
    ...answer,
    warnings: [
      { row: 1, column: 'temperature', kind: 'missing', message: '缺值已补' },
    ],
  })
  const wrapper = await open()
  await wrapper
    .get('textarea')
    .setValue(JSON.stringify({ rows: [{ temperature: 1 }, {}] }))
  await run(wrapper).trigger('click')
  await flushPromises()

  expect(wrapper.emitted('called')).toHaveLength(1)
  expect(wrapper.get('[aria-label="试算告警"]').text()).toContain(
    '第 2 行 · temperature：缺值已补',
  )

  await wrapper.setProps({
    deployment: { ...deployment, model_version_id: 'version-next' },
  })
  await flushPromises()
  expect(wrapper.find('[aria-label="试算告警"]').exists()).toBe(false)
})

/** 验证布尔类型字段支持结构化填表并同步至 JSON 试算。 */
it('支持布尔字段的结构化填表与 JSON 试算', async () => {
  vi.mocked(api.getOpenModelSignature).mockResolvedValue({
    ...signature,
    task: 'anomaly_detection',
    output: { task: 'anomaly_detection' },
    requires_timestamp: false,
    inputs: [
      {
        key: 'is_night',
        label: '夜间模式',
        unit: '',
        dtype: 'bool',
        is_required: true,
      },
    ],
  })
  const wrapper = await open()
  const field = wrapper.get('input[aria-label="试算字段：夜间模式"]')
  await field.setValue('true')
  await run(wrapper).trigger('click')
  await flushPromises()
  expect(api.callOpenModel).toHaveBeenCalledWith(
    deployment.code,
    'detect',
    [{ is_night: true }],
    expect.any(AbortSignal),
  )

  await field.setValue('false')
  await run(wrapper).trigger('click')
  await flushPromises()
  expect(api.callOpenModel).toHaveBeenLastCalledWith(
    deployment.code,
    'detect',
    [{ is_night: false }],
    expect.any(AbortSignal),
  )

  await field.setValue('invalid_bool')
  expect(wrapper.get<HTMLTextAreaElement>('textarea').element.value).toContain(
    '"invalid_bool"',
  )
})
