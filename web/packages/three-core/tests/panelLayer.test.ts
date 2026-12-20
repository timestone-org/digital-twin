/**
 * @fileoverview 验证信息牌层的构建与清理、锚点落点、取值键隔离、变体与 CSS 变量、
 * 模型体量缩放以及朝向控制契约。
 */
import { TWIN_PANEL_VARIANTS } from '@dt/twin-config'
import type { TwinAnchor, TwinPanel, TwinPanelField } from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { PanelSurface } from '../src/panelSurface'
import { PanelLayer } from '../src/panelLayer'

// 默认可见性配置
const VISIBLE = {
  visible: true,
  hideBelow: null,
  hideAbove: null,
  fade: null,
} as const

// 默认卡片样式配置
const STYLE = {
  variant: 'card',
  orient: 'center',
  accent: '--accent-primary',
  background: '',
  width: 0,
  height: 0,
  columns: 1,
  density: 'normal',
  scan: false,
  corners: false,
  grid: false,
  fontScale: 1,
  scale: 1,
  animate: false,
  pulse: false,
} as const

/**
 * 构造测试用信息牌字段配置。
 * @param key 字段键名
 * @param overrides 需要覆盖的字段配置项
 */
function field(key: string, overrides: Partial<TwinPanelField> = {}) {
  return {
    key,
    label: key,
    unit: '',
    prefix: '',
    decimals: null,
    staticText: '',
    kind: 'text',
    min: 0,
    max: 100,
    levels: [],
    ...overrides,
  } satisfies TwinPanelField
}

/**
 * 构造测试用信息牌配置。
 * @param overrides 需要覆盖的信息牌配置项
 */
function panel(overrides: Partial<TwinPanel> = {}): TwinPanel {
  return {
    id: 'p1',
    name: '泵组',
    subtitle: '',
    footnote: '',
    anchorId: '',
    position: [0, 0, 0],
    offset: [0, 0, 0],
    rotation: [0, 0, 0],
    fields: [field('temp')],
    billboard: 'face',
    style: { ...STYLE },
    visibility: { ...VISIBLE },
    ...overrides,
  }
}

/**
 * 构造测试用锚点配置。
 * @param id 锚点标识
 * @param position 锚点世界坐标
 */
function anchor(id: string, position: [number, number, number]): TwinAnchor {
  return {
    id,
    name: id,
    position,
    label: '',
    unit: '',
    decimals: null,
    visibility: { ...VISIBLE },
  }
}

/**
 * 获取信息牌层中的所有卡片挂点元素。
 * @param layer 待检查的信息牌层
 */
function mounts(layer: PanelLayer): HTMLElement[] {
  return layer.group.children
    .filter(
      (child): child is typeof child & { element: HTMLElement } =>
        'element' in child,
    )
    .map((child) => child.element)
}

/**
 * 获取信息牌层中的所有卡片主元素。
 * @param layer 待检查的信息牌层
 */
function cards(layer: PanelLayer): HTMLElement[] {
  return mounts(layer).flatMap((mount) => {
    const card = mount.querySelector('.twin-panel')
    return card instanceof HTMLElement ? [card] : []
  })
}

/**
 * 提取信息牌层中各字段显示的读数文本。
 * @param layer 待检查的信息牌层
 */
function valuesOf(layer: PanelLayer): string[] {
  return cards(layer).flatMap((card) =>
    [...card.querySelectorAll('.twin-panel__value, .twin-panel__num')].map(
      (node) => node.textContent ?? '',
    ),
  )
}

/** 验证优先显示牌面的定位、引线构建及重建时的资源释放行为。 */
it('优先显示的牌面仍定位在设备旁，引线随牌移除并释放资源', () => {
  const layer = new PanelLayer(null)
  const cfg = panel({
    position: [1, 2, 3],
    offset: [0, 1, 0],
    leaderToOrigin: true,
    ignoreModelOcclusion: true,
    style: { ...STYLE, accent: '#56d6eb' },
  })
  layer.build([cfg], [])
  const surface = layer.group.children.find((n) => n instanceof PanelSurface)
  const line = layer.group.children.find((n) => n instanceof THREE.Line)
  expect(surface?.position.toArray()).toEqual([1, 3, 3])
  expect(surface?.proxy.material.depthTest).toBe(false)
  const geometry: unknown = line?.geometry
  const position: unknown =
    geometry instanceof THREE.BufferGeometry
      ? geometry.getAttribute('position')
      : null
  expect(position instanceof THREE.BufferAttribute && position.count).toBe(2)
  if (!line) throw new Error('缺少空间引线')
  const free = vi.spyOn(line.geometry, 'dispose')
  layer.build([panel()], [])
  expect(free).toHaveBeenCalledOnce()
  expect(
    layer.group.children.find((n) => n instanceof PanelSurface)?.proxy.material
      .depthTest,
  ).toBe(true)
  layer.dispose()
})

/** 验证信息牌层的创建、隐藏过滤、重建替换与 DOM 清理。 */
describe('建与清', () => {
  /** 验证单张可见信息牌生成一张卡片。 */
  it('一张牌建一张卡片', () => {
    const layer = new PanelLayer()
    layer.build([panel()], [])

    expect(cards(layer)).toHaveLength(1)
  })

  /** 验证不可见信息牌不会生成卡片。 */
  it('看不见的牌不建卡片', () => {
    const layer = new PanelLayer()
    layer.build([panel({ visibility: { ...VISIBLE, visible: false } })], [])

    expect(cards(layer)).toHaveLength(0)
  })

  /** 验证重建会清空既有卡片而非叠加。 */
  it('重建先清旧的，不叠加', () => {
    const layer = new PanelLayer()
    layer.build([panel({ id: 'p1' }), panel({ id: 'p2' })], [])
    layer.build([panel({ id: 'p3' })], [])

    expect(cards(layer)).toHaveLength(1)
  })

  /** 验证释放信息牌层时从文档中移除已挂载的 DOM。 */
  it('清掉时把 DOM 从页面上摘掉', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const layer = new PanelLayer()
    layer.build([panel()], [])
    const mount = mounts(layer)[0]
    if (mount === undefined) throw new Error('本该建出卡片')
    host.append(mount)

    layer.dispose()

    expect(mount.isConnected).toBe(false)
    host.remove()
  })
})

/** 验证锚点坐标解析、自身坐标及锚点缺失回退规则。 */
describe('落点', () => {
  /** 验证存在锚点时以锚点位置叠加偏移作为落点。 */
  it('锚点优先，并叠上偏移', () => {
    const layer = new PanelLayer()
    layer.build(
      [panel({ anchorId: 'a1', position: [9, 9, 9], offset: [0, 1, 0] })],
      [anchor('a1', [1, 2, 3])],
    )

    expect(layer.group.children[0]?.position.toArray()).toEqual([1, 3, 3])
  })

  /** 验证未绑定锚点时使用信息牌自身坐标。 */
  it('没给锚点时用自己的坐标', () => {
    const layer = new PanelLayer()
    layer.build([panel({ position: [4, 5, 6] })], [])

    expect(layer.group.children[0]?.position.toArray()).toEqual([4, 5, 6])
  })

  /** 验证引用锚点不存在时回退至信息牌自身坐标。 */
  it('锚点找不到时退回自己的坐标，牌不消失', () => {
    const layer = new PanelLayer()
    layer.build([panel({ anchorId: 'gone', position: [7, 0, 0] })], [])

    expect(cards(layer)).toHaveLength(1)
    expect(layer.group.children[0]?.position.toArray()).toEqual([7, 0, 0])
  })
})

/** 验证实时读数键隔离、格式化与缺省回退规则。 */
describe('取值', () => {
  /** 验证不同信息牌的同名字段通过牌 ID 隔离取值。 */
  it('取值键带牌 id，同名字段不互相覆盖', () => {
    const layer = new PanelLayer()
    layer.build(
      [
        panel({ id: 'p1', name: '', fields: [field('temp')] }),
        panel({ id: 'p2', name: '', fields: [field('temp')] }),
      ],
      [],
    )
    layer.setValues({
      'p1::temp': { value: 10 },
      'p2::temp': { value: 20 },
    })

    expect(valuesOf(layer)).toEqual(['10', '20'])
  })

  /** 验证读数按配置拼装前缀、小数位与单位。 */
  it('前缀、单位与小数位一起拼进去', () => {
    const layer = new PanelLayer()
    layer.build(
      [
        panel({
          name: '',
          fields: [field('temp', { prefix: '出口', unit: '℃', decimals: 1 })],
        }),
      ],
      [],
    )
    layer.setValues({ 'p1::temp': { value: 25.46 } })

    expect(valuesOf(layer)).toEqual(['出口 25.5 ℃'])
  })

  /** 验证缺乏实时值时回退显示静态文案。 */
  it('没有实时值时退回静态文案', () => {
    const layer = new PanelLayer()
    layer.build(
      [panel({ name: '', fields: [field('temp', { staticText: '待接入' })] })],
      [],
    )

    expect(valuesOf(layer)).toEqual(['待接入'])
  })

  /** 验证无实时值且无静态文案时显示占位符。 */
  it('两样都没有时说取不到，不留一块空白', () => {
    const layer = new PanelLayer()
    layer.build([panel({ name: '' })], [])

    expect(valuesOf(layer)).toEqual(['—'])
  })

  /** 验证非有限数值回退显示静态文案。 */
  it('非有限数不上屏，退回静态文案', () => {
    const layer = new PanelLayer()
    layer.build(
      [panel({ name: '', fields: [field('temp', { staticText: '待接入' })] })],
      [],
    )
    layer.setValues({ 'p1::temp': { value: Number.NaN } })

    expect(valuesOf(layer)).toEqual(['待接入'])
  })
})

/** 验证用户可控文本的纯文本安全渲染。 */
describe('文本安全', () => {
  /** 验证名称等文本中的尖括号不会被解析为 HTML 标记。 */
  it('标签里的尖括号是文本，不是标记', () => {
    const layer = new PanelLayer()
    layer.build([panel({ name: '<img src=x onerror=alert(1)>' })], [])
    const card = cards(layer)[0]

    expect(card?.querySelector('img')).toBeNull()
    expect(card?.textContent).toContain('<img')
  })
})

/** 验证卡片变体类名与挂点 CSS 变量映射。 */
describe('变体', () => {
  /** 验证配置的变体名映射为卡片样式类。 */
  it('变体名落成 class，样式表才选得中', () => {
    const layer = new PanelLayer()

    layer.build([panel({ style: { ...STYLE, variant: 'hud' } })], [])

    const card = cards(layer)[0]
    expect(card?.classList.contains('twin-panel')).toBe(true)
    expect(card?.classList.contains('twin-panel--hud')).toBe(true)
    layer.dispose()
  })

  /** 验证全部变体均生成对应的独立样式类。 */
  it('八种变体各得各的 class', () => {
    for (const variant of TWIN_PANEL_VARIANTS) {
      const layer = new PanelLayer()
      layer.build([panel({ style: { ...STYLE, variant } })], [])

      expect(
        cards(layer)[0]?.classList.contains(`twin-panel--${variant}`),
      ).toBe(true)
      layer.dispose()
    }
  })

  /** 验证卡片不内联边框、背景、圆角与内边距样式。 */
  it('外观相关的属性一律不内联，只留 CSS 变量', () => {
    const layer = new PanelLayer()

    layer.build([panel({ style: { ...STYLE, variant: 'tag' } })], [])

    const inline = cards(layer)[0]?.style
    expect(inline?.border).toBe('')
    expect(inline?.background).toBe('')
    expect(inline?.borderRadius).toBe('')
    expect(inline?.padding).toBe('')
    layer.dispose()
  })

  /** 验证逐牌配色、尺寸与字号通过挂点 CSS 变量传递。 */
  it('逐牌不同的取色、尺寸与字号走 CSS 变量挂在挂点上', () => {
    const layer = new PanelLayer()

    layer.build(
      [
        panel({
          style: {
            ...STYLE,
            accent: '#ff0000',
            width: 240,
            height: 160,
            fontScale: 2,
          },
        }),
      ],
      [],
    )

    const inline = mounts(layer)[0]?.style
    expect(inline?.getPropertyValue('--tp-accent')).toBe('#ff0000')
    expect(inline?.getPropertyValue('--tp-width')).toBe('240px')
    expect(inline?.getPropertyValue('--tp-height')).toBe('160px')
    expect(inline?.getPropertyValue('--tp-font-size')).toBe('22.0px')
    layer.dispose()
  })

  /** 验证主题色 token 名称被包装为 CSS var() 引用。 */
  it('色规格是 token 时包成 var()', () => {
    const layer = new PanelLayer()

    layer.build(
      [panel({ style: { ...STYLE, accent: '--accent-primary' } })],
      [],
    )

    expect(mounts(layer)[0]?.style.getPropertyValue('--tp-accent')).toBe(
      'var(--accent-primary)',
    )
    layer.dispose()
  })
})

/** 验证无实时读数时前缀与单位的拼装行为。 */
describe('没有读数时的前缀与单位', () => {
  /** 验证缺失实时值时仍保留配置的前缀与单位。 */
  it('没有实时值时前缀与单位照样显示', () => {
    const layer = new PanelLayer()

    layer.build(
      [panel({ fields: [field('temp', { prefix: '出口', unit: '℃' })] })],
      [],
    )

    expect(valuesOf(layer)).toEqual(['出口 — ℃'])
    layer.dispose()
  })

  /** 验证静态文案回退同样拼装前缀与单位。 */
  it('有静态文案时也拼上前缀与单位', () => {
    const layer = new PanelLayer()

    layer.build(
      [
        panel({
          fields: [
            field('temp', { prefix: '出口', unit: '℃', staticText: '待接入' }),
          ],
        }),
      ],
      [],
    )

    expect(valuesOf(layer)).toEqual(['出口 待接入 ℃'])
    layer.dispose()
  })

  /** 验证未配置前缀与单位时仅展示占位符。 */
  it('前缀与单位都没配时只有占位符，不留多余空格', () => {
    const layer = new PanelLayer()

    layer.build([panel({ fields: [field('temp')] })], [])

    expect(valuesOf(layer)).toEqual(['—'])
    layer.dispose()
  })
})

/** 验证信息牌随模型世界体量与缩放倍率的自适应行为。 */
describe('随模型缩放', () => {
  /**
   * 读取信息牌层首个子对象的水平缩放比例。
   * @param layer 待检查的信息牌层
   */
  function scaleOf(layer: PanelLayer): number {
    const first = layer.group.children[0]
    return first?.scale.x ?? 0
  }

  /** 验证模型体量增大时信息牌缩放同步增大。 */
  it('模型体量大时牌跟着变大', () => {
    const layer = new PanelLayer()
    layer.build([panel()], [])
    layer.setWorldScale(10)
    const small = scaleOf(layer)

    layer.setWorldScale(400)

    expect(scaleOf(layer)).toBeGreaterThan(small)
    layer.dispose()
  })

  /** 验证极端体量输入会被限制在安全缩放区间内。 */
  it('畸形体量被兜底区间挡住，不产出爆炸或塌缩的缩放', () => {
    const layer = new PanelLayer()
    layer.build([panel()], [])

    layer.setWorldScale(1e9)
    expect(scaleOf(layer)).toBeLessThanOrEqual(10)

    layer.setWorldScale(1e-9)
    expect(scaleOf(layer)).toBeGreaterThanOrEqual(1e-4)
    layer.dispose()
  })

  /** 验证大尺度模型下信息牌与模型的缩放比例保持稳定。 */
  it('大模型上不封顶：牌与模型的比例保持住', () => {
    const layer = new PanelLayer()
    layer.build([panel()], [])

    layer.setWorldScale(100)
    const atHundred = scaleOf(layer)
    layer.setWorldScale(1000)

    expect(scaleOf(layer) / atHundred).toBeCloseTo(10, 1)
    layer.dispose()
  })

  /** 验证整体大小倍率叠乘在自动缩放比例之上。 */
  it('整体大小倍率乘在自动缩放之上', () => {
    const big = new PanelLayer()
    const normal = new PanelLayer()
    big.build([panel({ style: { ...STYLE, scale: 3 } })], [])
    normal.build([panel()], [])

    big.setWorldScale(100)
    normal.setWorldScale(100)

    expect(scaleOf(big)).toBeCloseTo(scaleOf(normal) * 3)
    big.dispose()
    normal.dispose()
  })

  /** 验证先前设定的缩放倍率对后续新建信息牌生效。 */
  it('倍率也落到后建的牌上', () => {
    const layer = new PanelLayer()
    layer.setWorldScale(100)

    layer.build([panel({ style: { ...STYLE, scale: 2 } })], [])

    const one = new PanelLayer()
    one.setWorldScale(100)
    one.build([panel()], [])
    expect(scaleOf(layer)).toBeCloseTo(scaleOf(one) * 2)
    layer.dispose()
    one.dispose()
  })

  /** 验证无效体量输入时仍输出正数缩放。 */
  it('体量取不到时按 1 算，不产出 0 或 NaN 缩放', () => {
    const layer = new PanelLayer()
    layer.build([panel()], [])

    layer.setWorldScale(Number.NaN)

    expect(scaleOf(layer)).toBeGreaterThan(0)
    layer.dispose()
  })

  /** 验证先设置世界缩放再构建信息牌时尺寸正确。 */
  it('先设缩放再建牌，新建的牌也是对的大小', () => {
    const layer = new PanelLayer()
    layer.setWorldScale(400)
    const before = new PanelLayer()
    before.setWorldScale(10)

    layer.build([panel()], [])
    before.build([panel()], [])

    expect(scaleOf(layer)).toBeGreaterThan(scaleOf(before))
    layer.dispose()
    before.dispose()
  })
})

/** 验证信息牌三种朝向模式的姿态行为。 */
describe('三种朝向', () => {
  /**
   * 构造位于指定坐标并朝向原点的透视相机。
   * @param x 相机 X 坐标
   * @param y 相机 Y 坐标
   * @param z 相机 Z 坐标
   */
  function cameraAt(x: number, y: number, z: number): THREE.PerspectiveCamera {
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(x, y, z)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld(true)
    return camera
  }

  /**
   * 读取信息牌层首个子对象的旋转四元数。
   * @param layer 待检查的信息牌层
   */
  function quatOf(layer: PanelLayer): THREE.Quaternion {
    return layer.group.children[0]?.quaternion ?? new THREE.Quaternion()
  }

  /** 验证全向朝相机模式同步相机姿态。 */
  it('始终朝相机：抄相机的姿态', () => {
    const layer = new PanelLayer()
    layer.build([panel({ billboard: 'face' })], [])
    const camera = cameraAt(10, 8, 6)

    layer.faceCamera(camera)

    expect(quatOf(layer).angleTo(camera.quaternion)).toBeCloseTo(0)
    layer.dispose()
  })

  /** 验证固定朝向模式不随相机移动而变化。 */
  it('钉死朝向：相机怎么转都不动', () => {
    const layer = new PanelLayer()
    layer.build([panel({ billboard: 'fixed' })], [])
    const before = quatOf(layer).clone()

    layer.faceCamera(cameraAt(10, 8, 6))

    expect(quatOf(layer).equals(before)).toBe(true)
    layer.dispose()
  })

  /** 验证水平跟随模式保持牌面竖直不随相机俯仰倾斜。 */
  it('只水平跟随：牌保持竖直，不随俯仰躺下去', () => {
    const layer = new PanelLayer()
    layer.build([panel({ billboard: 'horizontal' })], [])

    layer.faceCamera(cameraAt(0, 50, 10))

    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quatOf(layer))
    expect(up.y).toBeCloseTo(1, 5)
    layer.dispose()
  })

  /** 验证水平跟随模式绕竖轴转向相机方位。 */
  it('只水平跟随：绕竖轴转向相机', () => {
    const layer = new PanelLayer()
    layer.build([panel({ billboard: 'horizontal' })], [])

    layer.faceCamera(cameraAt(100, 0, 0))
    const facingX = new THREE.Vector3(0, 0, 1).applyQuaternion(quatOf(layer))

    expect(facingX.x).toBeCloseTo(1, 5)
    layer.dispose()
  })

  /** 验证相机位于正上方时水平跟随模式维持既有朝向。 */
  it('相机正在正上方时保持上一帧朝向，不乱甩', () => {
    const layer = new PanelLayer()
    layer.build([panel({ billboard: 'horizontal' })], [])
    layer.faceCamera(cameraAt(100, 0, 0))
    const before = quatOf(layer).clone()

    layer.faceCamera(cameraAt(0, 100, 0))

    expect(quatOf(layer).equals(before)).toBe(true)
    layer.dispose()
  })

  /** 验证固定朝向模式应用配置的欧拉角旋转。 */
  it('钉死朝向：配置的欧拉角落到牌上，转镜头也不动', () => {
    const layer = new PanelLayer()
    layer.build([panel({ billboard: 'fixed', rotation: [0, 90, 0] })], [])

    layer.faceCamera(cameraAt(10, 8, 6))

    const expected = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(0, Math.PI / 2, 0, 'XYZ'),
    )
    expect(quatOf(layer).angleTo(expected)).toBeCloseTo(0)
    layer.dispose()
  })

  /** 验证跟随相机模式忽略静态欧拉角旋转。 */
  it('跟随相机那两档不吃配置的旋转，朝向仍归相机', () => {
    const layer = new PanelLayer()
    layer.build([panel({ billboard: 'face', rotation: [0, 90, 0] })], [])
    const camera = cameraAt(10, 8, 6)

    layer.faceCamera(camera)

    expect(quatOf(layer).angleTo(camera.quaternion)).toBeCloseTo(0)
    layer.dispose()
  })
})
