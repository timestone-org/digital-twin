/** @fileoverview 部件详情弹窗的数据卡片、装配栏切换、独立三维预览、机位配置与资源释放契约。 */
import { normalizeTwinConfig, type TwinPart } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import {
  createHeadlessRenderer,
  type HeadlessRenderer,
} from '../src/testing/createHeadlessRenderer'
import TwinPartModal from '../src/TwinPartModal.vue'
import type { SceneRendererFactory } from '../src/sceneCore'

/**
 * 规范化测试用部件配置数组。
 * @param raw 原始部件配置列表
 */
function partsOf(raw: Record<string, unknown>[]): TwinPart[] {
  return normalizeTwinConfig({ parts: raw }).parts
}

/**
 * 构造单个带默认字段的测试部件。
 * @param over 需要覆盖的部件属性
 */
function partOf(over: Record<string, unknown> = {}): TwinPart {
  const part = partsOf([
    {
      id: 'p1',
      name: '冷水机组',
      detail: { fields: [{ key: 'temp', label: '出水温度', unit: '℃' }] },
      ...over,
    },
  ])[0]
  if (part === undefined) throw new Error('造不出部件')
  return part
}

// 含多层子件的示例机组部件集合
const UNIT = partsOf([
  {
    id: 'unit',
    name: '机组',
    click: { near: 'detail' },
    detail: { fields: [{ key: 'p', label: '总功率' }] },
  },
  {
    id: 'air',
    name: '主机',
    parentId: 'unit',
    detail: { fields: [{ key: 't', label: '排气温度' }] },
  },
  { id: 'rotor', name: '转子', parentId: 'air' },
  {
    id: 'motor',
    name: '电机',
    parentId: 'unit',
    detail: { fields: [{ key: 'i', label: '定子电流' }] },
  },
])

/**
 * 在示例机组中按 ID 获取部件配置。
 * @param id 部件 ID
 */
function partNamed(id: string): TwinPart {
  const part = UNIT.find((item) => item.id === id)
  if (part === undefined) throw new Error(`没有部件 ${id}`)
  return part
}

/**
 * 创建带指定名称的测试网格对象。
 * @param name 网格名称
 */
function meshNamed(name: string): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial(),
  )
  mesh.name = name
  return mesh
}

/** 挂载部件详情弹窗时的可选覆盖参数。 */
interface RenderOver {
  parts?: readonly TwinPart[]
  currentId?: string
  objects?: Record<string, THREE.Object3D[]>
  rendererFactory?: SceneRendererFactory
  editable?: boolean
}

/**
 * 挂载部件详情弹窗测试组件。
 * @param part 当前打开的根部件
 * @param values 字段读数映射
 * @param over 可选挂载覆盖参数
 */
function render(
  part: TwinPart | null = partOf(),
  values: Record<string, { value: unknown }> = {},
  over: RenderOver = {},
) {
  const spare = new Map<string, THREE.Object3D[]>()
  /**
   * 获取指定部件关联的场景对象列表。
   * @param partId 部件 ID
   */
  function objectsOf(partId: string): THREE.Object3D[] {
    if (over.objects !== undefined) return over.objects[partId] ?? []
    const hit = spare.get(partId) ?? [meshNamed(partId)]
    spare.set(partId, hit)
    return hit
  }
  return mount(TwinPartModal, {
    props: {
      part,
      parts: over.parts ?? (part === null ? [] : [part]),
      currentId: over.currentId ?? '',
      values,
      partValues: {},
      objectsOf,
      rendererFactory: over.rendererFactory ?? (() => createHeadlessRenderer()),
      editable: over.editable ?? false,
    },
    attachTo: document.body,
  })
}

/** 获取弹窗当前渲染的全部文本内容。 */
function modalText(): string {
  return document.querySelector('.dt-modal')?.textContent ?? ''
}

/** 获取弹窗数据卡片容器节点。 */
function dataHost(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-test="part-modal-data"]')
}

/** 获取弹窗三维舞台容器节点。 */
function stageHost(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-test="part-modal-stage"]')
}

/** 获取装配栏全部行的显示文本。 */
function railRows(): string[] {
  return Array.from(
    document.querySelectorAll('[data-test^="assembly-row-"]'),
  ).map((row) => row.textContent?.trim() ?? '')
}

/** 创建可手动推进的动画帧调度器。 */
function controlledFrames(): (timeMs?: number) => void {
  let onFrame: FrameRequestCallback | undefined
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(
    (callback) => {
      onFrame = callback
      return 1
    },
  )
  return (timeMs = 0) => onFrame?.(timeMs)
}

/**
 * 从无头渲染记录中提取首帧透视相机。
 * @param renderer 无头渲染器实例
 */
function cameraOf(renderer: HeadlessRenderer): THREE.PerspectiveCamera {
  const camera = renderer.renders[0]?.camera
  if (!(camera instanceof THREE.PerspectiveCamera))
    throw new Error('没有透视相机')
  return camera
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 验证弹窗显隐、标题副标题、宽度样式与关闭事件。 */
describe('弹窗本身', () => {
  /** 验证未传入部件时不渲染弹窗。 */
  it('没有部件时整个不弹', () => {
    render(null)

    expect(document.querySelector('.dt-modal')).toBeNull()
  })

  /** 验证未配置详情标题时回退显示部件名称。 */
  it('标题空着退回部件名', () => {
    render()

    expect(document.querySelector('.dt-modal__title')?.textContent).toBe(
      '冷水机组',
    )
  })

  /** 验证配置了标题和副标题时优先展示配置内容。 */
  it('配了标题与副标题就用配的那一份', () => {
    render(partOf({ detail: { title: '1# 主机', subtitle: '地下二层' } }))

    expect(document.querySelector('.dt-modal__title')?.textContent).toBe(
      '1# 主机',
    )
    expect(modalText()).toContain('地下二层')
  })

  /** 验证弹窗面板宽度按配置生效。 */
  it('宽度按配置给到弹窗面板上', () => {
    render(partOf({ detail: { width: 900 } }))

    expect(
      document.querySelector<HTMLElement>('.dt-modal__panel')?.style.width,
    ).toBe('900px')
  })

  /** 验证表格布局启用大屏弹窗样式。 */
  it('表格布局沿用大屏弹窗外观', () => {
    render(partOf({ detail: { tableLayout: true } }))

    expect(document.querySelector('.dt-modal--dashboard')).not.toBeNull()
  })

  /** 验证点击关闭按钮时上抛 close 事件。 */
  it('关闭键上抛 close', async () => {
    const wrapper = render()

    document
      .querySelector<HTMLElement>('.dt-modal button[aria-label="关闭"]')
      ?.click()
    await nextTick()

    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

/** 验证弹窗数据卡片的读数展示、聚焦、变体与更新策略。 */
describe('数据卡片', () => {
  /** 验证多字段读数区支持键盘聚焦且完整保留字段与读数。 */
  it('多字段读数区可由键盘聚焦，完整保留长名称、读数与参数数量', () => {
    const fields = Array.from({ length: 60 }, (_, index) => ({
      key: `field-${index}`,
      label: `冷却循环系统运行参数-${index}`,
    }))
    const wrapper = render(partOf({ detail: { columns: 4, fields } }), {
      'p1::field-59': { value: '123456789012345678901234567890' },
    })
    const host = dataHost()

    expect(host?.getAttribute('role')).toBe('region')
    expect(host?.getAttribute('aria-label')).toBe('部件读数')
    expect(host?.tabIndex).toBe(0)
    host?.focus()
    expect(document.activeElement).toBe(host)
    expect(host?.querySelectorAll('.twin-panel__row')).toHaveLength(60)
    expect(host?.textContent).toContain('冷却循环系统运行参数-59')
    expect(host?.textContent).toContain('123456789012345678901234567890')
    expect(modalText()).toContain('60 项参数')
    wrapper.unmount()
  })

  /** 验证聚焦读数区时按下 Escape 仍可关闭弹窗。 */
  it('聚焦读数区后按 Escape 仍可关闭弹窗', async () => {
    const wrapper = render()
    dataHost()?.focus()
    dataHost()?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }),
    )
    await nextTick()

    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证字段的标签、读数和单位均正常渲染。 */
  it('字段的标签、读数与单位都画出来', () => {
    render(partOf(), { 'p1::temp': { value: 7.2 } })

    expect(modalText()).toContain('出水温度')
    expect(modalText()).toContain('7.2')
    expect(modalText()).toContain('℃')
  })

  /** 验证字段读数按部件 ID 与字段键隔离取值。 */
  it('取值按 `<部件 id>::<字段 key>`，别的部件的同名字段不串进来', () => {
    render(partOf(), { 'other::temp': { value: 99 } })

    expect(modalText()).not.toContain('99')
  })

  /** 验证弹窗内卡片不重复渲染标题。 */
  it('卡片自己不再画一遍标题', () => {
    render()

    expect(dataHost()?.querySelector('.twin-panel__title')).toBeNull()
  })

  /** 验证卡片风格变体正确应用为类名。 */
  it('风格变体落到卡片的类名上', () => {
    render(partOf({ detail: { variant: 'hud', fields: [{ key: 'temp' }] } }))

    expect(dataHost()?.querySelector('.twin-panel--hud')).not.toBeNull()
  })

  /** 验证仅更新读数时不重建卡片节点。 */
  it('只换值时不重建卡片，读数跟着刷', async () => {
    const wrapper = render(partOf(), { 'p1::temp': { value: 7.2 } })
    const card = dataHost()?.firstElementChild

    await wrapper.setProps({ values: { 'p1::temp': { value: 8.5 } } })

    expect(dataHost()?.firstElementChild).toBe(card)
    expect(modalText()).toContain('8.5')
  })

  /** 验证切换部件时替换标题与卡片且不残留旧读数。 */
  it('换部件时整批换掉，上一份不留在页面上', async () => {
    const next = partOf({ id: 'p2', name: '冷却塔' })
    const wrapper = render(partOf(), { 'p1::temp': { value: 7.2 } })

    await wrapper.setProps({ part: next, parts: [next], values: {} })

    expect(document.querySelector('.dt-modal__title')?.textContent).toBe(
      '冷却塔',
    )
    expect(modalText()).not.toContain('7.2')
  })

  /** 验证无字段配置时显示提示文案而非空卡片。 */
  it('一个字段都没配时给一句话，而不是一张空卡片', () => {
    render(partOf({ detail: { fields: [] } }))

    expect(
      document.querySelector('[data-test="part-modal-no-fields"]'),
    ).not.toBeNull()
    expect(dataHost()?.firstElementChild).toBeFalsy()
    expect(dataHost()?.tabIndex).toBe(-1)
  })
})

/** 验证装配栏层级展示、子件切换与外框尺寸约束。 */
describe('装配栏', () => {
  /** 验证无子件的部件不显示装配栏。 */
  it('这个部件不收子件时整条不摆', () => {
    render()

    expect(document.querySelector('.twin-assembly')).toBeNull()
  })

  /** 验证装配栏按深度优先和文档顺序列出自身与全部后代。 */
  it('列出自己与全部后代，深度优先、同层按文档序', () => {
    render(partNamed('unit'), {}, { parts: UNIT })

    expect(railRows()).toEqual(['机组', '主机', '转子', '电机'])
  })

  /** 验证点击装配栏条目时上抛目标部件 ID。 */
  it('点一行上抛 select，抛的是部件 id', async () => {
    const wrapper = render(partNamed('unit'), {}, { parts: UNIT })

    document
      .querySelector<HTMLElement>('[data-test="assembly-row-motor"]')
      ?.click()
    await nextTick()

    expect(wrapper.emitted('select')).toEqual([['motor']])
  })

  /** 验证选中子件后弹窗标题与卡片切换为该子件内容。 */
  it('看着子件时，标题与卡片都换成它的', () => {
    render(
      partNamed('unit'),
      { 'motor::i': { value: 137 } },
      { parts: UNIT, currentId: 'motor' },
    )

    expect(document.querySelector('.dt-modal__title')?.textContent).toBe('电机')
    expect(modalText()).toContain('定子电流')
    expect(modalText()).toContain('137')
  })

  /** 验证当前件不在装配树内时回退显示根部件。 */
  it('当前件不在这棵装配里时退回打开的那一个', () => {
    render(partNamed('unit'), {}, { parts: UNIT, currentId: 'ghost' })

    expect(document.querySelector('.dt-modal__title')?.textContent).toBe('机组')
    expect(modalText()).toContain('总功率')
  })

  /** 验证弹窗宽度与模型区高度始终遵循打开的根部件配置。 */
  it('弹窗宽度与模型区高度跟着打开的那个部件，不跟当前件', () => {
    const parts = partsOf([
      { id: 'unit', detail: { width: 900, modelHeight: 400 } },
      {
        id: 'air',
        parentId: 'unit',
        detail: { width: 320, modelHeight: 120, fields: [{ key: 't' }] },
      },
    ])
    const root = parts[0]
    if (root === undefined) throw new Error('造不出部件')
    render(root, {}, { parts, currentId: 'air' })

    expect(
      document.querySelector<HTMLElement>('.dt-modal__panel')?.style.width,
    ).toBe('900px')
    expect(
      document
        .querySelector<HTMLElement>('.twin-part-modal')
        ?.style.getPropertyValue('--tp-stage-height'),
    ).toBe('400px')
  })
})

/** 验证弹窗内独立三维舞台的挂载、机位应用、切换与清理。 */
describe('弹窗里那块 3D', () => {
  /** 验证序列化后恢复的详情机位能准确应用到弹窗相机。 */
  it('保存后重新读取的详情机位真正应用到弹窗相机', () => {
    const frame = controlledFrames()
    const config = normalizeTwinConfig({
      parts: [
        {
          id: 'pump',
          detail: {
            view: {
              position: [13, 4, 12],
              target: [11, 1, -2],
              fov: 67,
            },
          },
        },
      ],
    })
    const saved: unknown = JSON.parse(JSON.stringify(config))
    const part = normalizeTwinConfig(saved).parts[0]
    if (part === undefined) throw new Error('没有保存的部件')
    const mesh = meshNamed('pump')
    mesh.position.set(10, 0, 0)
    const renderer = createHeadlessRenderer()
    const wrapper = render(
      part,
      {},
      {
        objects: { pump: [mesh] },
        rendererFactory: () => renderer,
      },
    )

    frame()

    const camera = cameraOf(renderer)
    expect(
      camera.position.distanceTo(new THREE.Vector3(3, 4, 12)),
    ).toBeLessThan(1e-6)
    expect(camera.fov).toBe(67)
    wrapper.unmount()
  })

  /** 验证切换至子件后应用子件机位并释放父件渲染资源。 */
  it('装配栏换到子件后应用子件自己的机位，父件预览资源及时释放', async () => {
    const frame = controlledFrames()
    const parts = partsOf([
      {
        id: 'unit',
        detail: {
          view: {
            position: [18, 4, 5],
            target: [16, 1, 0],
            fov: 55,
          },
        },
      },
      {
        id: 'motor',
        parentId: 'unit',
        detail: {
          view: {
            position: [18, 3, 8],
            target: [21, 0, 0],
            fov: 67,
          },
        },
      },
    ])
    const root = parts[0]
    if (root === undefined) throw new Error('没有父件')
    const unit = meshNamed('unit')
    const motor = meshNamed('motor')
    unit.position.set(10, 0, 0)
    motor.position.set(20, 0, 0)
    const renderers: HeadlessRenderer[] = []
    const wrapper = render(
      root,
      {},
      {
        parts,
        objects: { unit: [unit], motor: [motor] },
        rendererFactory: () => {
          const renderer = createHeadlessRenderer()
          renderers.push(renderer)
          return renderer
        },
      },
    )
    frame()
    const first = renderers[0]
    if (first === undefined) throw new Error('没有父件渲染器')
    expect(
      cameraOf(first).position.distanceTo(new THREE.Vector3(3, 4, 5)),
    ).toBeLessThan(1e-6)
    expect(cameraOf(first).fov).toBe(55)

    await wrapper.setProps({ currentId: 'motor' })
    frame()

    const second = renderers[1]
    if (second === undefined) throw new Error('没有子件渲染器')
    expect(
      cameraOf(second).position.distanceTo(new THREE.Vector3(-2, 3, 8)),
    ).toBeLessThan(1e-6)
    expect(cameraOf(second).fov).toBe(67)
    expect(first.forceContextLossCount).toBe(1)
    wrapper.unmount()
  })

  /** 验证启用模型展示时挂载渲染画布。 */
  it('开着时画布挂进去了', () => {
    render()

    expect(stageHost()?.querySelector('canvas')).not.toBeNull()
  })

  /** 验证关闭模型展示时不创建渲染画布。 */
  it('关掉「画模型」时不起那套场景', () => {
    render(partOf({ detail: { showModel: false } }))

    expect(stageHost()?.querySelector('canvas')).toBeNull()
  })

  /** 验证模型区高度遵循部件配置值。 */
  it('模型区高度按配置给', () => {
    render(partOf({ detail: { modelHeight: 400 } }))

    const body = document.querySelector<HTMLElement>('.twin-part-modal')
    expect(body?.style.getPropertyValue('--tp-stage-height')).toBe('400px')
  })

  /** 验证切换部件时会替换并销毁上一个画布上下文。 */
  it('换部件时先把上一块的上下文丢掉', async () => {
    const next = partOf({ id: 'p2', name: '冷却塔' })
    const wrapper = render()
    const before = stageHost()?.querySelector('canvas')

    await wrapper.setProps({ part: next, parts: [next] })

    expect(stageHost()?.querySelectorAll('canvas')).toHaveLength(1)
    expect(stageHost()?.querySelector('canvas')).not.toBe(before)
  })

  /** 验证父件舞台包含自身及所有后代的对象。 */
  it('父件的舞台摆自己加全部后代的对象', () => {
    const objects = {
      unit: [],
      air: [meshNamed('air')],
      rotor: [meshNamed('rotor')],
      motor: [meshNamed('motor')],
    }
    render(partNamed('unit'), {}, { parts: UNIT, objects })

    expect(stageHost()?.querySelector('canvas')).not.toBeNull()
  })

  /** 验证找不到任何关联模型节点时显示空态提示。 */
  it('说要画模型却一个节点都找不到时说出来', async () => {
    render(partOf(), {}, { objects: {} })
    await nextTick()

    expect(
      document.querySelector('[data-test="part-modal-stage-empty"]'),
    ).not.toBeNull()
  })

  /** 验证卸载弹窗组件时清理卡片与画布内容。 */
  it('卸载时把卡片与画布都收干净', () => {
    const wrapper = render()

    wrapper.unmount()

    expect(document.querySelector('.dt-modal')).toBeNull()
  })
})

/**
 * 按 data-test 名称查找视角操作按钮。
 * @param name data-test 属性值
 */
function viewButton(name: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `[data-test="${name}"]`,
  )
  if (button === null) throw new Error(`没有 ${name} 按钮`)
  return button
}

/** 验证详情弹窗内编辑与保存部件独立视角的行为。 */
describe('在独立弹窗配置视角', () => {
  /** 验证运行态下不显示视角保存与重置按钮。 */
  it('运行态不显示视角写入按钮', () => {
    const wrapper = render()

    expect(modalText()).not.toContain('使用当前视角')
    expect(modalText()).not.toContain('恢复默认视角')
    wrapper.unmount()
  })

  /** 验证隐藏模型时不显示视角写入按钮且不上抛变更事件。 */
  it('隐藏模型时不显示视角写入操作', () => {
    const wrapper = render(
      partOf({ detail: { showModel: false } }),
      {},
      { editable: true },
    )

    expect(document.querySelector('[data-test="part-view-save"]')).toBeNull()
    expect(wrapper.emitted('viewChange')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证编辑模式下可保存当前子件独立视角并支持恢复默认视角。 */
  it('编辑模式保存实际当前子件的独立相机，恢复默认上抛空取景', async () => {
    const frame = controlledFrames()
    const parts = partsOf([
      { id: 'unit' },
      {
        id: 'motor',
        parentId: 'unit',
        detail: {
          view: {
            position: [13, 4, 12],
            target: [11, 1, -2],
            fov: 67,
          },
        },
      },
    ])
    const root = parts[0]
    if (root === undefined) throw new Error('没有父件')
    const mesh = meshNamed('motor')
    mesh.position.set(10, 0, 0)
    const renderer = createHeadlessRenderer()
    const wrapper = render(
      root,
      {},
      {
        editable: true,
        parts,
        currentId: 'motor',
        objects: { motor: [mesh] },
        rendererFactory: () => renderer,
      },
    )
    await nextTick()
    frame()
    expect(viewButton('part-view-save').disabled).toBe(false)
    viewButton('part-view-save').click()

    expect(wrapper.emitted('viewChange')?.[0]).toEqual([
      {
        partId: 'motor',
        view: {
          position: [
            expect.closeTo(13, 5),
            expect.closeTo(4, 5),
            expect.closeTo(12, 5),
          ],
          target: [11, 1, -2],
          fov: 67,
        },
      },
    ])
    viewButton('part-view-reset').click()
    expect(wrapper.emitted('viewChange')?.[1]).toEqual([
      { partId: 'motor', view: null },
    ])
    frame()
    expect(cameraOf(renderer).fov).toBe(45)
    wrapper.unmount()
  })

  /** 验证预览不可用时禁用视角保存与恢复按钮。 */
  it.each([
    { objects: {} },
    { rendererFactory: () => null },
  ] satisfies RenderOver[])('预览不可用时禁用写入按钮 %j', async (over) => {
    const wrapper = render(partOf(), {}, { ...over, editable: true })
    await nextTick()

    expect(viewButton('part-view-save').disabled).toBe(true)
    expect(viewButton('part-view-reset').disabled).toBe(true)
    viewButton('part-view-save').click()
    expect(wrapper.emitted('viewChange')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证进入编辑模式时暂停模型自转且保留原有自转配置。 */
  it('同一个部件进入编辑模式时暂停自转，保留自转配置', async () => {
    const frame = controlledFrames()
    const renderers: HeadlessRenderer[] = []
    const part = partOf({ detail: { autoRotate: true } })
    const wrapper = render(
      part,
      {},
      {
        rendererFactory: () => {
          const renderer = createHeadlessRenderer()
          renderers.push(renderer)
          return renderer
        },
      },
    )
    frame(1)
    frame(1000)
    const normal = renderers[0]?.renders[0]?.scene.children.find((item) =>
      item.getObjectByName('p1'),
    )
    expect(normal?.rotation.y).toBeGreaterThan(0)

    await wrapper.setProps({ editable: true })
    frame(2000)
    frame(3000)

    const editing = renderers[1]?.renders[0]?.scene.children.find((item) =>
      item.getObjectByName('p1'),
    )
    expect(editing?.rotation.y).toBe(0)
    expect(part.detail.autoRotate).toBe(true)
    expect(renderers[0]?.forceContextLossCount).toBe(1)
    wrapper.unmount()
  })
})
