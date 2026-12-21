/** @fileoverview 孪生编辑器视口拾取、新建放置、机位保存与测距行为的测试。 */
import {
  normalizeTwinConfig,
  type TwinConfig,
  type Vec3,
} from '@dt/twin-config'
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

import {
  createTwinViewportOps,
  type TwinViewportHandle,
} from '@/pages/TwinEditor/scripts/twinViewportOps'
import type { TwinEditorActions } from '@/pages/TwinEditor/scripts/twinEditorActions'
import {
  TWIN_SELECT_MODEL,
  type TwinSelection,
} from '@/pages/TwinEditor/scripts/types'

// 测试用默认孪生配置
const CONFIG = normalizeTwinConfig({
  parts: [{ id: 'part-1', nodes: ['pump'], click: { near: 'detail' } }],
  cameras: [{ id: 'c1' }],
})

const MEASURED = 12.5 // 测试用模拟测距返回值

/** 返回测试用默认相机机位。 */
function pose(): { position: Vec3; target: Vec3; fov: number } {
  return { position: [1, 2, 3], target: [0, 0, 0], fov: 50 }
}

/**
 * 构造模拟视口句柄。
 * @param overrides 需要覆盖的视口句柄方法
 */
function fakeHandle(overrides: Partial<TwinViewportHandle> = {}) {
  return {
    focus: vi.fn(),
    snapshot: vi.fn(pose),
    measureDistance: vi.fn(() => MEASURED),
    stageEl: vi.fn(() => null),
    ...overrides,
  }
}

/**
 * 初始化视口操作控制器与测试依赖。
 * @param initial 初始选中对象
 */
function setup(initial: TwinSelection = { kind: 'parts', id: 'part-1' }) {
  const selection = ref<TwinSelection>(initial)
  const patchConfig = vi.fn()
  const addAt = vi.fn()
  const config: { value: TwinConfig | null } = { value: CONFIG }
  const actions = { patchConfig, addAt } satisfies Pick<
    TwinEditorActions,
    'patchConfig' | 'addAt'
  >
  const ops = createTwinViewportOps({
    config: () => config.value,
    actions: () => actions,
    selection: () => selection.value,
  })
  const handle = fakeHandle()
  ops.viewportRef.value = handle
  return {
    ops,
    patchConfig,
    addAt,
    handle,
    config,
    selection,
  }
}

/** 测试两段式拾取流程。 */
describe('两段式拾取', () => {
  /** 验证未发起拾取时忽略节点回传。 */
  it('没请求过拾取时，视口回来的那一下什么都不改', () => {
    const { ops, patchConfig } = setup()

    ops.onPickNode('pump')

    expect(patchConfig).not.toHaveBeenCalled()
  })

  /** 验证拾取节点名写入发起请求的部件。 */
  it('拾取节点名落到请求它的那个部件上', () => {
    const { ops, patchConfig } = setup()

    ops.requestPick('node')
    ops.onPickNode('tank')

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [
        expect.objectContaining({ id: 'part-1', nodes: ['pump', 'tank'] }),
      ],
    })
  })

  /** 验证重复拾取同一节点不会重复写入。 */
  it('同一个节点点两次不塞两条进去', () => {
    const { ops, patchConfig } = setup()

    ops.requestPick('node')
    ops.onPickNode('pump')

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [expect.objectContaining({ nodes: ['pump'] })],
    })
  })

  /** 验证单次拾取完成后不再响应后续回传。 */
  it('落完一次就结束，第二下不再写回去', () => {
    const { ops, patchConfig } = setup()

    ops.requestPick('node')
    ops.onPickNode('tank')
    ops.onPickNode('valve')

    expect(patchConfig).toHaveBeenCalledTimes(1)
  })

  /** 验证选中单例配置段时无法发起拾取。 */
  it('单例段（没有 id）请求不了拾取', () => {
    const { ops } = setup(TWIN_SELECT_MODEL)

    ops.requestPick('position')

    expect(ops.pickMode.value).toBeNull()
    expect(ops.isPicking.value).toBe(false)
  })

  /** 验证拾取坐标按千分位取整后写回。 */
  it('拾取到的位置按毫单位取整再写回', () => {
    const config = normalizeTwinConfig({ anchors: [{ id: 'a1' }] })
    const { ops, patchConfig, ...rest } = setup({ kind: 'anchors', id: 'a1' })
    rest.config.value = config

    ops.requestPick('position')
    ops.onPickPosition([4.779980630236411, 2, 0.9141729618581067])

    expect(patchConfig).toHaveBeenCalledWith({
      anchors: [expect.objectContaining({ position: [4.78, 2, 0.914] })],
    })
  })

  /** 验证新建实体的拾取坐标按千分位取整。 */
  it('放置新实体用的位置同样取整', () => {
    const { ops, addAt } = setup()

    ops.requestPlace('anchors')
    ops.onPickPosition([1.23456, -0.00049, 7])

    expect(addAt).toHaveBeenCalledWith('anchors', [1.235, 0, 7], undefined)
  })

  /** 验证取消拾取后忽略位置回传。 */
  it('取消之后视口回来的那一下不落', () => {
    const { ops, patchConfig } = setup()

    ops.requestPick('position')
    ops.cancelPick()
    ops.onPickPosition([1, 1, 1])

    expect(patchConfig).not.toHaveBeenCalled()
  })

  /** 验证拾取期间切换选中时作废本次拾取。 */
  it('拾取途中换了选中就作废，不写回原来那个实体', async () => {
    const config = normalizeTwinConfig({
      anchors: [{ id: 'a1' }, { id: 'a2' }],
    })
    const { ops, patchConfig, selection, ...rest } = setup({
      kind: 'anchors',
      id: 'a1',
    })
    rest.config.value = config

    ops.requestPick('position')
    selection.value = { kind: 'anchors', id: 'a2' }
    await nextTick()
    ops.onPickPosition([1, 2, 3])

    expect(patchConfig).not.toHaveBeenCalled()
    expect(ops.isPicking.value).toBe(false)
    expect(ops.pickMode.value).toBeNull()

    selection.value = { kind: 'anchors', id: 'a1' }
    await nextTick()
    expect(ops.isPicking.value).toBe(false)
  })

  /** 验证放置模式下切换选中不作废放置流程。 */
  it('放置途中换了选中不作废：新建的实体本就还不存在', async () => {
    const { ops, addAt, selection } = setup()

    ops.requestPlace('anchors')
    selection.value = TWIN_SELECT_MODEL
    await nextTick()
    ops.onPickPosition([1, 2, 3])

    expect(addAt).toHaveBeenCalledWith('anchors', [1, 2, 3], undefined)
  })

  /** 验证目标实体被删除后忽略拾取回传。 */
  it('实体在拾取途中被删掉时什么都不改', () => {
    const { ops, patchConfig, config } = setup()

    ops.requestPick('node')
    config.value = normalizeTwinConfig({ parts: [] })
    ops.onPickNode('tank')

    expect(patchConfig).not.toHaveBeenCalled()
  })
})

/** 测试先拾取位置再新建实体的流程。 */
describe.each(['anchors', 'panels'] as const)('先点位置再新建 %s', (kind) => {
  /** 验证请求放置后进入位置拾取并按点击坐标新建。 */
  it('请求放置后进入位置拾取，点到哪里就建在哪里', () => {
    const { ops, addAt, patchConfig } = setup()

    ops.requestPlace(kind)
    expect(ops.pickMode.value).toBe('position')
    expect(ops.placementHint.value).toContain('设置新')
    expect(addAt).not.toHaveBeenCalled()

    ops.onPickPosition([3, 2, 1])

    expect(addAt).toHaveBeenCalledWith(kind, [3, 2, 1], undefined)
    expect(patchConfig).not.toHaveBeenCalled()
  })

  /** 验证放置完成后自动退出拾取模式。 */
  it('落完一次就结束，第二下不再新建', () => {
    const { ops, addAt } = setup()

    ops.requestPlace(kind)
    ops.onPickPosition([1, 1, 1])
    ops.onPickPosition([2, 2, 2])

    expect(addAt).toHaveBeenCalledTimes(1)
    expect(ops.placementHint.value).toBeUndefined()
  })

  /** 验证取消放置后不再创建新实体。 */
  it('取消之后视口回来的那一下不新建', () => {
    const { ops, addAt } = setup()

    ops.requestPlace(kind)
    ops.cancelPick()
    ops.onPickPosition([1, 1, 1])

    expect(addAt).not.toHaveBeenCalled()
    expect(ops.placementHint.value).toBeUndefined()
  })

  /** 验证选中单例配置段时仍可发起新建放置。 */
  it('单例段选中时也能请求放置', () => {
    const { ops, addAt } = setup(TWIN_SELECT_MODEL)

    ops.requestPlace(kind)
    ops.onPickPosition([1, 2, 3])

    expect(addAt).toHaveBeenCalledWith(kind, [1, 2, 3], undefined)
  })

  /** 验证普通位置拾取不覆盖默认提示文案。 */
  it('普通位置拾取沿用默认提示', () => {
    const { ops } = setup()

    ops.requestPick('position')

    expect(ops.placementHint.value).toBeUndefined()
  })

  /** 验证放置新建实体归入指定文件夹。 */
  it('新实体归入发起放置时指定的文件夹', () => {
    const { ops, addAt } = setup()

    ops.requestPlace(kind, 'folder')
    ops.onPickPosition([1, 2, 3])

    expect(addAt).toHaveBeenCalledWith(kind, [1, 2, 3], 'folder')
  })

  /** 验证放置模式下忽略模型节点拾取。 */
  it('放置模式不会把模型节点拾取写入当前部件', () => {
    const { ops, addAt, patchConfig } = setup()

    ops.requestPlace(kind)
    ops.onPickNode('tank')

    expect(patchConfig).not.toHaveBeenCalled()
    expect(addAt).not.toHaveBeenCalled()
    expect(ops.pickMode.value).toBe('position')
  })
})

/** 测试连续选择部件节点行为。 */
describe('Shift 连续选择部件节点', () => {
  /** 验证连续选择结果追加至当前部件并去重。 */
  it('把点选和框选结果追加到左侧当前部件并去重', () => {
    const { ops, patchConfig } = setup()

    ops.onSelectNodes(['pump', 'tank', 'valve', 'tank'])

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [
        expect.objectContaining({
          id: 'part-1',
          nodes: ['pump', 'tank', 'valve'],
        }),
      ],
    })
  })

  /** 验证未选中部件时忽略多选节点结果。 */
  it('左侧没有选中部件时不写回任何节点', () => {
    const { ops, patchConfig } = setup(TWIN_SELECT_MODEL)

    ops.onSelectNodes(['tank'])

    expect(patchConfig).not.toHaveBeenCalled()
  })

  /** 验证全部命中已关联节点时不提交空更新。 */
  it('只命中已经关联的节点时不制造空改动', () => {
    const { ops, patchConfig } = setup()

    ops.onSelectNodes(['pump', 'pump'])

    expect(patchConfig).not.toHaveBeenCalled()
  })
})

/** 测试读取与保存视口机位行为。 */
describe('取当前机位', () => {
  /** 验证独立弹窗机位直接保存且保留详情与点击动作。 */
  it('独立弹窗机位直接保存，不读取全局主视口，保留详情和点击动作', () => {
    const { ops, patchConfig, handle } = setup()
    ops.viewportRef.value = null

    ops.savePartDetailView({ partId: 'part-1', view: pose() })

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [
        expect.objectContaining({
          id: 'part-1',
          click: CONFIG.parts[0]?.click,
          detail: { ...CONFIG.parts[0]?.detail, view: pose() },
        }),
      ],
    })
    expect(handle.snapshot).not.toHaveBeenCalled()
  })

  /** 验证部件不存在时跳过详情视角写入。 */
  it('部件不存在时不写入详情取景', () => {
    const { ops, patchConfig } = setup()

    ops.savePartDetailView({ partId: 'missing', view: pose() })

    expect(patchConfig).not.toHaveBeenCalled()
  })

  /** 验证子件视角写入目标子件而不影响父件。 */
  it('装配子件的视角写入子件，页面选中的父件保持原样', () => {
    const { ops, patchConfig, config } = setup()
    config.value = normalizeTwinConfig({
      parts: [{ id: 'part-1' }, { id: 'child', parentId: 'part-1' }],
    })
    const root = config.value.parts[0]

    ops.savePartDetailView({ partId: 'child', view: pose() })

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [
        root,
        expect.objectContaining({
          id: 'child',
          detail: expect.objectContaining({ view: pose() }),
        }),
      ],
    })
  })

  /** 验证恢复默认仅清空目标部件详情视角。 */
  it('独立弹窗恢复默认只清除对应部件视角', () => {
    const { ops, patchConfig } = setup()

    ops.savePartDetailView({ partId: 'part-1', view: null })

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [
        expect.objectContaining({
          detail: { ...CONFIG.parts[0]?.detail, view: null },
          click: CONFIG.parts[0]?.click,
        }),
      ],
    })
  })

  /** 验证当前机位可保存至指定视点。 */
  it('存进视点', () => {
    const { ops, patchConfig } = setup()

    ops.captureCamera('c1')

    expect(patchConfig).toHaveBeenCalledWith({
      cameras: [expect.objectContaining({ id: 'c1', fov: 50 })],
    })
  })

  /** 验证采集视点机位时收敛三维坐标浮点尾数。 */
  it('存进视点时收敛机位与注视点浮点尾数', () => {
    const { ops, patchConfig } = setup()
    ops.viewportRef.value = fakeHandle({
      snapshot: () => ({
        position: [-13.300000190734863, 14.600000381469728, 22.5],
        target: [0, 2.2799999713897705, -0.0000001],
        fov: 35,
      }),
    })

    ops.captureCamera('c1')

    expect(patchConfig).toHaveBeenCalledWith({
      cameras: [
        expect.objectContaining({
          id: 'c1',
          position: [-13.3, 14.6, 22.5],
          target: [0, 2.28, 0],
          fov: 35,
        }),
      ],
    })
  })

  /** 验证当前机位可保存为部件取景快照。 */
  it('存进部件的取景快照', () => {
    const { ops, patchConfig } = setup()

    ops.capturePartView('part-1')

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [
        expect.objectContaining({
          id: 'part-1',
          click: expect.objectContaining({
            viewSource: 'snapshot',
            view: expect.objectContaining({ fov: 50 }),
          }),
        }),
      ],
    })
  })

  /** 验证保存部件取景快照时保留已有点击动作。 */
  it('存取景不动这个部件已经配好的两档动作', () => {
    const { ops, patchConfig } = setup()

    ops.capturePartView('part-1')

    expect(patchConfig).toHaveBeenCalledWith({
      parts: [
        expect.objectContaining({
          click: expect.objectContaining({ near: 'detail' }),
        }),
      ],
    })
  })

  /** 验证视口未挂载时保存机位为空操作。 */
  it('视口还没挂上时什么都不改', () => {
    const { ops, patchConfig } = setup()
    ops.viewportRef.value = null

    ops.captureCamera('c1')

    expect(patchConfig).not.toHaveBeenCalled()
  })
})

/** 测试视口测距行为。 */
describe('测距', () => {
  /** 验证测距透传参考系并返回视口测量结果。 */
  it('把参考系原样交给视口，量出来的数原样带回', () => {
    const { ops, handle } = setup()

    expect(ops.measureDistance('part-center')).toBe(MEASURED)
    expect(handle.measureDistance).toHaveBeenCalledWith('part-center')
  })

  /** 验证视口未挂载时测距返回 null。 */
  it('视口句柄还没有时给 null，不拿 0 顶替', () => {
    const { ops } = setup()
    ops.viewportRef.value = null

    expect(ops.measureDistance('orbit')).toBeNull()
  })
})
