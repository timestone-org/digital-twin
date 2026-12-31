/**
 * @fileoverview 2D 孪生编辑器页面加载、节点切换竞态保护、保存与版本冲突处理的单元测试。
 */
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
import { TWIN_2D_CONFIG_KEY, TWIN_2D_DEFAULT_CANVAS_HEIGHT } from '@dt/twin2d'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, onUnmounted, ref } from 'vue'

vi.mock('@/api/dashboard', async () => {
  const actual =
    await vi.importActual<Record<string, unknown>>('@/api/dashboard')
  return { ...actual, getDashboard: vi.fn(), replaceLayout: vi.fn() }
})

import {
  DASHBOARD_VERSION_CONFLICT_CODE,
  getDashboard,
  replaceLayout,
} from '@/api/dashboard'
import { BizError } from '@/api/client'
import { createBinding } from '@/features/dashboard/editorDoc'
import { useTwin2dEditorPage } from '@/pages/Twin2dEditor/scripts/useTwin2dEditorPage'

/**
 * 构造包含可选 2D 孪生配置的大屏节点夹具。
 * @param id 节点 ID
 * @param twin2d 可选 2D 孪生配置对象
 */
function node(id: string, twin2d?: unknown): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'twin-2d-view',
    x: 0,
    y: 0,
    w: 640,
    h: 360,
    zIndex: 0,
    isVisible: true,
    configJson: twin2d === undefined ? {} : { [TWIN_2D_CONFIG_KEY]: twin2d },
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 构造包含指定节点列表的大屏载荷夹具。
 * @param nodes 大屏节点列表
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

/** 构造可手动控制完成时机的大屏请求延迟对象。 */
function deferred(): {
  promise: Promise<DashboardPayload>
  settle: (value: DashboardPayload) => void
} {
  /** 占位完成回调，待 Promise 构造时替换为真实 resolve。 */
  let settle: (value: DashboardPayload) => void = () => undefined
  const promise = new Promise<DashboardPayload>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

const getMock = vi.mocked(getDashboard)
const saveMock = vi.mocked(replaceLayout)

/**
 * 创建指向测试大屏与指定节点的编辑器页面控制器。
 * @param nodeId 目标节点 ID
 */
function page(nodeId = 'n1') {
  return useTwin2dEditorPage(
    () => 'd1',
    () => nodeId,
  )
}

beforeEach(() => {
  getMock.mockReset()
  saveMock.mockReset()
})

/** 验证编辑器页面初始取数、配置归一化、缺省尺寸与异常提示。 */
describe('取数', () => {
  /** 验证加载节点配置后会按默认规则补齐归一化字段。 */
  it('取出节点上那段 2D 孪生配置并归一化', async () => {
    getMock.mockResolvedValue(
      payload([node('n1', { canvas: { width: 900 }, nodes: [{ id: 'a' }] })]),
    )
    const editor = page()

    await flushPromises()

    expect(editor.doc.value?.config.value.canvas.width).toBe(900)
    expect(editor.doc.value?.config.value.canvas.height).toBe(
      TWIN_2D_DEFAULT_CANVAS_HEIGHT,
    )
  })

  /** 验证未配置节点按占位比例初始化画布尺寸且不标记为脏。 */
  it('节点上没配过时画布起手就按 1:1 配好，且不算一笔改动', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const editor = page()

    await flushPromises()

    expect(editor.doc.value?.config.value.canvas.width).toBe(614)
    expect(editor.doc.value?.config.value.canvas.height).toBe(346)
    expect(editor.doc.value?.isDirty.value).toBe(false)
  })

  /** 验证未配置节点会创建空文档且无错误。 */
  it('节点上没配过时给一份空配置，不报错', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const editor = page()

    await flushPromises()

    expect(editor.doc.value).not.toBeNull()
    expect(editor.doc.value?.config.value.nodes).toEqual([])
    expect(editor.error.value).toBeNull()
  })

  /** 验证目标节点不存在时置空文档并返回可读错误。 */
  it('这张屏上没有这个节点时给一句能看的话', async () => {
    getMock.mockResolvedValue(payload([node('other')]))
    const editor = page()

    await flushPromises()

    expect(editor.doc.value).toBeNull()
    expect(editor.error.value).toContain('未找到指定节点')
  })

  /** 验证加载请求失败时记录错误并结束加载状态。 */
  it('取数失败时把错误摆出来，而不是空白页', async () => {
    getMock.mockRejectedValue(new Error('boom'))
    const editor = page()

    await flushPromises()

    expect(editor.error.value).not.toBeNull()
    expect(editor.dashboard.value).toBeNull()
    expect(editor.loading.value).toBe(false)
  })

  /** 验证目标占位尺寸与节点宽高保持一致。 */
  it('节点在大屏上的占位尺寸跟着节点走', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const editor = page()

    await flushPromises()

    expect(editor.targetSize.value).toEqual({ width: 640, height: 360 })
  })

  /** 验证数据未返回前占位尺寸为空值。 */
  it('还没读出来时没有占位尺寸', () => {
    getMock.mockResolvedValue(payload([node('n1')]))

    expect(page().targetSize.value).toBeUndefined()
  })
})

/** 验证切换节点时的请求竞态隔离、文档重建与销毁保护。 */
describe('切节点', () => {
  /** 验证迟到的旧节点响应不会覆盖新节点文档。 */
  it('快速切 nodeId 时旧响应不覆盖新文档', async () => {
    const first = deferred()
    const second = deferred()
    getMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const nodeId = ref('n1')
    const editor = useTwin2dEditorPage(
      () => 'd1',
      () => nodeId.value,
    )

    nodeId.value = 'n2'
    await nextTick()
    second.settle(
      payload([
        node('n1', { canvas: { width: 300 } }),
        node('n2', { canvas: { width: 900 } }),
      ]),
    )
    await flushPromises()
    first.settle(
      payload([
        node('n1', { canvas: { width: 300 } }),
        node('n2', { canvas: { width: 900 } }),
      ]),
    )
    await flushPromises()

    expect(editor.node.value?.id).toBe('n2')
    expect(editor.doc.value?.config.value.canvas.width).toBe(900)
  })

  /** 验证切换节点后创建新文档实例且撤销栈不串用。 */
  it('切了节点就整份重建文档态，撤销栈不跨节点', async () => {
    getMock.mockResolvedValue(
      payload([node('n1', { canvas: { width: 300 } }), node('n2')]),
    )
    const nodeId = ref('n1')
    const editor = useTwin2dEditorPage(
      () => 'd1',
      () => nodeId.value,
    )
    await flushPromises()
    const before = editor.doc.value
    before?.commit({ ...before.config.value, nodes: [] })

    nodeId.value = 'n2'
    await nextTick()
    await flushPromises()

    expect(editor.doc.value).not.toBe(before)
    expect(editor.doc.value?.canUndo.value).toBe(false)
  })

  /** 验证销毁控制器后迟到的响应不会写入文档状态。 */
  it('作废之后在飞的那一次回来也不写状态', async () => {
    const first = deferred()
    getMock.mockReturnValueOnce(first.promise)
    const editor = page()

    editor.dispose()
    first.settle(payload([node('n1')]))
    await flushPromises()

    expect(editor.doc.value).toBeNull()
  })
})

/** 验证整树保存、并发编辑判脏、跨屏隔离与错误语义。 */
describe('落库', () => {
  /** 验证保存成功回执会清除已解绑的旧点位并更新干净状态。 */
  it('用保存回执同步该节点解绑的旧点位', async () => {
    const configured = node('n1', { nodes: [{ id: 'pump' }] })
    getMock.mockResolvedValue(
      payload([
        {
          ...configured,
          bindings: [
            {
              ...createBinding('n1', 'nodeStatus[0].status'),
              sourceKind: 'opcua',
              nodeKey: 'fixture:old_point',
            },
          ],
        },
      ]),
    )
    saveMock.mockResolvedValue({ ...payload([configured]), rowVersion: 8 })
    const editor = page()
    await flushPromises()

    expect(await editor.save()).toBe(true)
    expect(editor.doc.value?.bindings.value).toEqual([])
    expect(editor.doc.value?.isDirty.value).toBe(false)
  })

  /** 验证跨大屏切换后迟到的旧屏保存响应不会覆盖新屏状态。 */
  it('跨大屏加载B后迟到的A保存不覆盖B，下一次保存仍写B', async () => {
    const id = ref('d1')
    const first = deferred()
    getMock.mockResolvedValueOnce(payload([node('n1')]))
    saveMock.mockReturnValueOnce(first.promise)
    const editor = useTwin2dEditorPage(
      () => id.value,
      () => 'n1',
    )
    await flushPromises()
    const a = editor.doc.value
    if (a === null) throw new Error('A未加载')
    a.commit({
      ...a.config.value,
      canvas: { ...a.config.value.canvas, width: 800 },
    })
    const savingA = editor.save()
    getMock.mockResolvedValueOnce({
      ...payload([{ ...node('n1'), dashboardId: 'd2' }]),
      id: 'd2',
    })
    id.value = 'd2'
    await flushPromises()
    const b = editor.doc.value
    if (b === null) throw new Error('B未加载')
    b.commit({
      ...b.config.value,
      canvas: { ...b.config.value.canvas, width: 900 },
    })
    first.settle({ ...payload([node('n1')]), rowVersion: 8 })
    expect(await savingA).toBe(true)
    expect(editor.dashboard.value?.id).toBe('d2')
    expect(b.isDirty.value).toBe(true)
    saveMock.mockResolvedValueOnce({
      ...payload([{ ...node('n1'), dashboardId: 'd2' }]),
      id: 'd2',
      rowVersion: 8,
    })
    expect(await editor.save()).toBe(true)
    expect(saveMock.mock.calls[1]?.[0]).toBe('d2')
    expect(
      saveMock.mock.calls[1]?.[1].nodes[0]?.config_json[TWIN_2D_CONFIG_KEY],
    ).toMatchObject({ canvas: { width: 900 } })
    expect(b.isDirty.value).toBe(false)
  })

  /** 验证保存失败时不自动重试且保留保存期间的新增编辑。 */
  it.each([
    new BizError(DASHBOARD_VERSION_CONFLICT_CODE, '旧版本', 409, 'test'),
    new Error('服务不可用'),
  ])('保存失败保留期间的新编辑且不重试：%s', async (failure) => {
    getMock.mockResolvedValue(payload([node('n1')]))
    /** 占位拒绝回调，待 Promise 构造时替换为真实 reject。 */
    let reject: (error: unknown) => void = () => undefined
    saveMock.mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail
      }),
    )
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    if (doc === null) throw new Error('文档未加载')
    doc.commit({
      ...doc.config.value,
      canvas: { ...doc.config.value.canvas, width: 800 },
    })
    const saving = editor.save()
    doc.commit({
      ...doc.config.value,
      canvas: { ...doc.config.value.canvas, width: 900 },
    })
    reject(failure)
    expect(await saving).toBe(false)
    expect(saveMock).toHaveBeenCalledTimes(1)
    expect(doc.config.value.canvas.width).toBe(900)
    expect(doc.isDirty.value).toBe(true)
    expect(editor.saving.value).toBe(false)
    doc.undo()
    expect(doc.config.value.canvas.width).toBe(800)
    expect(doc.isDirty.value).toBe(true)
    doc.redo()
    expect(doc.config.value.canvas.width).toBe(900)
  })

  /** 验证并发重复保存只发出一次请求且脏状态按已发送帧计算。 */
  it('保存未结束时重复保存只发一次，撤销和重做仍按已发送帧判脏', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const first = deferred()
    saveMock.mockReturnValue(first.promise)
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    if (doc === null) throw new Error('文档未加载')
    doc.commit({
      ...doc.config.value,
      canvas: { ...doc.config.value.canvas, width: 800 },
    })
    const saving = editor.save()
    const duplicate = editor.save()
    expect(saveMock).toHaveBeenCalledTimes(1)
    doc.commit({
      ...doc.config.value,
      canvas: { ...doc.config.value.canvas, width: 900 },
    })
    doc.undo()
    first.settle({ ...payload([node('n1')]), rowVersion: 8 })
    expect(await saving).toBe(true)
    expect(await duplicate).toBe(false)
    expect(doc.isDirty.value).toBe(false)
    doc.redo()
    expect(doc.config.value.canvas.width).toBe(900)
    expect(doc.isDirty.value).toBe(true)
  })

  /** 验证保存期间对同字段的后续修改保持脏状态并可继续保存。 */
  it('保存期间继续编辑同一字段，后续草稿仍脏且可再次保存', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const first = deferred()
    saveMock.mockReturnValueOnce(first.promise)
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    if (doc === null) throw new Error('文档未加载')
    doc.commitMerged(
      {
        ...doc.config.value,
        canvas: { ...doc.config.value.canvas, width: 800 },
      },
      'width',
    )
    const saving = editor.save()
    doc.commitMerged(
      {
        ...doc.config.value,
        canvas: { ...doc.config.value.canvas, width: 900 },
      },
      'width',
    )
    first.settle({ ...payload([node('n1')]), rowVersion: 8 })
    expect(await saving).toBe(true)
    expect(doc.config.value.canvas.width).toBe(900)
    expect(doc.isDirty.value).toBe(true)
    saveMock.mockResolvedValue({ ...payload([node('n1')]), rowVersion: 9 })
    expect(await editor.save()).toBe(true)
    expect(saveMock.mock.calls[1]?.[1].expectedVersion).toBe(8)
    expect(
      saveMock.mock.calls[1]?.[1].nodes[0]?.config_json[TWIN_2D_CONFIG_KEY],
    ).toMatchObject({ canvas: { width: 900 } })
    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证保存请求保留同屏其他节点并携带期望版本号。 */
  it('把改动写回这个节点，其余节点原样带上', async () => {
    getMock.mockResolvedValue(payload([node('n1'), node('n2'), node('n3')]))
    saveMock.mockResolvedValue(payload([node('n1'), node('n2'), node('n3')]))
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...doc.config.value, marks: [] })

    await editor.save()

    const [, input] = saveMock.mock.calls[0] ?? []
    expect(input?.nodes.map((item) => item.id)).toEqual(['n1', 'n2', 'n3'])
    expect(input?.expectedVersion).toBe(7)
  })

  /** 验证保存请求仅更新目标节点配置而不改动其他节点配置。 */
  it('写回的那个节点上带着新配置，别人的 config 原样不动', async () => {
    getMock.mockResolvedValue(
      payload([node('n1'), node('n2', { canvas: { width: 300 } })]),
    )
    saveMock.mockResolvedValue(payload([node('n1'), node('n2')]))
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), version: 1, marks: [] })

    await editor.save()

    const [, input] = saveMock.mock.calls[0] ?? []
    const others = input?.nodes.find((item) => item.id === 'n2')
    expect(others?.config_json).toEqual({
      [TWIN_2D_CONFIG_KEY]: { canvas: { width: 300 } },
    })
  })

  /** 验证保存成功后文档转为干净状态。 */
  it('存成功之后不再脏', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockResolvedValue(payload([node('n1')]))
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), marks: [] })

    const ok = await editor.save()

    expect(ok).toBe(true)
    expect(doc?.isDirty.value).toBe(false)
  })

  /** 验证保存失败时返回 false 且保持脏状态。 */
  it('存失败时返回 false 且仍然脏着', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(new Error('boom'))
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), marks: [] })

    const ok = await editor.save()

    expect(ok).toBe(false)
    expect(doc?.isDirty.value).toBe(true)
  })

  /** 验证保存失败独立写入 saveError 而不会覆盖加载错误或清空文档。 */
  it('存失败不算加载失败：文档原样留着，错误另放一处', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(new Error('boom'))
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), marks: [] })

    expect(await editor.save()).toBe(false)

    expect(editor.error.value).toBeNull()
    expect(editor.doc.value).toBe(doc)
    expect(doc?.isDirty.value).toBe(true)
    expect(editor.saveError.value).toBe('请求失败，请重试')
  })

  /** 验证后续保存成功后清空先前的保存错误信息。 */
  it('下一次存成功就清掉上一次的保存错误', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValueOnce(new Error('boom'))
    saveMock.mockResolvedValue(payload([node('n1')]))
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), marks: [] })
    await editor.save()

    expect(await editor.save()).toBe(true)

    expect(editor.saveError.value).toBeNull()
  })

  /** 验证文档未加载时调用保存不发起请求并返回 false。 */
  it('还没读出来就按保存，什么都不发', async () => {
    getMock.mockResolvedValue(payload([node('other')]))
    const editor = page()
    await flushPromises()

    expect(await editor.save()).toBe(false)
    expect(saveMock).not.toHaveBeenCalled()
  })
})

/** 验证保存请求在途时卸载组件的迟到响应隔离。 */
describe('保存期间卸载', () => {
  /** 验证卸载后保存成功或失败均不回填文档或清除脏状态。 */
  it.each(['success', 'failure'])(
    '整树迟到%s不回填文档或清除卸载前草稿',
    async (result) => {
      getMock.mockResolvedValue(payload([node('n1')]))
      /** 占位成功回调，待 Promise 构造时替换为真实 resolve。 */
      let finish: (value: DashboardPayload) => void = () => undefined
      /** 占位失败回调，待 Promise 构造时替换为真实 reject。 */
      let fail: (error: Error) => void = () => undefined
      saveMock.mockReturnValue(
        new Promise((resolve, reject) => {
          finish = resolve
          fail = reject
        }),
      )
      const editor = page()
      await flushPromises()
      const doc = editor.doc.value
      if (doc === null) throw new Error('缺少2D测试文档')
      doc.commit({
        ...doc.config.value,
        canvas: { ...doc.config.value.canvas, width: 800 },
      })
      const host = mount(
        defineComponent({
          /** 注册卸载清理回调并渲染占位节点。 */
          setup() {
            onUnmounted(editor.dispose)
            return () => h('div')
          },
        }),
      )
      const saving = editor.save()
      host.unmount()
      const dashboard = editor.dashboard.value
      if (result === 'success')
        finish({ ...payload([node('n1')]), rowVersion: 8 })
      else fail(new Error('旧请求失败'))
      expect(await saving).toBe(result === 'success')
      expect(editor.dashboard.value).toBe(dashboard)
      expect(doc.isDirty.value).toBe(true)
      expect(editor.error.value).toBeNull()
      expect(editor.saving.value).toBe(false)
    },
  )
})

/** 验证保存版本冲突的提示与重新加载恢复行为。 */
describe('版本冲突', () => {
  /** 验证版本冲突错误进入冲突状态并保留脏标记。 */
  it('版本撞了落在冲突出口上，不静默覆盖', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(
      new BizError(DASHBOARD_VERSION_CONFLICT_CODE, '版本旧了', 409, 't1'),
    )
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), marks: [] })

    const ok = await editor.save()

    expect(ok).toBe(false)
    expect(editor.conflict.value).toContain('重新加载')
    expect(doc?.isDirty.value).toBe(true)
  })

  /** 验证重新加载会清除冲突提示并恢复干净文档。 */
  it('重新加载清掉冲突提示并换一份干净文档', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(
      new BizError(DASHBOARD_VERSION_CONFLICT_CODE, '版本旧了', 409, 't1'),
    )
    const editor = page()
    await flushPromises()
    const doc = editor.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), marks: [] })
    await editor.save()

    await editor.reload()

    expect(editor.conflict.value).toBeNull()
    expect(editor.doc.value?.isDirty.value).toBe(false)
    expect(getMock).toHaveBeenCalledTimes(2)
  })
})
