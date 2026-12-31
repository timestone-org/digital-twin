/**
 * @fileoverview 自定义卡片编辑器的加载、配置修改、保存、版本冲突与资源归属契约测试。
 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
} from '@dt/contracts'
import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

vi.mock('@/api/dashboard', async () => {
  const actual =
    await vi.importActual<Record<string, unknown>>('@/api/dashboard')
  return { ...actual, getDashboard: vi.fn(), replaceLayout: vi.fn() }
})

import { BizError } from '@/api/client'
import {
  DASHBOARD_VERSION_CONFLICT_CODE,
  getDashboard,
  replaceLayout,
} from '@/api/dashboard'
import {
  CARD_MISSING_NODE_MESSAGE,
  useCardEditorPage,
} from '@/pages/CardEditor/scripts/useCardEditorPage'

/**
 * 构造测试用大屏节点对象。
 * @param id 节点标识
 * @param config 节点配置 JSON
 */
function node(id: string, config: Record<string, unknown> = {}) {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'data-card',
    x: 0,
    y: 0,
    w: 420,
    h: 220,
    zIndex: 0,
    isVisible: true,
    configJson: config,
    createdAt: '',
    updatedAt: '',
    bindings: [],
  } satisfies DashboardNodePayload
}

/**
 * 构造测试用大屏完整载荷。
 * @param nodes 节点列表
 */
function payload(nodes: DashboardNodePayload[]): DashboardPayload {
  return {
    id: 'd1',
    projectId: 'p1',
    name: '一号屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 7,
    schemaVersion: 1,
    isPublic: false,
    chromeJson: {},
    themeJson: {},
    createdAt: '',
    updatedAt: '',
    nodes,
  }
}

/** 创建可由测试手动兑现的大屏请求。 */
function deferred(): {
  promise: Promise<DashboardPayload>
  settle: (value: DashboardPayload) => void
} {
  /**
   * 兑现挂起的大屏响应。
   * @param value 大屏载荷
   */
  let settle: (value: DashboardPayload) => void = () => undefined
  const promise = new Promise<DashboardPayload>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

const getMock = vi.mocked(getDashboard)
const saveMock = vi.mocked(replaceLayout)

/**
 * 创建指向测试大屏指定节点的卡片编辑器控制器。
 * @param nodeId 目标节点标识
 */
function page(nodeId = 'n1') {
  return useCardEditorPage(
    () => 'd1',
    () => nodeId,
  )
}

beforeEach(() => {
  getMock.mockReset()
  saveMock.mockReset()
})

/** 验证并发保存与切换大屏时的状态归属隔离。 */
describe('保存资源隔离', () => {
  /** 验证保存回执同步兄弟节点绑定同时保留当前卡片新草稿。 */
  it('保存回执清除兄弟节点的旧点位，保留卡片的新草稿', async () => {
    const removed: BindingPayload = {
      id: 'b1',
      nodeId: 'n2',
      fieldKey: 'value',
      sourceKind: 'opcua',
      nodeKey: 'fixture:old_point',
      staticValueJson: null,
      computeJson: null,
      detailJson: null,
      transformJson: null,
      createdAt: '',
      updatedAt: '',
    }
    getMock.mockResolvedValue(
      payload([node('n1'), { ...node('n2'), bindings: [removed] }]),
    )
    const first = deferred()
    saveMock.mockReturnValueOnce(first.promise)
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '已发送' })
    const saving = editor.save()
    editor.setConfig({ title: '新草稿' })
    first.settle({
      ...payload([node('n1', { title: '已发送' }), node('n2')]),
      rowVersion: 8,
    })

    expect(await saving).toBe(true)
    expect(editor.node.value?.configJson).toEqual({ title: '新草稿' })
    expect(editor.dashboard.value?.nodes[1]?.bindings).toEqual([])
    expect(editor.isDirty.value).toBe(true)
  })

  /** 验证保存期间继续编辑时仅推进版本并在下次提交新草稿。 */
  it('同大屏保存A期间编辑B，响应仅推进版本且保持B脏，第二次保存提交B', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const first = deferred()
    saveMock.mockReturnValue(first.promise)
    const editor = page()
    await editor.load()
    editor.setConfig({ title: 'A' })
    const saving = editor.save()
    const duplicate = editor.save()
    expect(saveMock).toHaveBeenCalledTimes(1)
    editor.setConfig({ title: 'B' })
    first.settle({ ...payload([node('n1', { title: 'A' })]), rowVersion: 8 })
    expect(await saving).toBe(true)
    expect(await duplicate).toBe(false)
    expect(editor.node.value?.configJson).toEqual({ title: 'B' })
    expect(editor.isDirty.value).toBe(true)
    saveMock.mockResolvedValueOnce({
      ...payload([node('n1', { title: 'B' })]),
      rowVersion: 9,
    })
    expect(await editor.save()).toBe(true)
    expect(saveMock).toHaveBeenCalledTimes(2)
    expect(saveMock.mock.calls[1]?.[1]).toMatchObject({
      expectedVersion: 8,
      nodes: [{ config_json: { title: 'B' } }],
    })
    expect(editor.isDirty.value).toBe(false)
  })

  /** 验证切到新大屏后旧保存回执不会覆盖或清空新大屏草稿。 */
  it('加载新大屏后旧保存如实成功，但不回填或清新草稿', async () => {
    const id = ref('d1')
    getMock.mockResolvedValueOnce(payload([node('n1')]))
    const first = deferred()
    saveMock.mockReturnValueOnce(first.promise)
    const editor = useCardEditorPage(
      () => id.value,
      () => 'n1',
    )
    await editor.load()
    editor.setConfig({ title: 'A' })
    const saving = editor.save()
    id.value = 'd2'
    getMock.mockResolvedValueOnce({
      ...payload([{ ...node('n1'), dashboardId: 'd2' }]),
      id: 'd2',
    })
    await editor.load()
    editor.setConfig({ title: 'B' })
    first.settle({ ...payload([node('n1', { title: 'A' })]), rowVersion: 8 })
    expect(await saving).toBe(true)
    expect(editor.node.value?.dashboardId).toBe('d2')
    expect(editor.node.value?.configJson).toEqual({ title: 'B' })
    expect(editor.isDirty.value).toBe(true)
  })
})

/** 验证卡片节点加载与竞态丢弃行为。 */
describe('取数', () => {
  /** 验证成功加载后返回目标节点与其配置。 */
  it('取出这个节点，配置原样在手上', async () => {
    getMock.mockResolvedValue(payload([node('n1', { title: '甲' })]))
    const editor = page()

    await editor.load()

    expect(editor.node.value?.id).toBe('n1')
    expect(editor.node.value?.configJson).toEqual({ title: '甲' })
    expect(editor.error.value).toBeNull()
    expect(editor.loading.value).toBe(false)
  })

  /** 验证目标节点不存在时给出明确的缺失提示。 */
  it('这张屏上没有这个节点时给一句能看的话', async () => {
    getMock.mockResolvedValue(payload([node('other')]))
    const editor = page()

    await editor.load()

    expect(editor.node.value).toBeNull()
    expect(editor.error.value).toBe(CARD_MISSING_NODE_MESSAGE)
  })

  /** 验证加载失败时暴露错误状态并结束加载。 */
  it('取数失败时把错误摆出来，而不是空白页', async () => {
    getMock.mockRejectedValue(new Error('boom'))
    const editor = page()

    await editor.load()

    expect(editor.error.value).not.toBeNull()
    expect(editor.loading.value).toBe(false)
  })

  /** 验证大屏标识为空时不发起加载请求。 */
  it('屏 id 还没解析出来时不发请求', async () => {
    const editor = useCardEditorPage(
      () => '',
      () => 'n1',
    )

    await editor.load()

    expect(getMock).not.toHaveBeenCalled()
  })

  /** 验证快速切换节点时迟到的旧响应不会覆盖新文档。 */
  it('快速切节点时旧响应不覆盖新文档', async () => {
    const first = deferred()
    const second = deferred()
    getMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const nodeId = ref('n1')
    const editor = useCardEditorPage(
      () => 'd1',
      () => nodeId.value,
    )

    void editor.load()
    nodeId.value = 'n2'
    void editor.load()
    second.settle(
      payload([node('n1', { title: '甲' }), node('n2', { title: '乙' })]),
    )
    await flushPromises()
    first.settle(
      payload([node('n1', { title: '旧' }), node('n2', { title: '旧' })]),
    )
    await flushPromises()

    expect(editor.node.value?.configJson).toEqual({ title: '乙' })
  })

  /** 验证销毁控制器后在途加载响应不会写入状态。 */
  it('作废之后在飞的那一次回来也不写状态', async () => {
    const first = deferred()
    getMock.mockReturnValueOnce(first.promise)
    const editor = page()

    void editor.load()
    editor.dispose()
    first.settle(payload([node('n1')]))
    await flushPromises()

    expect(editor.node.value).toBeNull()
  })
})

/** 验证本地草稿配置更新与脏状态判定。 */
describe('改配置', () => {
  /** 验证仅更新目标节点配置并标记为脏。 */
  it('只换这个节点的 config，别人一字不动', async () => {
    getMock.mockResolvedValue(
      payload([node('n1', { title: '甲' }), node('n2', { title: '乙' })]),
    )
    const editor = page()
    await editor.load()

    editor.setConfig({ title: '改过了' })

    expect(editor.node.value?.configJson).toEqual({ title: '改过了' })
    expect(editor.isDirty.value).toBe(true)
  })

  /** 验证未加载完成前修改配置不会生效。 */
  it('还没读出来就改，什么都不做', () => {
    const editor = page()

    editor.setConfig({ title: '甲' })

    expect(editor.isDirty.value).toBe(false)
  })

  /** 验证刚加载完成的文档保持干净状态。 */
  it('刚读出来时不算脏——用户什么都没动', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const editor = page()

    await editor.load()

    expect(editor.isDirty.value).toBe(false)
  })
})

/** 验证保存整树布局及结果状态更新契约。 */
describe('落库', () => {
  /** 验证保存提交保留同屏其余节点并携带当前行版本。 */
  it('整树替换：同屏其余节点原样带上，且带当前行版本', async () => {
    getMock.mockResolvedValue(payload([node('n1'), node('n2'), node('n3')]))
    saveMock.mockResolvedValue(payload([node('n1'), node('n2'), node('n3')]))
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '改过了' })

    await editor.save()

    const [, input] = saveMock.mock.calls[0] ?? []
    expect(input?.nodes.map((one) => one.id)).toEqual(['n1', 'n2', 'n3'])
    expect(input?.expectedVersion).toBe(7)
  })

  /** 验证保存仅更新目标节点配置且保持兄弟节点配置不变。 */
  it('写回的是新配置，别人的 config 原样不动', async () => {
    getMock.mockResolvedValue(
      payload([node('n1'), node('n2', { title: '乙' })]),
    )
    saveMock.mockResolvedValue(payload([node('n1'), node('n2')]))
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '改过了' })

    await editor.save()

    const [, input] = saveMock.mock.calls[0] ?? []
    expect(input?.nodes.find((one) => one.id === 'n1')?.config_json).toEqual({
      title: '改过了',
    })
    expect(input?.nodes.find((one) => one.id === 'n2')?.config_json).toEqual({
      title: '乙',
    })
  })

  /** 验证保存成功后清除未保存脏标记。 */
  it('存成功之后不再脏', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockResolvedValue(payload([node('n1', { title: '改过了' })]))
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '改过了' })

    expect(await editor.save()).toBe(true)
    expect(editor.isDirty.value).toBe(false)
  })

  /** 验证保存失败时返回失败结果并保留脏标记。 */
  it('存失败时返回 false 且仍然脏着', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(new Error('boom'))
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '改过了' })

    expect(await editor.save()).toBe(false)
    expect(editor.isDirty.value).toBe(true)
  })

  /** 验证未加载数据时按保存不会发出请求。 */
  it('还没读出来就按保存，什么都不发', async () => {
    const editor = page()

    expect(await editor.save()).toBe(false)
    expect(saveMock).not.toHaveBeenCalled()
  })
})

/** 验证保存遇版本冲突时的提示与重载恢复行为。 */
describe('版本冲突', () => {
  /** 验证版本冲突时写入冲突提示并保留未保存状态。 */
  it('版本撞了落在冲突出口上，不静默覆盖', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(
      new BizError(DASHBOARD_VERSION_CONFLICT_CODE, '版本旧了', 409, 't1'),
    )
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '改过了' })

    expect(await editor.save()).toBe(false)
    expect(editor.conflict.value).toContain('重新加载')
    expect(editor.isDirty.value).toBe(true)
  })

  /** 验证重新加载后清除冲突提示与脏标记。 */
  it('重新加载清掉冲突提示', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(
      new BizError(DASHBOARD_VERSION_CONFLICT_CODE, '版本旧了', 409, 't1'),
    )
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '改过了' })
    await editor.save()

    await editor.load()

    expect(editor.conflict.value).toBeNull()
    expect(editor.isDirty.value).toBe(false)
  })
})

/** 验证加载失败与卸载后保存目标的资源归属保护。 */
describe('加载失败的资源归属', () => {
  /** 验证跨大屏加载失败后拒绝保存已离开的旧大屏。 */
  it('跨大屏加载失败后不保存已经离开的旧屏', async () => {
    const id = ref('d1')
    const nodeId = ref('n1')
    getMock
      .mockResolvedValueOnce(payload([node('n1')]))
      .mockRejectedValueOnce(new Error('读取失败'))
    saveMock.mockResolvedValue(payload([node('n1')]))
    const editor = useCardEditorPage(
      () => id.value,
      () => nodeId.value,
    )
    await editor.load()
    editor.setConfig({ title: '甲草稿' })
    id.value = 'd2'
    nodeId.value = 'n2'
    await editor.load()
    expect(editor.node.value).toBeNull()
    expect(await editor.save()).toBe(false)
    expect(saveMock).not.toHaveBeenCalled()
  })

  /** 验证同屏切换节点失败后不会把旧草稿写入新节点。 */
  it('同屏切节点失败不把旧节点草稿接到新节点', async () => {
    const nodeId = ref('n1')
    getMock
      .mockResolvedValueOnce(payload([node('n1'), node('n2')]))
      .mockRejectedValueOnce(new Error('读取失败'))
    saveMock.mockResolvedValue(payload([node('n1'), node('n2')]))
    const editor = useCardEditorPage(
      () => 'd1',
      () => nodeId.value,
    )
    await editor.load()
    editor.setConfig({ title: '甲草稿' })
    nodeId.value = 'n2'
    await editor.load()
    expect(editor.node.value).toBeNull()
    expect(await editor.save()).toBe(false)
    expect(saveMock).not.toHaveBeenCalled()
  })

  /** 验证同一节点重载失败时保留当前草稿并允许显式保存。 */
  it('同一节点重载失败保留当前草稿供明确保存', async () => {
    getMock
      .mockResolvedValueOnce(payload([node('n1')]))
      .mockRejectedValueOnce(new Error('读取失败'))
    saveMock.mockResolvedValue(payload([node('n1', { title: '甲草稿' })]))
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '甲草稿' })
    await editor.load()
    expect(editor.node.value?.configJson).toEqual({ title: '甲草稿' })
    expect(editor.isDirty.value).toBe(true)
    expect(await editor.save()).toBe(true)
  })

  /** 验证已卸载的编辑器实例不再接受保存请求。 */
  it('已卸载文档不再接受保存', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockResolvedValue(payload([node('n1')]))
    const editor = page()
    await editor.load()
    editor.setConfig({ title: '甲草稿' })
    editor.dispose()
    expect(await editor.save()).toBe(false)
    expect(saveMock).not.toHaveBeenCalled()
  })

  /** 验证草稿变更支持撤销与重做，回退至初始版本时清空未保存状态。 */
  it('支持撤销与重做，撤回基线后清空未保存标记', async () => {
    getMock.mockResolvedValue(payload([node('n1', { title: '初始' })]))
    const editor = page()
    await editor.load()
    expect(editor.canUndo.value).toBe(false)
    expect(editor.canRedo.value).toBe(false)

    editor.setConfig({ title: '修改一' })
    editor.setConfig({ title: '修改二' })
    expect(editor.canUndo.value).toBe(true)
    expect(editor.isDirty.value).toBe(true)

    editor.undo()
    expect(editor.node.value?.configJson).toEqual({ title: '修改一' })
    expect(editor.canRedo.value).toBe(true)
    expect(editor.isDirty.value).toBe(true)

    editor.undo()
    expect(editor.node.value?.configJson).toEqual({ title: '初始' })
    expect(editor.canUndo.value).toBe(false)
    expect(editor.isDirty.value).toBe(false)

    editor.redo()
    expect(editor.node.value?.configJson).toEqual({ title: '修改一' })
    expect(editor.isDirty.value).toBe(true)
  })
})
