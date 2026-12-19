/**
 * @fileoverview 守锚点层的契约：只建可见锚点、读数取不到时显示占位符而不是空白、
 * 标签文本只走 textContent（不给注入留口子）、dispose 连 CSS2D 的 DOM 一起带走。
 */
import type {
  TwinAnchor,
  TwinVisibilityRule,
  TwinAnchorValues,
} from '@dt/twin-config'
import * as THREE from 'three'
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AnchorLayer } from '../src/anchorLayer'

let hosts: HTMLElement[] = []
let layers: AnchorLayer[] = []

function host(): HTMLElement {
  const element = document.createElement('div')
  element.style.setProperty('--accent-primary', '#00cefc')
  document.body.append(element)
  hosts.push(element)
  return element
}

function layerOn(element: HTMLElement | null): AnchorLayer {
  const layer = new AnchorLayer(element)
  layers.push(layer)
  return layer
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const layer of layers) layer.dispose()
  layers = []
  for (const element of hosts) element.remove()
  hosts = []
})

function anchor(overrides: Partial<TwinAnchor> = {}): TwinAnchor {
  return {
    id: 'a1',
    name: '出口温度',
    position: [1, 2, 3],
    label: '',
    unit: '℃',
    decimals: 1,
    visibility: visibility(true),
    ...overrides,
  }
}

/** 只置基线显隐的一份规则；距离那几条不在本层的关注范围里。 */
function visibility(visible: boolean): TwinVisibilityRule {
  return { visible, hideBelow: null, hideAbove: null, fade: null }
}

function labelTexts(layer: AnchorLayer): string[] {
  return layer.group.children
    .filter(
      (child): child is THREE.Object3D & { element: HTMLElement } =>
        'element' in child,
    )
    .map((child) => child.element.textContent ?? '')
}

describe('部件读数入口', () => {
  it('目标存在时可点，异常读数恢复后解除强调，重建时移除旧入口', () => {
    const layer = layerOn(host())
    const open = vi.fn()
    const a = anchor({ detailPartId: 'compressor', alertValue: '故障' })
    layer.build([a], new Map([['compressor', open]]))
    const label = layer.group.children.find(
      (o): o is CSS2DObject => o instanceof CSS2DObject,
    )
    const button = label?.element.querySelector('button')
    expect(button).toBeTruthy()
    button?.click()
    expect(open).toHaveBeenCalledTimes(1)
    layer.setValues({ [a.id]: { value: '故障' } })
    expect(button?.dataset.alert).toBe('true')
    layer.setValues({ [a.id]: { value: '运行' } })
    expect(button?.dataset.alert).toBeUndefined()
    layer.build([a])
    button?.click()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('数值、布尔与大小写不敏感字符串读数均可触发并解除锚点告警', () => {
    const layer = layerOn(host())
    layer.build([
      anchor({ id: 'a-num', name: '故障码', alertValue: '1' }),
      anchor({ id: 'a-zero', name: '停机位', alertValue: '0' }),
      anchor({ id: 'a-bool', name: '报警开关', alertValue: 'true' }),
      anchor({ id: 'a-bool-num', name: '故障信号', alertValue: '1' }),
      anchor({ id: 'a-str', name: '状态', alertValue: 'ALARM' }),
    ])
    const badges = (): HTMLElement[] =>
      layer.group.children
        .filter((child): child is CSS2DObject => child instanceof CSS2DObject)
        .map((child) => child.element.firstElementChild as HTMLElement)

    layer.setValues({
      'a-num': { value: 1 },
      'a-zero': { value: 0 },
      'a-bool': { value: true },
      'a-bool-num': { value: true },
      'a-str': { value: ' alarm ' },
    })
    expect(badges().map((badge) => badge.dataset.alert)).toEqual([
      'true',
      'true',
      'true',
      'true',
      'true',
    ])

    layer.setValues({
      'a-num': { value: 0 },
      'a-zero': { value: 1 },
      'a-bool': { value: false },
      'a-bool-num': { value: false },
      'a-str': { value: 'ok' },
    })
    expect(badges().map((badge) => badge.dataset.alert)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })
})

describe('建锚点', () => {
  it('每个可见锚点建一个小球加一张标签', () => {
    const layer = layerOn(host())

    layer.build([anchor(), anchor({ id: 'a2', name: '回水温度' })])

    expect(layer.group.children).toHaveLength(4)
  })

  it('不可见的锚点一个对象都不建', () => {
    const layer = layerOn(host())

    layer.build([anchor({ visibility: visibility(false) })])

    expect(layer.group.children).toHaveLength(0)
  })

  it('小球落在锚点的世界坐标上', () => {
    const layer = layerOn(host())

    layer.build([anchor()])
    const dot = layer.group.children.find(
      (child): child is THREE.Mesh => child instanceof THREE.Mesh,
    )

    expect(dot?.position.toArray()).toEqual([1, 2, 3])
  })

  it('小球取 token 色，宿主拿不到 token 时用装饰兜底色', () => {
    const themed = layerOn(host())
    const bare = layerOn(null)

    themed.build([anchor()])
    bare.build([anchor()])
    const themedDot = themed.group.children[0] as THREE.Mesh
    const bareDot = bare.group.children[0] as THREE.Mesh

    expect(
      (themedDot.material as THREE.MeshBasicMaterial).color.getHexString(),
    ).toBe('00cefc')
    expect(
      (bareDot.material as THREE.MeshBasicMaterial).color.getHexString(),
    ).toBe('00cefc')
  })

  it('重建时先清干净，旧锚点的材质随之释放', () => {
    const layer = layerOn(host())
    layer.build([anchor(), anchor({ id: 'a2' })])
    const stale = layer.group.children[0] as THREE.Mesh
    const materialDispose = vi.spyOn(
      stale.material as THREE.Material,
      'dispose',
    )

    layer.build([anchor()])

    expect(layer.group.children).toHaveLength(2)
    expect(materialDispose).toHaveBeenCalledTimes(1)
  })
})

describe('读数', () => {
  it('没有值时显示占位符，不留空白', () => {
    const layer = layerOn(host())

    layer.build([anchor()])

    expect(labelTexts(layer)).toEqual(['出口温度—'])
  })

  it('注入值后按小数位与单位成文', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setValues({ a1: { value: 36.456 } })

    expect(labelTexts(layer)).toEqual(['出口温度36.5 ℃'])
  })

  // ⚠ 前缀拼进强调色的读数里，会和锚点名连成一串「罐顶罐温 26.5 ℃」
  it('读数前缀单独成一节，不混进强调色的读数里', () => {
    const layer = layerOn(host())
    layer.build([anchor({ name: '罐顶', label: '罐温' })])

    layer.setValues({ a1: { value: 26.48 } })

    const element = layer.group.children.find(
      (child): child is THREE.Object3D & { element: HTMLElement } =>
        'element' in child,
    )?.element
    // ⚠ CSS2D 渲染器逐帧改根元素的 display：排版必须挂在里层，否则 gap 被冲掉
    const row = element?.firstElementChild
    expect(row instanceof HTMLElement && row.style.display).toBe('flex')
    const parts = [...(row?.children ?? [])].map((child) => child.textContent)
    expect(parts).toEqual(['罐顶', '罐温', '26.5 ℃'])
  })

  it('有值但拼不出任何文本时也给占位符，不留空白', () => {
    const layer = layerOn(host())
    layer.build([anchor({ name: '', label: '', unit: '', decimals: null })])

    layer.setValues({ a1: { value: null } })

    expect(labelTexts(layer)).toEqual(['—'])
  })

  it('这一批没带这个锚点时退回占位符', () => {
    const layer = layerOn(host())
    layer.build([anchor()])
    layer.setValues({ a1: { value: 36.456 } })

    layer.setValues({})

    expect(labelTexts(layer)).toEqual(['出口温度—'])
  })

  it('锚点名与单位只进 textContent，标记不会被当成 HTML', () => {
    const layer = layerOn(host())

    layer.build([anchor({ name: '<img src=x onerror=alert(1)>' })])
    layer.setValues({ a1: { value: 1 } })
    const label = layer.group.children.find(
      (child): child is THREE.Object3D & { element: HTMLElement } =>
        'element' in child,
    )

    expect(label?.element.querySelector('img')).toBeNull()
    expect(label?.element.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('重建之前注入的值不会串到新锚点上', () => {
    const layer = layerOn(host())
    layer.build([anchor()])
    layer.setValues({ a1: { value: 36.456 } })

    layer.build([anchor({ id: 'a2', name: '回水温度' })])

    expect(labelTexts(layer)).toEqual(['回水温度—'])
  })

  it('绑定 pending、error 或空读数时显示占位符且不残留单位、不误触发告警', () => {
    const layer = layerOn(host())
    layer.build([
      anchor({ id: 'a-pending', name: '入口', unit: '℃', alertValue: '故障' }),
      anchor({ id: 'a-error', name: '出口', unit: '℃', alertValue: '故障' }),
      anchor({ id: 'a-empty', name: '回水', unit: '℃' }),
    ])
    layer.setValues({
      'a-pending': { value: '故障', state: 'pending' },
      'a-error': { value: '故障', state: 'error' },
      'a-empty': { value: null, state: 'ok' },
    })

    expect(labelTexts(layer)).toEqual(['入口—', '出口—', '回水—'])
    const badges = layer.group.children
      .filter((child): child is CSS2DObject => child instanceof CSS2DObject)
      .map((child) => child.element.firstElementChild)
    expect(
      badges[0] instanceof HTMLElement && badges[0].dataset.slotState,
    ).toBe('pending')
    expect(badges[0] instanceof HTMLElement && badges[0].dataset.alert).toBe(
      undefined,
    )
    expect(
      badges[1] instanceof HTMLElement && badges[1].dataset.slotState,
    ).toBe('error')
    expect(badges[1] instanceof HTMLElement && badges[1].dataset.alert).toBe(
      undefined,
    )
  })

  it('陈旧读数保留最后已知文本并标 data-stale 与虚线边框，恢复新鲜后清除', () => {
    const layer = layerOn(host())
    const open = vi.fn()
    layer.build(
      [
        anchor({ id: 'a1', name: '出口温度', unit: '℃' }),
        anchor({
          id: 'a2',
          name: '主机状态',
          unit: '',
          detailPartId: 'comp',
          alertValue: '故障',
        }),
      ],
      new Map([['comp', open]]),
    )
    layer.setValues({
      a1: { value: 36.456, state: 'ok', isStale: true },
      a2: { value: '故障', state: 'ok', isStale: true },
    })

    expect(labelTexts(layer)).toEqual(['出口温度36.5 ℃', '主机状态故障'])
    const badges = layer.group.children
      .filter((child): child is CSS2DObject => child instanceof CSS2DObject)
      .map((child) => child.element.firstElementChild as HTMLElement)
    expect(badges[0]?.dataset.stale).toBe('on')
    expect(badges[0]?.style.borderStyle).toBe('dashed')
    expect(badges[0]?.title).toContain('过期')
    expect(badges[1]?.dataset.stale).toBe('on')
    expect(badges[1]?.dataset.alert).toBe('true')
    expect(badges[1]?.title).toContain('过期')

    layer.setValues({
      a1: { value: 36.456, state: 'ok' },
      a2: { value: '运行', state: 'ok' },
    })
    expect(badges[0]?.dataset.stale).toBeUndefined()
    expect(badges[0]?.style.borderStyle).toBe('solid')
    expect(badges[0]?.title).toBe('')
    expect(badges[1]?.dataset.stale).toBeUndefined()
    expect(badges[1]?.dataset.alert).toBeUndefined()
    expect(badges[1]?.title).toBe('打开部件详情')
  })
})

describe('尺寸与释放', () => {
  it('小球尺寸跟模型体量走，并按上下限夹取', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setWorldScale(100)
    const dot = layer.group.children[0] as THREE.Mesh

    expect(dot.scale.x).toBeCloseTo(0.6, 6)
  })

  it('体量取不到时按 1 算，落到半径下限', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setWorldScale(Number.NaN)
    const dot = layer.group.children[0] as THREE.Mesh

    expect(dot.scale.x).toBeCloseTo(0.02, 6)
  })

  it('标签跟着小球抬高，不压在球上', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setWorldScale(100)
    const label = layer.group.children[1]

    expect(label?.position.y).toBeCloseTo(3.32, 2)
  })

  it('释放时几何与材质逐个 dispose，标签的 DOM 一并摘走', () => {
    const layer = layerOn(host())
    layer.build([anchor()])
    const dot = layer.group.children[0] as THREE.Mesh
    const label = layer.group.children[1] as THREE.Object3D & {
      element: HTMLElement
    }
    document.body.append(label.element)
    const geometryDispose = vi.spyOn(dot.geometry, 'dispose')
    const materialDispose = vi.spyOn(dot.material as THREE.Material, 'dispose')

    layer.dispose()

    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
    expect(label.element.parentElement).toBeNull()
    expect(layer.group.children).toHaveLength(0)
  })

  it('没有锚点时释放不抛错', () => {
    const layer = layerOn(host())

    expect(() => {
      layer.dispose()
    }).not.toThrow()
  })

  it('没有锚点时注入值不抛错', () => {
    const layer = layerOn(host())
    const values: TwinAnchorValues = { a1: { value: 1 } }

    expect(() => {
      layer.setValues(values)
    }).not.toThrow()
  })
})
