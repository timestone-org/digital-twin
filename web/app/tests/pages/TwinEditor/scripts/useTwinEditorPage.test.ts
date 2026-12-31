/** @fileoverview 孪生编辑器页面的配置加载、重新加载、取消请求与整树保存测试。 */
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
import { removeMissingAnimations } from '@/pages/TwinEditor/scripts/missingAnimations'
import { TWIN_CONFIG_KEY, normalizeTwinConfig } from '@dt/twin-config'
import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'

vi.mock('@/api/dashboard', () => ({
  getDashboard: vi.fn(),
  replaceLayout: vi.fn(),
}))

import { getDashboard, replaceLayout } from '@/api/dashboard'
import { createBinding } from '@/features/dashboard/editorDoc'
import { useTwinEditorPage } from '@/pages/TwinEditor/scripts/useTwinEditorPage'

/**
 * 构造测试用大屏节点对象。
 * @param id 节点标识
 * @param twin 可选孪生配置
 */
function node(id: string, twin?: unknown): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'twin-view',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    zIndex: 0,
    isVisible: true,
    configJson: twin === undefined ? {} : { [TWIN_CONFIG_KEY]: twin },
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 构造测试用大屏载荷对象。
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

const getMock = vi.mocked(getDashboard)
const saveMock = vi.mocked(replaceLayout)

beforeEach(() => {
  getMock.mockReset()
  saveMock.mockReset()
})

/** 测试页面销毁时的资源清理行为。 */
describe('页面关闭', () => {
  /** 验证作用域销毁时取消在途加载请求。 */
  it('作用域结束时把在途的取数一并取消', async () => {
    let seen: AbortSignal | undefined
    getMock.mockImplementation((_id, signal) => {
      seen = signal
      return new Promise(() => undefined)
    })
    const scope = effectScope()
    scope.run(() =>
      useTwinEditorPage(
        () => 'd1',
        () => 'n1',
      ),
    )
    await flushPromises()

    scope.stop()

    expect(seen?.aborted).toBe(true)
  })
})

/** 测试重新加载行为。 */
describe('重新加载', () => {
  /** 验证重新加载会丢弃本地草稿并拉取最新配置。 */
  it('丢掉本地草稿，按服务端最新那一版重读', async () => {
    getMock.mockResolvedValue(
      payload([node('n1', { anchors: [{ id: 'a1' }] })]),
    )
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()
    page.doc.value?.commit({
      ...normalizeTwinConfig({}),
    })
    getMock.mockResolvedValue(
      payload([node('n1', { anchors: [{ id: 'a1' }, { id: 'a2' }] })]),
    )

    await page.reload()
    await flushPromises()

    expect(page.doc.value?.config.value.anchors).toHaveLength(2)
    expect(page.doc.value?.isDirty.value).toBe(false)
  })
})

/** 测试配置读取与归一化行为。 */
describe('取数', () => {
  /** 验证读取节点孪生配置并补齐默认值。 */
  it('取出节点上那段孪生配置并归一化', async () => {
    getMock.mockResolvedValue(
      payload([node('n1', { anchors: [{ id: 'a1' }] })]),
    )
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )

    await flushPromises()

    expect(page.doc.value?.config.value.anchors).toHaveLength(1)
    expect(page.doc.value?.config.value.anchors[0]?.visibility.visible).toBe(
      true,
    )
  })

  /** 验证节点未配置孪生数据时返回空默认配置。 */
  it('节点上没配过孪生时给一份空配置，不报错', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )

    await flushPromises()

    expect(page.doc.value).not.toBeNull()
    expect(page.doc.value?.config.value.anchors).toEqual([])
  })

  /** 验证目标节点不存在时给出可读错误提示。 */
  it('这张屏上没有这个节点时给一句能看的话', async () => {
    getMock.mockResolvedValue(payload([node('other')]))
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )

    await flushPromises()

    expect(page.doc.value).toBeNull()
    expect(page.error.value).toContain('未找到指定节点')
  })
})

/** 测试页面保存并发控制与脏状态维护。 */
describe('落库', () => {
  /** 验证保存成功后同步服务端回执中的绑定结果。 */
  it('用保存回执同步该节点解绑的旧点位', async () => {
    const configured = node('n1', { anchors: [{ id: 'a1' }] })
    getMock.mockResolvedValue(
      payload([
        {
          ...configured,
          bindings: [
            {
              ...createBinding('n1', 'anchorValues[0].value'),
              sourceKind: 'opcua',
              nodeKey: 'fixture:old_point',
            },
          ],
        },
      ]),
    )
    saveMock.mockResolvedValue({ ...payload([configured]), rowVersion: 8 })
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()

    expect(await page.save()).toBe(true)
    expect(page.doc.value?.bindings.value).toEqual([])
    expect(page.doc.value?.isDirty.value).toBe(false)
  })

  /** 验证保存期间产生的后续编辑仍保持未保存状态。 */
  it.each(['config', 'binding', 'undo'] as const)(
    '保存等待期间的 %s 操作不会被标记为已保存',
    async (operation) => {
      getMock.mockResolvedValue(payload([node('n1')]))
      /** 完成当前挂起的模拟保存请求。 */
      let finishSave: (value: DashboardPayload) => void = () => {
        throw new Error('保存尚未发起')
      }
      saveMock.mockImplementation(
        () => new Promise((resolve) => (finishSave = resolve)),
      )
      const page = useTwinEditorPage(
        () => 'd1',
        () => 'n1',
      )
      await flushPromises()
      const doc = page.doc.value
      if (doc === null) throw new Error('文档未加载')
      const sent = normalizeTwinConfig({ anchors: [{ id: 'sent' }] })
      doc.commitMerged(sent, 'gizmo')
      const pending = page.save()

      if (operation === 'config') {
        doc.commitMerged(
          normalizeTwinConfig({ anchors: [{ id: 'later' }] }),
          'gizmo',
        )
      } else if (operation === 'binding') {
        doc.commitBindings([
          {
            ...createBinding('n1', 'anchorValues[0].value'),
            staticValueJson: 42,
          },
        ])
      } else {
        doc.undo()
      }
      finishSave(payload([node('n1', sent)]))

      expect(await pending).toBe(true)
      const [, input] = saveMock.mock.calls[0] ?? []
      expect(input?.nodes[0]?.config_json[TWIN_CONFIG_KEY]).toMatchObject({
        anchors: [{ id: 'sent' }],
      })
      expect(doc.isDirty.value).toBe(true)
      if (operation === 'binding') expect(doc.bindings.value).toHaveLength(1)
      if (operation === 'undo') doc.redo()
      else doc.undo()
      expect(doc.config.value).toBe(sent)
      expect(doc.bindings.value).toEqual([])
      expect(doc.isDirty.value).toBe(false)
    },
  )

  /** 挂起模拟保存请求并返回手动完成函数。 */
  function holdSaves(): (value: DashboardPayload) => void {
    /** 完成当前挂起的模拟保存请求。 */
    let finishSave: (value: DashboardPayload) => void = () => {
      throw new Error('保存尚未发起')
    }
    saveMock.mockImplementation(
      () => new Promise((resolve) => (finishSave = resolve)),
    )
    return (value) => finishSave(value)
  }

  /** 验证并发保存会复用在途请求结果。 */
  it('上一次保存还没回来时，第二次等它的结果，不另发请求', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const finishSave = holdSaves()
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()

    const first = page.save()
    const second = page.save()
    finishSave(payload([node('n1')]))

    expect(await second).toBe(true)
    expect(await first).toBe(true)
    expect(saveMock).toHaveBeenCalledOnce()
  })

  /** 验证在途保存失败时并发调用方收到相同失败结果。 */
  it('在途那次失败时，等它的调用方拿到同样的失败', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(new Error('boom'))
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()

    const results = await Promise.all([page.save(), page.save()])

    expect(results).toEqual([false, false])
    expect(saveMock).toHaveBeenCalledOnce()
  })

  /** 验证保存期间有新改动时在当前保存完成后补发一次保存。 */
  it('在途那次之后又改过，等完再存一次，改动不会被算成已保存', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    const finishSave = holdSaves()
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()
    const doc = page.doc.value
    if (doc === null) throw new Error('文档没有装上')

    const first = page.save()
    doc.commit({ ...doc.config.value, parts: [] })
    const second = page.save()
    finishSave(payload([node('n1')]))
    await flushPromises()
    expect(saveMock).toHaveBeenCalledTimes(2)
    finishSave(payload([node('n1')]))

    expect(await first).toBe(true)
    expect(await second).toBe(true)
    expect(doc.isDirty.value).toBe(false)
  })

  /** 验证保存请求仅更新目标节点并保留其余节点。 */
  it('把改动写回这个节点，其余节点原样带上', async () => {
    getMock.mockResolvedValue(payload([node('n1'), node('n2')]))
    saveMock.mockResolvedValue(payload([node('n1'), node('n2')]))
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()

    const doc = page.doc.value
    expect(doc).not.toBeNull()
    doc?.commit({ ...doc.config.value, parts: [] })
    await page.save()

    const [, input] = saveMock.mock.calls[0] ?? []
    expect(input?.nodes.map((item) => item.id)).toEqual(['n1', 'n2'])
    expect(input?.expectedVersion).toBe(7)
  })

  /** 验证保存成功后清除文档脏状态。 */
  it('存成功之后不再脏', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockResolvedValue(payload([node('n1')]))
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()
    const doc = page.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), parts: [] })

    const ok = await page.save()

    expect(ok).toBe(true)
    expect(doc?.isDirty.value).toBe(false)
  })

  /** 验证保存失败时返回 false 并保留文档脏状态。 */
  it('存失败时返回 false 且仍然脏着', async () => {
    getMock.mockResolvedValue(payload([node('n1')]))
    saveMock.mockRejectedValue(new Error('boom'))
    const page = useTwinEditorPage(
      () => 'd1',
      () => 'n1',
    )
    await flushPromises()
    const doc = page.doc.value
    doc?.commit({ ...(doc?.config.value ?? {}), parts: [] })

    const ok = await page.save()

    expect(ok).toBe(false)
    expect(doc?.isDirty.value).toBe(true)
  })
})

/** 验证保存前清理缺失动画并提交清理后的配置。 */
it('保存入口先清理缺失动画，实际请求携带清理后的配置', async () => {
  getMock.mockResolvedValue(
    payload([
      node('n1', { model: { animations: { controls: [{ clip: 'gone' }] } } }),
    ]),
  )
  saveMock.mockResolvedValue(payload([node('n1')]))
  const page = useTwinEditorPage(
    () => 'd1',
    () => 'n1',
    (doc) => {
      doc.commit(removeMissingAnimations(doc.config.value, new Set(['gone'])))
    },
  )
  await flushPromises()
  expect(page.doc.value?.config.value.model.animations.controls).toHaveLength(1)
  expect(saveMock).not.toHaveBeenCalled()
  expect(await page.save()).toBe(true)
  const [, input] = saveMock.mock.calls[0] ?? []
  expect(input?.nodes[0]?.config_json[TWIN_CONFIG_KEY]).toMatchObject({
    model: { animations: { controls: [] } },
  })
  expect(page.doc.value?.isDirty.value).toBe(false)
})
