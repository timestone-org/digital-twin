/**
 * @fileoverview 契约：加载防竞态（乱序返回时只有最后一次能写状态）、
 * 保存必带版本断言、版本冲突（41007）落成「你的版本旧了」而不是静默覆盖
 * （ADR-0012）；其余 409 走普通错误。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
} from '@dt/contracts'
import { registerBuiltinModules } from '@dt/modules'
import { useToast } from '@dt/ui'

import * as dashboardApi from '@/api/dashboard'
import { BizError, TransportError } from '@/api/client'
import {
  VERSION_CONFLICT_MESSAGE,
  useDashboardDoc,
} from '@/composables/useDashboardDoc'
import { toLayoutInput } from '@/features/dashboard/editorDoc'

function payload(id: string, rowVersion = 1): DashboardPayload {
  return {
    id,
    projectId: 'p1',
    name: `大屏 ${id}`,
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {},
    rowVersion,
    schemaVersion: 1,
    isPublic: false,
    createdAt: '',
    updatedAt: '',
    nodes: [],
  }
}

function pointBinding(
  id: string,
  fieldKey: string,
  nodeKey: string,
): BindingPayload {
  return {
    id,
    nodeId: 'twin-node',
    fieldKey,
    sourceKind: 'opcua',
    nodeKey,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
  }
}

function twinNode(bindings: BindingPayload[]): DashboardNodePayload {
  return {
    id: 'twin-node',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'twin-view',
    x: 0,
    y: 0,
    w: 1920,
    h: 1080,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    bindings,
    createdAt: '',
    updatedAt: '',
  }
}

const missingBinding = pointBinding(
  'old-binding',
  'partFieldValues[127].value',
  'source:removed',
)
const liveBinding = pointBinding(
  'live-binding',
  'partFieldValues[128].value',
  'source:live',
)
const missingPoint = {
  field: 'nodes[0].bindings[0].node_key',
  code: 'point_not_found',
  message: '点位不存在',
}

function sourceError(details = [missingPoint]): BizError {
  return new BizError(41011, '绑定来源不合法', 400, 'test', details)
}

/** 手动决定何时返回的假请求。 */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

afterEach(() => {
  vi.restoreAllMocks()
  useToast().clear()
})

describe('加载', () => {
  it('dispose后重新加载可保存新资源，旧回执不结束新资源的忙态', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockImplementation((id) =>
      Promise.resolve(payload(id)),
    )
    const first = deferred<DashboardPayload>()
    const second = deferred<DashboardPayload>()
    vi.spyOn(dashboardApi, 'replaceLayout')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const doc = useDashboardDoc()
    await doc.load('d1')
    const savingA = doc.save({ expectedVersion: 1, nodes: [] })
    doc.dispose()
    expect(doc.saving.value).toBe(false)
    await doc.load('d2')
    const savingB = doc.save({ expectedVersion: 1, nodes: [] })
    first.resolve(payload('d1', 2))
    expect((await savingA)?.id).toBe('d1')
    expect(doc.dashboard.value?.id).toBe('d2')
    expect(doc.saving.value).toBe(true)
    second.resolve(payload('d2', 2))
    expect((await savingB)?.id).toBe('d2')
    expect(doc.saving.value).toBe(false)
  })

  it('旧资源保存失败不写入新资源的冲突或清除新请求忙碌态', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockImplementation((id) =>
      Promise.resolve(payload(id)),
    )
    let reject: (error: unknown) => void = () => undefined
    const b = deferred<DashboardPayload>()
    vi.spyOn(dashboardApi, 'replaceLayout')
      .mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail
        }),
      )
      .mockReturnValueOnce(b.promise)
    const doc = useDashboardDoc()
    await doc.load('d1')
    const savingA = doc.save({ expectedVersion: 1, nodes: [] })
    await doc.load('d2')
    const savingB = doc.save({ expectedVersion: 1, nodes: [] })
    reject(
      new BizError(
        dashboardApi.DASHBOARD_VERSION_CONFLICT_CODE,
        '旧版本',
        409,
        'test',
      ),
    )
    expect(await savingA).toBeNull()
    expect(doc.dashboard.value?.id).toBe('d2')
    expect(doc.saving.value).toBe(true)
    expect(doc.conflict.value).toBeNull()
    b.resolve(payload('d2', 2))
    expect((await savingB)?.id).toBe('d2')
    expect(doc.saving.value).toBe(false)
  })

  it('同资源重载后的新版本不被旧保存倒退，但旧调用仍收到实际成功回执', async () => {
    vi.spyOn(dashboardApi, 'getDashboard')
      .mockResolvedValueOnce(payload('d1', 1))
      .mockResolvedValueOnce(payload('d1', 4))
    const first = deferred<DashboardPayload>()
    vi.spyOn(dashboardApi, 'replaceLayout').mockReturnValueOnce(first.promise)
    const doc = useDashboardDoc()
    await doc.load('d1')
    const version = doc.resourceVersion
    const saving = doc.save({ expectedVersion: 1, nodes: [] })
    await doc.load('d1')
    first.resolve(payload('d1', 2))
    expect((await saving)?.rowVersion).toBe(2)
    expect(doc.dashboard.value?.rowVersion).toBe(4)
    expect(doc.resourceVersion).toBeGreaterThan(version)
  })

  it('取到的大屏写进状态', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload('d1'))
    const doc = useDashboardDoc()

    await doc.load('d1')

    expect(doc.dashboard.value?.id).toBe('d1')
    expect(doc.loading.value).toBe(false)
    expect(doc.error.value).toBeNull()
  })

  it('乱序返回时只有最后一次能写状态', async () => {
    const first = deferred<DashboardPayload>()
    const second = deferred<DashboardPayload>()
    vi.spyOn(dashboardApi, 'getDashboard')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const doc = useDashboardDoc()

    const slow = doc.load('d1')
    const quick = doc.load('d2')
    // 后发的先回，先发的后回——慢的那次不许覆盖新屏
    second.resolve(payload('d2'))
    first.resolve(payload('d1'))
    const [slowResult, quickResult] = await Promise.all([slow, quick])

    expect(doc.dashboard.value?.id).toBe('d2')
    expect(quickResult?.id).toBe('d2')
    expect(slowResult).toBeNull()
  })

  it('被放弃的那次失败了也不写错误', async () => {
    const first = deferred<DashboardPayload>()
    vi.spyOn(dashboardApi, 'getDashboard')
      .mockReturnValueOnce(
        first.promise.then(() => {
          throw new BizError(50000, '炸了', 500, 't')
        }),
      )
      .mockResolvedValueOnce(payload('d2'))
    const doc = useDashboardDoc()

    const slow = doc.load('d1')
    await doc.load('d2')
    first.resolve(payload('d1'))
    await slow

    expect(doc.error.value).toBeNull()
    expect(doc.dashboard.value?.id).toBe('d2')
  })

  it('失败时清掉大屏并给出一句能看的话', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockRejectedValue(
      new BizError(40400, '大屏不存在', 404, 't'),
    )
    const doc = useDashboardDoc()

    const loaded = await doc.load('d1')

    expect(loaded).toBeNull()
    expect(doc.dashboard.value).toBeNull()
    expect(doc.error.value).toBe('大屏不存在')
  })

  it('编辑器重载失败时保留当前大屏，并照常给出错误', async () => {
    vi.spyOn(dashboardApi, 'getDashboard')
      .mockResolvedValueOnce(payload('d1'))
      .mockRejectedValueOnce(new BizError(50000, '暂时不可用', 500, 't'))
    const doc = useDashboardDoc()
    await doc.load('d1')

    const loaded = await doc.load('d1', { retainCurrentOnError: true })

    expect(loaded).toBeNull()
    expect(doc.dashboard.value?.id).toBe('d1')
    expect(doc.error.value).toBe('暂时不可用')
  })

  it('卸载之后返回的那次不再写状态', async () => {
    const first = deferred<DashboardPayload>()
    vi.spyOn(dashboardApi, 'getDashboard').mockReturnValue(first.promise)
    const doc = useDashboardDoc()

    const pending = doc.load('d1')
    doc.dispose()
    first.resolve(payload('d1'))
    await pending

    expect(doc.dashboard.value).toBeNull()
  })
})

describe('保存', () => {
  it('派生槽仍依赖失效点位时禁止自动改接到补位行', async () => {
    registerBuiltinModules()
    const node = {
      ...twinNode([
        { ...missingBinding, fieldKey: 'feedValues[0].text' },
        { ...liveBinding, fieldKey: 'feedValues[1].text' },
        {
          ...liveBinding,
          id: 'derived',
          fieldKey: 'feedValues[1].level',
          sourceKind: 'computed',
          nodeKey: null,
          computeJson: { op: 'sum', inputs: ['feedValues[0].text'] },
        },
      ]),
      moduleType: 'info-feed',
    }
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({
      ...payload('d1'),
      nodes: [node],
    })
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockRejectedValue(sourceError())
    const doc = useDashboardDoc()
    await doc.load('d1')
    await doc.save({ expectedVersion: 1, nodes: toLayoutInput([node]) })
    expect(replace).toHaveBeenCalledTimes(1)
    expect(doc.error.value).toContain('派生')
  })

  it('解除信息流唯一首行后重排其余行和派生引用', async () => {
    registerBuiltinModules()
    const first = { ...missingBinding, fieldKey: 'feedValues[0].text' }
    const last = { ...liveBinding, fieldKey: 'feedValues[1].text' }
    const derived: BindingPayload = {
      ...last,
      id: 'computed',
      fieldKey: 'feedValues[1].level',
      nodeKey: null,
      sourceKind: 'computed',
      computeJson: { op: 'sum', inputs: ['feedValues[1].text'] },
    }
    const node = {
      ...twinNode([first, last, derived]),
      moduleType: 'info-feed',
    }
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({
      ...payload('d1'),
      nodes: [node],
    })
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockRejectedValueOnce(sourceError())
      .mockResolvedValueOnce(payload('d1', 2))
    const doc = useDashboardDoc()
    await doc.load('d1')
    await doc.save({ expectedVersion: 1, nodes: toLayoutInput([node]) })
    const saved = replace.mock.calls[1]?.[1].nodes[0]?.bindings
    expect(saved?.map((b) => b.field_key)).toEqual([
      'feedValues[0].text',
      'feedValues[0].level',
    ])
    expect(saved?.[1]?.compute_json?.['inputs']).toEqual(['feedValues[0].text'])
  })

  it('解除已失效的旧点位绑定后，同版本保存其它修改并提示用户', async () => {
    const loaded = {
      ...payload('d1', 7),
      nodes: [twinNode([missingBinding, liveBinding])],
    }
    const sent = { ...twinNode([missingBinding, liveBinding]), x: 16 }
    const saved = {
      ...payload('d1', 8),
      nodes: [{ ...sent, bindings: [liveBinding] }],
    }
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(loaded)
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockRejectedValueOnce(sourceError())
      .mockResolvedValueOnce(saved)
    const doc = useDashboardDoc()
    await doc.load('d1')

    expect(
      await doc.save({ expectedVersion: 7, nodes: toLayoutInput([sent]) }),
    ).toEqual(saved)

    expect(replace).toHaveBeenCalledTimes(2)
    expect(replace).toHaveBeenLastCalledWith('d1', {
      expectedVersion: 7,
      nodes: toLayoutInput(saved.nodes),
    })
    expect(sent.bindings).toEqual([missingBinding, liveBinding])
    expect(doc.dashboard.value?.nodes[0]?.bindings).toEqual([liveBinding])
    expect(useToast().toasts.value[0]?.message).toContain('1 条')
  })

  it('同次保存按错误路径清理不同节点的旧绑定，重复诊断只计一次', async () => {
    const another = {
      ...missingBinding,
      id: 'second-binding',
      nodeId: 'second-node',
    }
    const primary = twinNode([missingBinding, liveBinding])
    const second = { ...twinNode([another]), id: another.nodeId }
    const loaded = { ...payload('d1'), nodes: [primary, second] }
    const saved = {
      ...payload('d1', 2),
      nodes: [
        { ...primary, bindings: [liveBinding] },
        { ...second, bindings: [] },
      ],
    }
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(loaded)
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockRejectedValueOnce(
        sourceError([
          missingPoint,
          missingPoint,
          { ...missingPoint, field: 'nodes[1].bindings[0].node_key' },
        ]),
      )
      .mockResolvedValueOnce(saved)
    const doc = useDashboardDoc()
    await doc.load('d1')

    expect(
      await doc.save({
        expectedVersion: 1,
        nodes: toLayoutInput(loaded.nodes),
      }),
    ).toEqual(saved)
    expect(replace).toHaveBeenLastCalledWith('d1', {
      expectedVersion: 1,
      nodes: toLayoutInput(saved.nodes),
    })
    expect(useToast().toasts.value[0]?.message).toContain('2 条')
  })

  it.each([
    {
      name: '目录不可用',
      error: new TransportError(503, '目录暂不可用'),
      old: [missingBinding],
      sent: [missingBinding],
    },
    {
      name: '新绑的点位',
      error: sourceError(),
      old: [],
      sent: [missingBinding],
    },
    {
      name: '改绑后选中的点位',
      error: sourceError(),
      old: [{ ...missingBinding, nodeKey: 'source:original' }],
      sent: [missingBinding],
    },
    {
      name: '归档序列',
      error: sourceError([
        { ...missingPoint, field: 'nodes[0].bindings[0].detail_json' },
      ]),
      old: [missingBinding],
      sent: [missingBinding],
    },
    {
      name: '含其它校验错误',
      error: sourceError([
        missingPoint,
        { ...missingPoint, code: 'source_payload_missing' },
      ]),
      old: [missingBinding],
      sent: [missingBinding],
    },
    {
      name: '没有字段明细',
      error: sourceError([]),
      old: [missingBinding],
      sent: [missingBinding],
    },
    {
      name: '诊断越界',
      error: sourceError([
        { ...missingPoint, field: 'nodes[0].bindings[9].node_key' },
      ]),
      old: [missingBinding],
      sent: [missingBinding],
    },
  ])('$name继续提示保存错误，保留原绑定', async ({ error, old, sent }) => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({
      ...payload('d1'),
      nodes: [twinNode(old)],
    })
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockRejectedValue(error)
    const doc = useDashboardDoc()
    await doc.load('d1')

    expect(
      await doc.save({
        expectedVersion: 1,
        nodes: toLayoutInput([twinNode(sent)]),
      }),
    ).toBeNull()
    expect(replace).toHaveBeenCalledTimes(1)
    expect(doc.dashboard.value?.nodes[0]?.bindings).toEqual(old)
    expect(useToast().toasts.value).toHaveLength(0)
  })

  it('保存清理后的布局遇到版本冲突仍停止，不提示解除成功', async () => {
    const original = twinNode([missingBinding, liveBinding])
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue({
      ...payload('d1'),
      nodes: [original],
    })
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockRejectedValueOnce(sourceError())
      .mockRejectedValueOnce(new BizError(41007, '版本冲突', 409, 'test'))
    const doc = useDashboardDoc()
    await doc.load('d1')

    expect(
      await doc.save({ expectedVersion: 1, nodes: toLayoutInput([original]) }),
    ).toBeNull()
    expect(replace).toHaveBeenCalledTimes(2)
    expect(doc.conflict.value).toBe(VERSION_CONFLICT_MESSAGE)
    expect(doc.dashboard.value?.nodes[0]?.bindings).toEqual(original.bindings)
    expect(useToast().toasts.value).toHaveLength(0)
  })

  it('离开原大屏后收到失效诊断时不再发送保存', async () => {
    const original = twinNode([missingBinding])
    vi.spyOn(dashboardApi, 'getDashboard')
      .mockResolvedValueOnce({ ...payload('d1'), nodes: [original] })
      .mockResolvedValueOnce(payload('d2'))
    const pending = deferred<DashboardPayload>()
    const replace = vi.spyOn(dashboardApi, 'replaceLayout').mockReturnValueOnce(
      pending.promise.then(() => {
        throw sourceError()
      }),
    )
    const doc = useDashboardDoc()
    await doc.load('d1')
    const saving = doc.save({
      expectedVersion: 1,
      nodes: toLayoutInput([original]),
    })
    await doc.load('d2')
    pending.resolve(payload('d1'))

    expect(await saving).toBeNull()
    expect(replace).toHaveBeenCalledTimes(1)
    expect(doc.dashboard.value?.id).toBe('d2')
  })

  it('带上当前行版本作为断言', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload('d1', 7))
    const replace = vi
      .spyOn(dashboardApi, 'replaceLayout')
      .mockResolvedValue(payload('d1', 8))
    const doc = useDashboardDoc()
    await doc.load('d1')

    const saved = await doc.save({ expectedVersion: 7, nodes: [] })

    expect(replace).toHaveBeenCalledWith('d1', {
      expectedVersion: 7,
      nodes: [],
    })
    expect(saved?.rowVersion).toBe(8)
    expect(doc.dashboard.value?.rowVersion).toBe(8)
  })

  it('元数据保存也带上当前行版本，别人先改过就撞冲突而不是覆盖', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload('d1', 7))
    const patch = vi
      .spyOn(dashboardApi, 'updateDashboard')
      .mockResolvedValue(payload('d1', 8))
    const doc = useDashboardDoc()
    await doc.load('d1')

    await doc.saveMeta({ name: '改过' })

    expect(patch).toHaveBeenCalledWith('d1', {
      name: '改过',
      expectedVersion: 7,
    })
  })

  it('还没加载出大屏时不发请求', async () => {
    const replace = vi.spyOn(dashboardApi, 'replaceLayout')
    const doc = useDashboardDoc()

    expect(await doc.save({ expectedVersion: 1, nodes: [] })).toBeNull()
    expect(replace).not.toHaveBeenCalled()
  })

  it('版本冲突按码识别，落成「你的版本旧了」而不是普通错误', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload('d1'))
    vi.spyOn(dashboardApi, 'replaceLayout').mockRejectedValue(
      new BizError(
        dashboardApi.DASHBOARD_VERSION_CONFLICT_CODE,
        '版本冲突',
        409,
        't',
      ),
    )
    const doc = useDashboardDoc()
    await doc.load('d1')

    const saved = await doc.save({ expectedVersion: 1, nodes: [] })

    expect(saved).toBeNull()
    expect(doc.conflict.value).toBe(VERSION_CONFLICT_MESSAGE)
    expect(doc.error.value).toBeNull()
  })

  it('HTTP 409 但错误码不是版本冲突时走普通错误，不劝人重新加载', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload('d1'))
    vi.spyOn(dashboardApi, 'replaceLayout').mockRejectedValue(
      new BizError(41005, '这张大屏里已经有同名的键', 409, 't'),
    )
    const doc = useDashboardDoc()
    await doc.load('d1')
    await doc.save({ expectedVersion: 1, nodes: [] })

    expect(doc.error.value).toBe('这张大屏里已经有同名的键')
    expect(doc.conflict.value).toBeNull()
  })

  it('其余失败落成普通错误，冲突标记保持干净', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload('d1'))
    vi.spyOn(dashboardApi, 'replaceLayout').mockRejectedValue(
      new BizError(40010, '节点树成环', 400, 't'),
    )
    const doc = useDashboardDoc()
    await doc.load('d1')
    await doc.save({ expectedVersion: 1, nodes: [] })

    expect(doc.error.value).toBe('节点树成环')
    expect(doc.conflict.value).toBeNull()
  })

  it('保存成功后清掉上一次的冲突提示', async () => {
    vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(payload('d1'))
    vi.spyOn(dashboardApi, 'replaceLayout')
      .mockRejectedValueOnce(new BizError(41007, '冲突', 409, 't'))
      .mockResolvedValueOnce(payload('d1', 2))
    const doc = useDashboardDoc()
    await doc.load('d1')
    await doc.save({ expectedVersion: 1, nodes: [] })
    await doc.save({ expectedVersion: 1, nodes: [] })

    expect(doc.conflict.value).toBeNull()
  })
})
