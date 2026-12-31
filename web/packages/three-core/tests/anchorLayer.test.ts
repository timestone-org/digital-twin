/** @fileoverview 锚点层的构建、读数格式化与告警态、安全文本渲染、缩放与资源释放契约。 */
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

/** 创建挂载锚点层样式变量的测试宿主元素。 */
function host(): HTMLElement {
  const element = document.createElement('div')
  element.style.setProperty('--accent-primary', '#00cefc')
  document.body.append(element)
  hosts.push(element)
  return element
}

/**
 * 创建并登记待清理的锚点层实例。
 * @param element 宿主 DOM 元素，无宿主时传 null
 */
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

/**
 * 构造测试用锚点配置对象。
 * @param overrides 需要覆盖的锚点属性
 */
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

/**
 * 构造仅设置基础显隐开关的规则对象。
 * @param visible 是否可见
 */
function visibility(visible: boolean): TwinVisibilityRule {
  return { visible, hideBelow: null, hideAbove: null, fade: null }
}

/**
 * 提取锚点层中全部标签节点的文本内容。
 * @param layer 锚点层实例
 */
function labelTexts(layer: AnchorLayer): string[] {
  return layer.group.children
    .filter(
      (child): child is THREE.Object3D & { element: HTMLElement } =>
        'element' in child,
    )
    .map((child) => child.element.textContent ?? '')
}

/** 验证锚点绑定部件详情入口时的交互与告警状态联动。 */
describe('部件读数入口', () => {
  /** 验证目标存在时入口可点击、异常值触发与恢复告警且重建后解绑旧入口。 */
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

  /** 验证数值、布尔及大小写无关字符串读数都能正确触发和解除告警。 */
  it('数值、布尔与大小写不敏感字符串读数均可触发并解除锚点告警', () => {
    const layer = layerOn(host())
    layer.build([
      anchor({ id: 'a-num', name: '故障码', alertValue: '1' }),
      anchor({ id: 'a-zero', name: '停机位', alertValue: '0' }),
      anchor({ id: 'a-bool', name: '报警开关', alertValue: 'true' }),
      anchor({ id: 'a-bool-num', name: '故障信号', alertValue: '1' }),
      anchor({ id: 'a-str', name: '状态', alertValue: 'ALARM' }),
    ])
    /** 获取当前锚点层中的全部标签内层徽章元素。 */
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

/** 验证锚点对象的创建、坐标定位、配色与重建清理。 */
describe('建锚点', () => {
  /** 验证每个可见锚点会创建标记点与标签两个对象。 */
  it('每个可见锚点建一个小球加一张标签', () => {
    const layer = layerOn(host())

    layer.build([anchor(), anchor({ id: 'a2', name: '回水温度' })])

    expect(layer.group.children).toHaveLength(4)
  })

  /** 验证不可见锚点不会创建任何场景对象。 */
  it('不可见的锚点一个对象都不建', () => {
    const layer = layerOn(host())

    layer.build([anchor({ visibility: visibility(false) })])

    expect(layer.group.children).toHaveLength(0)
  })

  /** 验证标记点位于锚点指定的世界坐标。 */
  it('小球落在锚点的世界坐标上', () => {
    const layer = layerOn(host())

    layer.build([anchor()])
    const dot = layer.group.children.find(
      (child): child is THREE.Mesh => child instanceof THREE.Mesh,
    )

    expect(dot?.position.toArray()).toEqual([1, 2, 3])
  })

  /** 验证标记点优先读取主题强调色并在无宿主时使用兜底色。 */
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

  /** 验证重建锚点层时先清理旧对象并释放其材质。 */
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

/** 验证锚点读数格式化、占位符、安全转义与状态标识。 */
describe('读数', () => {
  /** 验证无读数时展示缺测占位符。 */
  it('没有值时显示占位符，不留空白', () => {
    const layer = layerOn(host())

    layer.build([anchor()])

    expect(labelTexts(layer)).toEqual(['出口温度—'])
  })

  /** 验证注入读数后按配置的小数位与单位输出。 */
  it('注入值后按小数位与单位成文', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setValues({ a1: { value: 36.456 } })

    expect(labelTexts(layer)).toEqual(['出口温度36.5 ℃'])
  })

  /** 验证标签名称、前缀与读数分为独立节点渲染。 */
  it('读数前缀单独成一节，不混进强调色的读数里', () => {
    const layer = layerOn(host())
    layer.build([anchor({ name: '罐顶', label: '罐温' })])

    layer.setValues({ a1: { value: 26.48 } })

    const element = layer.group.children.find(
      (child): child is THREE.Object3D & { element: HTMLElement } =>
        'element' in child,
    )?.element
    const row = element?.firstElementChild
    expect(row instanceof HTMLElement && row.style.display).toBe('flex')
    const parts = [...(row?.children ?? [])].map((child) => child.textContent)
    expect(parts).toEqual(['罐顶', '罐温', '26.5 ℃'])
  })

  /** 验证所有文本字段为空时仍显示占位符。 */
  it('有值但拼不出任何文本时也给占位符，不留空白', () => {
    const layer = layerOn(host())
    layer.build([anchor({ name: '', label: '', unit: '', decimals: null })])

    layer.setValues({ a1: { value: null } })

    expect(labelTexts(layer)).toEqual(['—'])
  })

  /** 验证新批次未包含该锚点时恢复显示占位符。 */
  it('这一批没带这个锚点时退回占位符', () => {
    const layer = layerOn(host())
    layer.build([anchor()])
    layer.setValues({ a1: { value: 36.456 } })

    layer.setValues({})

    expect(labelTexts(layer)).toEqual(['出口温度—'])
  })

  /** 验证锚点名称与单位按纯文本渲染而不解析 HTML 标记。 */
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

  /** 验证重建锚点后旧读数不会串用到新锚点。 */
  it('重建之前注入的值不会串到新锚点上', () => {
    const layer = layerOn(host())
    layer.build([anchor()])
    layer.setValues({ a1: { value: 36.456 } })

    layer.build([anchor({ id: 'a2', name: '回水温度' })])

    expect(labelTexts(layer)).toEqual(['回水温度—'])
  })

  /** 验证 pending、error 或空读数显示占位符且不误触发告警。 */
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

  /** 验证陈旧读数保留末次文本并显示陈旧标识，恢复新鲜后清除。 */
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

/** 验证锚点标记缩放、标签抬高与销毁安全。 */
describe('尺寸与释放', () => {
  /** 验证标记点尺寸随场景体量缩放并受上下限约束。 */
  it('小球尺寸跟模型体量走，并按上下限夹取', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setWorldScale(100)
    const dot = layer.group.children[0] as THREE.Mesh

    expect(dot.scale.x).toBeCloseTo(0.6, 6)
  })

  /** 验证体量数值无效时使用默认缩放下限。 */
  it('体量取不到时按 1 算，落到半径下限', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setWorldScale(Number.NaN)
    const dot = layer.group.children[0] as THREE.Mesh

    expect(dot.scale.x).toBeCloseTo(0.02, 6)
  })

  /** 验证标签高度随标记点尺寸同步抬高。 */
  it('标签跟着小球抬高，不压在球上', () => {
    const layer = layerOn(host())
    layer.build([anchor()])

    layer.setWorldScale(100)
    const label = layer.group.children[1]

    expect(label?.position.y).toBeCloseTo(3.32, 2)
  })

  /** 验证销毁时释放几何材质并从文档移除标签 DOM。 */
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

  /** 验证空锚点层销毁时不会抛错。 */
  it('没有锚点时释放不抛错', () => {
    const layer = layerOn(host())

    expect(() => {
      layer.dispose()
    }).not.toThrow()
  })

  /** 验证空锚点层注入读数时不会抛错。 */
  it('没有锚点时注入值不抛错', () => {
    const layer = layerOn(host())
    const values: TwinAnchorValues = { a1: { value: 1 } }

    expect(() => {
      layer.setValues(values)
    }).not.toThrow()
  })
})
