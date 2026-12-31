/**
 * @fileoverview 验证流水线、画布文档与模型版本及绑定操作组合式的确认、保存、校验与提示行为。
 */
import { deletionImpact } from '@/testing/modelingDeletionFixtures'
import type { ModelingPipeline, ModelingPipelineSummary } from '@dt/contracts'
import * as ui from '@dt/ui'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import * as modeling from '@/api/modeling'
import * as workflow from '@/api/modelingWorkflow'
import { usePipelineDoc } from '@/pages/Modeling/Canvas/scripts/usePipelineDoc'
import { useBindingOps } from '@/pages/Modeling/Models/scripts/useBindingOps'
import { useVersionOps } from '@/pages/Modeling/Models/scripts/useVersionOps'
import { usePipelineOps } from '@/pages/Modeling/Pipelines/scripts/usePipelineOps'

const STAMP = '2026-01-01T00:00:00.000Z' // 示例时间戳

/** 创建并注入消息提示桩对象。 */
function toaster() {
  const toast = {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
    clear: vi.fn(),
    toasts: { value: [] },
  }
  vi.spyOn(ui, 'useToast').mockReturnValue(toast as never)
  return toast
}

/** 二次确认弹窗请求参数。 */
interface Ask {
  title?: string
  message: string
}

/**
 * 创建并注入返回预设结果的确认弹窗桩函数。
 * @param answer 预设的确认结果
 */
function asker(answer: boolean) {
  const ask = vi
    .fn<(request: Ask) => Promise<boolean>>()
    .mockResolvedValue(answer)
  vi.spyOn(ui, 'useConfirm').mockReturnValue({
    ask,
    pending: { value: null },
    resolve: vi.fn(),
  } as never)
  return ask
}

/**
 * 在宿主组件内挂载并初始化组合式函数。
 * @param make 待挂载的组合式工厂函数
 */
function host<T>(make: () => T): T {
  let made!: T
  mount(
    defineComponent({
      /** 执行组合式初始化。 */
      setup() {
        made = make()
        return () => h('div')
      },
    }),
  )
  return made
}

/** 构造示例流水线完整记录。 */
function pipeline(): ModelingPipeline {
  return {
    id: 'p1',
    code: 'energy_fit',
    name: '能耗回归',
    description: null,
    node_count: 0,
    source_table_codes: [],
    created_by_name: null,
    created_at: STAMP,
    updated_at: STAMP,
    graph: { format_version: '1', nodes: [], edges: [] },
  }
}

/** 构造示例流水线摘要记录。 */
function summary(): ModelingPipelineSummary {
  const full = pipeline()
  return { ...full, graph: undefined } as unknown as ModelingPipelineSummary
}

afterEach(() => {
  vi.restoreAllMocks()
})

/** 流水线列表操作测试组。 */
describe('流水线列表上的动作', () => {
  /** 验证新建与编辑分别走对应接口且编辑时不提交编码。 */
  it('新建走 create，改走 update——编码不进补丁', async () => {
    toaster()
    const create = vi
      .spyOn(modeling, 'createModelingPipeline')
      .mockResolvedValue(pipeline())
    const update = vi
      .spyOn(modeling, 'updateModelingPipeline')
      .mockResolvedValue(pipeline())
    const done = vi.fn()
    const ops = host(() => usePipelineOps(done))

    await ops.save({ id: null, code: 'c', name: 'n', description: '' })
    await ops.save({ id: 'p1', code: 'c', name: '改过的', description: '' })

    expect(create).toHaveBeenCalledOnce()
    expect(update).toHaveBeenCalledWith('p1', {
      name: '改过的',
      description: null,
    })
    expect(done).toHaveBeenCalledTimes(2)
  })

  /** 验证保存失败时提示错误、保留表单且不向外抛异常。 */
  it('存失败时弹一次并保住表单，不把异常抛给调用方', async () => {
    const toast = toaster()
    vi.spyOn(modeling, 'createModelingPipeline').mockRejectedValue(
      new Error('编码重了'),
    )
    const done = vi.fn()
    const ops = host(() => usePipelineOps(done))
    ops.openCreate()

    await ops.save({ id: null, code: 'c', name: 'n', description: '' })

    expect(toast.error).toHaveBeenCalledOnce()
    expect(ops.draft.value).not.toBeNull()
    expect(done).not.toHaveBeenCalled()
    expect(ops.isSaving.value).toBe(false)
  })

  /** 验证用户取消删除确认时不发起删除请求。 */
  it('删除前问一句，答不删就真的不删', async () => {
    toaster()
    vi.spyOn(workflow, 'getModelingDeletionImpact').mockResolvedValue(
      deletionImpact(),
    )
    asker(false)
    const remove = vi.spyOn(modeling, 'deleteModelingPipeline')
    const ops = host(() => usePipelineOps(vi.fn()))

    await ops.remove(summary())

    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证删除确认提示受影响部署并传递确认凭据。 */
  it('删除前提示将下线的部署并提交服务端确认凭据', async () => {
    toaster()
    const ask = asker(true)
    const impact = deletionImpact({
      deployments: [
        { id: 'd1', code: 'energy_fit', name: '能耗', is_enabled: true },
      ],
    })
    vi.spyOn(workflow, 'getModelingDeletionImpact').mockResolvedValue(impact)
    const remove = vi
      .spyOn(modeling, 'deleteModelingPipeline')
      .mockResolvedValue()
    const ops = host(() => usePipelineOps(vi.fn()))

    await ops.remove(summary())

    const message = ask.mock.calls[0]?.[0].message ?? ''
    expect(message).toContain('训练记录')
    expect(message).toContain('部署「energy_fit」')
    expect(message).toContain('调用地址将失效')
    expect(remove).toHaveBeenCalledWith('p1', impact.confirmation_token)
  })

  /** 验证打开编辑弹窗时正确回填流水线既有字段。 */
  it('改名时把现有值填进表单，编码原样带着但界面上不给改', () => {
    toaster()
    const ops = host(() => usePipelineOps(vi.fn()))

    ops.openEdit(summary())

    expect(ops.draft.value).toEqual({
      id: 'p1',
      code: 'energy_fit',
      name: '能耗回归',
      description: '',
    })
  })
})

/** 画布文档操作测试组。 */
describe('画布上的文档', () => {
  /** 验证加载失败时记录可读错误并复位加载状态。 */
  it('载图失败时留下一句人话，而不是一张空画布', async () => {
    toaster()
    vi.spyOn(modeling, 'getModelingPipeline').mockRejectedValue(
      new Error('库里没有这条'),
    )
    const doc = host(() => usePipelineDoc())

    const loaded = await doc.load('p1')

    expect(loaded).toBeNull()
    expect(doc.error.value).toBeTruthy()
    expect(doc.isLoading.value).toBe(false)
  })

  /** 验证保存成功时返回 true。 */
  it('存图成功才回 true，调用方据此清「有未保存改动」', async () => {
    toaster()
    vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue(pipeline())
    vi.spyOn(modeling, 'updateModelingPipeline').mockResolvedValue(pipeline())
    const doc = host(() => usePipelineDoc())
    await doc.load('p1')

    expect(await doc.save({ format_version: '1', nodes: [], edges: [] })).toBe(
      true,
    )
  })

  /** 验证未加载文档时调用保存直接返回 false。 */
  it('还没载图就存，直接回 false 而不是打一条没有 id 的请求', async () => {
    toaster()
    const update = vi.spyOn(modeling, 'updateModelingPipeline')
    const doc = host(() => usePipelineDoc())

    expect(await doc.save({ format_version: '1', nodes: [], edges: [] })).toBe(
      false,
    )
    expect(update).not.toHaveBeenCalled()
  })

  /** 验证仅最新一次校验可写入失败状态且重查成功可清除。 */
  it('仅最后一次校验能记录失败图，静默失败后重查成功可恢复', async () => {
    const doc = host(() => usePipelineDoc())
    doc.pipeline.value = pipeline()
    const first = doc.pipeline.value.graph
    const latest = { ...first, format_version: '1.0' }
    const valid = { is_valid: true, issues: [], known_columns: {} }
    /** 结束等待中的首次校验请求。 */
    let finish: () => void = () => undefined
    const waiting = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.spyOn(modeling, 'validateModelingGraph')
      .mockImplementationOnce(async () => {
        await waiting
        return valid
      })
      .mockRejectedValueOnce(new Error('暂不可达'))
      .mockResolvedValueOnce(valid)
    const old = doc.validate(first)
    expect(await doc.validate(latest, true)).toBe('failed')
    expect(doc.failedCheckGraph.value).toBe(latest)
    finish()
    expect(await old).toBe('aborted')
    expect(doc.failedCheckGraph.value).toBe(latest)
    const retry = doc.validate(latest)
    expect(doc.failedCheckGraph.value).toBeNull()
    expect(await retry).toBe('valid')
    expect(doc.checked.value?.result).toEqual(valid)
    expect(doc.failedCheckGraph.value).toBeNull()
  })

  /** 验证切换文档或清空校验后忽略迟到的失败响应。 */
  it('切换工作流或进入历史时清除失败图，迟到错误不能回填', async () => {
    const doc = host(() => usePipelineDoc())
    doc.pipeline.value = pipeline()
    const graph = doc.pipeline.value.graph
    /**
     * 触发在途校验请求失败。
     * @param reason 失败原因
     */
    let reject: (reason: Error) => void = () => undefined
    const inFlight = new Promise<never>((_, fail) => {
      reject = fail
    })
    vi.spyOn(modeling, 'validateModelingGraph')
      .mockRejectedValueOnce(new Error('请求失败'))
      .mockReturnValueOnce(inFlight)
    vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue({
      ...pipeline(),
      id: 'p2',
    })
    await doc.validate(graph, true)
    expect(doc.failedCheckGraph.value).toBe(graph)
    await doc.load('p2')
    expect(doc.failedCheckGraph.value).toBeNull()
    const late = doc.validate(graph, true)
    doc.clearCheck()
    reject(new Error('已关闭的编辑图'))
    expect(await late).toBe('aborted')
    expect(doc.failedCheckGraph.value).toBeNull()
  })

  /** 验证图校验不通过时保留服务端返回的问题列表。 */
  it('校验把后端的问题清单留下来给界面显示', async () => {
    toaster()
    vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue(pipeline())
    vi.spyOn(modeling, 'validateModelingGraph').mockResolvedValue({
      is_valid: false,
      issues: [{ message: '有一个入口没接线', node_id: 'n1', edge_id: '' }],
      known_columns: {},
    })
    const doc = host(() => usePipelineDoc())
    await doc.load('p1')

    const outcome = await doc.validate({
      format_version: '1',
      nodes: [],
      edges: [],
    })

    expect(outcome).toBe('invalid')
    expect(doc.issues.value[0]?.message).toContain('没接线')
  })

  /** 验证校验请求异常时返回 failed 状态。 */
  it('校验这一条自己失败时不谎报「图没问题」', async () => {
    toaster()
    vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue(pipeline())
    vi.spyOn(modeling, 'validateModelingGraph').mockRejectedValue(
      new Error('后端挂了'),
    )
    const doc = host(() => usePipelineDoc())
    await doc.load('p1')

    expect(
      await doc.validate({ format_version: '1', nodes: [], edges: [] }),
    ).toBe('failed')
  })
})

/** 模型库版本与绑定操作测试组。 */
describe('模型库上的动作', () => {
  /** 构造示例模型版本记录。 */
  function version() {
    return {
      id: 'v1',
      pipeline_id: 'p1',
      run_id: 'r1',
      version: 3,
      name: '能耗回归',
      algo: 'linear',
      task: 'regression' as const,
      is_servable: true,
      serving_channel: 'json' as const,
      unservable_reason: null,
      feature_keys: ['temp'],
      target_key: 'power',
      created_by_name: null,
      created_at: STAMP,
    }
  }

  /** 构造含引用影响面的示例绑定记录。 */
  function impact() {
    return {
      id: 'b1',
      fx_code: 'fx',
      model_version_id: 'v1',
      param_map: [],
      is_enabled: true,
      is_orphaned: false,
      created_by_name: null,
      created_at: STAMP,
      updated_at: STAMP,
      usages: [{ table_code: 'energy_log', column_key: 'pred' }],
    }
  }

  /** 验证下线模型版本前弹出确认并说明引用限制与可恢复性。 */
  it('下线前问一句，并说清仍被引用会被拒绝、之后可以恢复', async () => {
    toaster()
    const ask = asker(true)
    vi.spyOn(modeling, 'archiveModelingVersion').mockResolvedValue({
      ...version(),
      signature: {},
      metrics: {},
      fingerprint: {},
      description: null,
    })
    const ops = host(() => useVersionOps(vi.fn()))

    await ops.retire(version())

    const message = String(ask.mock.calls[0]?.[0]?.['message'])
    expect(message).toContain('拒绝下线')
    expect(message).toContain('可以恢复')
  })

  /** 验证绑定成功后提示受影响的台账列并触发刷新回调。 */
  it('绑定成功后把「哪些台账列跟着变」报出来', async () => {
    const toast = toaster()
    vi.spyOn(modeling, 'createModelingBinding').mockResolvedValue(impact())
    const done = vi.fn()
    const ops = host(() => useBindingOps(done))

    await ops.bind('fx', 'v1')

    expect(toast.success.mock.calls[0]?.[0]).toContain('energy_log.pred')
    expect(done).toHaveBeenCalledOnce()
  })

  /** 验证启停绑定后同样提示受影响的台账列。 */
  it('启停也走同一条回执，同样报影响面', async () => {
    const toast = toaster()
    const ask = asker(true)
    vi.spyOn(modeling, 'updateModelingBinding').mockResolvedValue(impact())
    const ops = host(() => useBindingOps(vi.fn()))

    await ops.update('b1', { is_enabled: false })

    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({ danger: true, confirmText: '停用' }),
    )
    expect(toast.success.mock.calls[0]?.[0]).toContain('energy_log.pred')
  })

  /** 验证单条停用或解绑拒绝确认时不提交写请求。 */
  it('单条停用或解除公式绑定前弹出危险确认，取消确认不发起写请求', async () => {
    toaster()
    const ask = asker(false)
    const update = vi.spyOn(modeling, 'updateModelingBinding')
    const remove = vi.spyOn(modeling, 'deleteModelingBinding')
    const ops = host(() => useBindingOps(vi.fn()))

    await ops.update('b1', { is_enabled: false })
    await ops.unbind('b1')

    expect(ask).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ danger: true, confirmText: '停用' }),
    )
    expect(ask).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ danger: true, confirmText: '解绑' }),
    )
    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  /** 验证单条启用公式绑定无需二次确认。 */
  it('单条启用公式绑定直接提交而不弹出确认框', async () => {
    const toast = toaster()
    const ask = asker(false)
    const update = vi
      .spyOn(modeling, 'updateModelingBinding')
      .mockResolvedValue(impact())
    const ops = host(() => useBindingOps(vi.fn()))

    await ops.update('b1', { is_enabled: true })

    expect(ask).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledWith('b1', { is_enabled: true })
    expect(toast.success.mock.calls[0]?.[0]).toContain('energy_log.pred')
  })

  /** 验证解绑失败时提示错误且不触发刷新回调。 */
  it('接口失败时弹一次，并且不去刷新列表', async () => {
    const toast = toaster()
    asker(true)
    vi.spyOn(modeling, 'deleteModelingBinding').mockRejectedValue(
      new Error('没权限'),
    )
    const done = vi.fn()
    const ops = host(() => useBindingOps(done))

    await ops.unbind('b1')

    expect(toast.error).toHaveBeenCalledOnce()
    expect(toast.success).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
    expect(ops.isBusy.value).toBe(false)
  })

  /** 验证解绑成功时提示已解绑文案。 */
  it('解绑成功给一句「已解绑」', async () => {
    const toast = toaster()
    asker(true)
    vi.spyOn(modeling, 'deleteModelingBinding').mockResolvedValue(undefined)
    const ops = host(() => useBindingOps(vi.fn()))

    await ops.unbind('b1')

    expect(toast.success).toHaveBeenCalledWith('已解绑')
  })
})
