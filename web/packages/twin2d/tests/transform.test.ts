/**
 * @fileoverview 验证节点位姿变换顺序、中心盒换算、周长参数化端口坐标、端口朝向跟随及图元保持正向变换契约。
 */
import { describe, expect, it } from 'vitest'

import {
  applyNodeTransform,
  centerBoxOf,
  invertNodeTransform,
  keepUprightCss,
  nodeTransformCss,
  portWorldPos,
  portWorldSide,
} from '../src/transform'
import type { Twin2dNodeRotation, Twin2dPortSide } from '../src/kinds'
import type {
  Twin2dNode,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dPortAt,
} from '../src/types'

/** 二维坐标点。 */
interface Xy {
  x: number
  y: number
}

// 二极管测试样式的默认尺寸
const DIODE_SIZE: Twin2dNodeSize = { w: 40, h: 20 }

// 未变换状态下测试参照点的画布坐标
const APEX_LOCAL: Xy = { x: 108, y: 54 }

// 基准测试节点数据
const BASE_NODE: Twin2dNode = {
  id: 'd1',
  styleId: 'circuit-diode',
  x: 100,
  y: 50,
  w: 40,
  h: 20,
  rotate: 0,
  flipX: false,
  flipY: false,
  label: '',
  labelPos: 'bottom',
  status: '',
  accent: '',
  badge: '',
  badgeColor: '',
  badgeShape: 'round',
  tags: {},
  slots: [],
  layers: [],
  patch: {},
  ports: [],
}

/**
 * 构造测试端口定义。
 * @param id 端口标识
 * @param at 端口位置描述
 * @param side 端口默认朝向
 */
function makePort(
  id: string,
  at: Twin2dPortAt,
  side: Twin2dPortSide,
): Twin2dPort {
  return {
    id,
    name: id,
    at,
    dir: 'passive',
    side,
    showName: false,
    marker: null,
  }
}

/**
 * 构造测试节点样式。
 * @param ports 样式包含的端口列表
 * @param size 样式默认尺寸
 */
function makeStyle(
  ports: readonly Twin2dPort[],
  size: Twin2dNodeSize = DIODE_SIZE,
): Twin2dNodeStyle {
  return {
    id: 'circuit-diode',
    name: '二极管',
    category: 'circuit',
    accent: 'var(--accent-primary)',
    defaultStatus: 'hidden',
    size,
    prims: [],
    ports,
    slots: [],
    outline: { kind: 'rect', r: 0 },
    variants: [],
  }
}

/**
 * 基于基准节点生成覆盖字段后的测试节点。
 * @param over 需要覆盖的节点属性
 */
function makeNode(over: Partial<Twin2dNode>): Twin2dNode {
  return { ...BASE_NODE, ...over }
}

// 非对称测试节点的双端端口列表
const DIODE_PORTS: readonly Twin2dPort[] = [
  makePort('a', { kind: 'xy', x: 0, y: 0.5 }, 'left'),
  makePort('k', { kind: 'perim', t: 0.375 }, 'right'),
]

// 测试用二极管节点样式
const DIODE_STYLE = makeStyle(DIODE_PORTS)

/** 两轴镜像状态组合。 */
type FlipCombo = '' | 'X' | 'Y' | 'XY'

/** 单组位姿测试用例及其预期坐标。 */
interface PoseCase {
  rot: Twin2dNodeRotation
  flip: FlipCombo
  a: readonly [number, number]
  k: readonly [number, number]
  apex: readonly [number, number]
}

// 镜像组合显示名称映射
const FLIP_LABELS: Readonly<Record<FlipCombo, string>> = {
  '': '不镜像',
  X: '镜 X',
  Y: '镜 Y',
  XY: '镜 X+Y',
}

// 旋转与镜像全组合的期望坐标用例表
const POSE_CASES: readonly PoseCase[] = [
  { rot: 0, flip: '', a: [100, 60], k: [140, 60], apex: [108, 54] },
  { rot: 90, flip: '', a: [120, 40], k: [120, 80], apex: [126, 48] },
  { rot: 180, flip: '', a: [140, 60], k: [100, 60], apex: [132, 66] },
  { rot: 270, flip: '', a: [120, 80], k: [120, 40], apex: [114, 72] },
  { rot: 0, flip: 'X', a: [140, 60], k: [100, 60], apex: [132, 54] },
  { rot: 90, flip: 'X', a: [120, 80], k: [120, 40], apex: [126, 72] },
  { rot: 180, flip: 'X', a: [100, 60], k: [140, 60], apex: [108, 66] },
  { rot: 270, flip: 'X', a: [120, 40], k: [120, 80], apex: [114, 48] },
  { rot: 0, flip: 'Y', a: [100, 60], k: [140, 60], apex: [108, 66] },
  { rot: 90, flip: 'Y', a: [120, 40], k: [120, 80], apex: [114, 48] },
  { rot: 180, flip: 'Y', a: [140, 60], k: [100, 60], apex: [132, 54] },
  { rot: 270, flip: 'Y', a: [120, 80], k: [120, 40], apex: [126, 72] },
  { rot: 0, flip: 'XY', a: [140, 60], k: [100, 60], apex: [132, 66] },
  { rot: 90, flip: 'XY', a: [120, 80], k: [120, 40], apex: [114, 72] },
  { rot: 180, flip: 'XY', a: [100, 60], k: [140, 60], apex: [108, 54] },
  { rot: 270, flip: 'XY', a: [120, 40], k: [120, 80], apex: [126, 48] },
]

/**
 * 将坐标元组转换为二维点对象。
 * @param pair 横纵坐标元组
 */
function pt(pair: readonly [number, number]): Xy {
  return { x: pair[0], y: pair[1] }
}

/**
 * 生成位姿测试用例标题。
 * @param one 位姿用例
 */
function caseLabel(one: PoseCase): string {
  return `rotate ${one.rot} + ${FLIP_LABELS[one.flip]}`
}

/**
 * 按位姿用例构造测试节点。
 * @param one 位姿用例
 */
function caseNode(one: PoseCase): Twin2dNode {
  return makeNode({
    rotate: one.rot,
    flipX: one.flip.includes('X'),
    flipY: one.flip.includes('Y'),
  })
}

/** 验证 centerBoxOf 的中心盒换算与尺寸回落规则。 */
describe('centerBoxOf', () => {
  /** 验证左上角与宽高正确换算为中心参考盒。 */
  it('左上角 + 宽高 换算成以中心为参考的盒', () => {
    expect(centerBoxOf(BASE_NODE, { w: 160, h: 90 })).toEqual({
      x: 120,
      y: 60,
      w: 40,
      h: 20,
    })
  })

  /** 验证节点宽度为零时回落到样式默认宽度。 */
  it('宽是 0 时跟样式的 size 走，0 是哨兵不是真尺寸', () => {
    const node = makeNode({ w: 0 })
    expect(centerBoxOf(node, { w: 160, h: 90 })).toEqual({
      x: 180,
      y: 60,
      w: 160,
      h: 20,
    })
  })

  /** 验证节点高度为零时回落到样式默认高度。 */
  it('高是 0 时同样回落到样式的 size，两条边各判各的', () => {
    const node = makeNode({ h: 0 })
    expect(centerBoxOf(node, { w: 160, h: 90 })).toEqual({
      x: 120,
      y: 95,
      w: 40,
      h: 90,
    })
  })

  /** 验证负坐标原样参与换算且不被夹取。 */
  it('坐标为负不夹取——图往左上扩是常事', () => {
    const node = makeNode({ x: -30, y: -10 })
    expect(centerBoxOf(node, DIODE_SIZE)).toEqual({
      x: -10,
      y: 0,
      w: 40,
      h: 20,
    })
  })
})

/** 验证 nodeTransformCss 输出的变换顺序与镜像因子。 */
describe('nodeTransformCss', () => {
  /** 验证变换字符串依次输出平移、旋转与缩放。 */
  it('三段的先后写死 translate → rotate → scale', () => {
    expect(nodeTransformCss(BASE_NODE)).toBe(
      'translate(100px, 50px) rotate(0deg) scale(1, 1)',
    )
  })

  /** 验证水平镜像作用于首个缩放因子。 */
  it('镜 X 落在 scale 的第一个因子上', () => {
    const node = makeNode({ rotate: 270, flipX: true })
    expect(nodeTransformCss(node)).toBe(
      'translate(100px, 50px) rotate(270deg) scale(-1, 1)',
    )
  })

  /** 验证垂直镜像作用于第二个缩放因子。 */
  it('镜 Y 落在 scale 的第二个因子上', () => {
    const node = makeNode({ rotate: 90, flipY: true })
    expect(nodeTransformCss(node)).toBe(
      'translate(100px, 50px) rotate(90deg) scale(1, -1)',
    )
  })
})

/** 验证旋转与镜像全组合下的双端端口世界坐标。 */
describe('二极管 4 档 rotate × 4 种 flip 的 16 组端口坐标', () => {
  for (const one of POSE_CASES) {
    /** 验证指定旋转与镜像组合下的端口世界坐标。 */
    it(`${caseLabel(one)}：阳极与阴极各落在自己那一头`, () => {
      const node = caseNode(one)
      expect(portWorldPos(node, DIODE_STYLE, 'a')).toEqual(pt(one.a))
      expect(portWorldPos(node, DIODE_STYLE, 'k')).toEqual(pt(one.k))
    })
  }
})

/** 验证正向与逆向节点坐标变换的一致性。 */
describe('applyNodeTransform 与 invertNodeTransform', () => {
  for (const one of POSE_CASES) {
    /** 验证指定位姿下参照点的正向变换与逆变换往返结果。 */
    it(`${caseLabel(one)}：三角尖的正向落点与往返一致`, () => {
      const node = caseNode(one)
      expect(applyNodeTransform(APEX_LOCAL, node, DIODE_SIZE)).toEqual(
        pt(one.apex),
      )
      expect(invertNodeTransform(pt(one.apex), node, DIODE_SIZE)).toEqual(
        APEX_LOCAL,
      )
    })
  }

  /** 验证节点尺寸缺失时正逆变换均采用样式默认尺寸。 */
  it('节点没给尺寸时两个方向都按样式的 size 换算', () => {
    const node = makeNode({ x: 0, y: 0, w: 0, h: 0, rotate: 90 })
    const world = applyNodeTransform({ x: 8, y: 4 }, node, DIODE_SIZE)
    expect(world).toEqual({ x: 26, y: -2 })
    expect(invertNodeTransform(world, node, DIODE_SIZE)).toEqual({ x: 8, y: 4 })
  })
})

/** 验证 portWorldPos 的周长参数化坐标映射。 */
describe('portWorldPos 走的是几何层那一套周长参数化', () => {
  /**
   * 计算指定周长参数对应的世界坐标。
   * @param t 归一化周长参数
   */
  function at(t: number): Xy | null {
    const style = makeStyle([makePort('p', { kind: 'perim', t }, 'auto')])
    return portWorldPos(BASE_NODE, style, 'p')
  }

  /** 验证四个角点对应的精确周长参数位置。 */
  it('四个角点是精确值：原点在左上角、顺时针', () => {
    expect(at(0)).toEqual({ x: 100, y: 50 })
    expect(at(0.25)).toEqual({ x: 140, y: 50 })
    expect(at(0.5)).toEqual({ x: 140, y: 70 })
    expect(at(0.75)).toEqual({ x: 100, y: 70 })
  })

  /** 验证四条边中点对应的周长参数位置。 */
  it('四条边的中点对应 0.125 / 0.375 / 0.625 / 0.875', () => {
    expect(at(0.125)).toEqual({ x: 120, y: 50 })
    expect(at(0.375)).toEqual({ x: 140, y: 60 })
    expect(at(0.625)).toEqual({ x: 120, y: 70 })
    expect(at(0.875)).toEqual({ x: 100, y: 60 })
  })

  /** 验证下边与左边的反向周长参数化坐标。 */
  it('下边与左边是反向参数化的，写成正向只有这两段悄悄镜像', () => {
    expect(at(0.5625)).toEqual({ x: 130, y: 70 })
    expect(at(0.9375)).toEqual({ x: 100, y: 55 })
  })

  /** 验证越界与非有限周长参数被折算进有效区间。 */
  it('越界与非有限的 t 由几何层折进 [0,1)，这里不另收一遍', () => {
    expect(at(1.5)).toEqual({ x: 140, y: 70 })
    expect(at(Number.NaN)).toEqual({ x: 100, y: 50 })
  })
})

/** 验证 portWorldPos 的端口查找与覆盖规则。 */
describe('portWorldPos 的端口解析', () => {
  /** 验证未知端口标识返回 null。 */
  it('端口 id 查不到回 null，调用方按「这条线挂不上」处理', () => {
    expect(portWorldPos(BASE_NODE, DIODE_STYLE, 'zz')).toBeNull()
  })

  /** 验证样式无端口时返回 null。 */
  it('样式一个端口都没有时也回 null', () => {
    expect(portWorldPos(BASE_NODE, makeStyle([]), 'a')).toBeNull()
  })

  /** 验证节点同名端口覆盖样式定义。 */
  it('节点上的同 id 端口覆盖样式里的那一个', () => {
    const node = makeNode({
      ports: [makePort('a', { kind: 'perim', t: 0.125 }, 'top')],
    })
    expect(portWorldPos(node, DIODE_STYLE, 'a')).toEqual({ x: 120, y: 50 })
  })
})

/** 验证 portWorldSide 在旋转与镜像下的朝向变换。 */
describe('portWorldSide', () => {
  const sideStyle = makeStyle([
    makePort('t', { kind: 'perim', t: 0.125 }, 'top'),
    makePort('r', { kind: 'perim', t: 0.375 }, 'right'),
    makePort('b', { kind: 'perim', t: 0.625 }, 'bottom'),
    makePort('l', { kind: 'perim', t: 0.875 }, 'left'),
  ])

  /** 验证无旋转无镜像时朝向保持不变。 */
  it('不转不镜时四档朝向原样返回', () => {
    expect(portWorldSide(BASE_NODE, sideStyle, 't')).toBe('top')
    expect(portWorldSide(BASE_NODE, sideStyle, 'r')).toBe('right')
    expect(portWorldSide(BASE_NODE, sideStyle, 'b')).toBe('bottom')
    expect(portWorldSide(BASE_NODE, sideStyle, 'l')).toBe('left')
  })

  /** 验证顺时针旋转 90 度时四档朝向同步顺移。 */
  it('转 90 度时左端口朝上，四档整体顺时针挪一格', () => {
    const node = makeNode({ rotate: 90 })
    expect(portWorldSide(node, sideStyle, 'l')).toBe('top')
    expect(portWorldSide(node, sideStyle, 't')).toBe('right')
    expect(portWorldSide(node, sideStyle, 'r')).toBe('bottom')
    expect(portWorldSide(node, sideStyle, 'b')).toBe('left')
  })

  /** 验证水平镜像互换左右朝向且保持上下朝向。 */
  it('镜 X 时左右互换、上下不动', () => {
    const node = makeNode({ flipX: true })
    expect(portWorldSide(node, sideStyle, 'l')).toBe('right')
    expect(portWorldSide(node, sideStyle, 'r')).toBe('left')
    expect(portWorldSide(node, sideStyle, 't')).toBe('top')
  })

  /** 验证垂直镜像互换上下朝向且保持左右朝向。 */
  it('镜 Y 时上下互换、左右不动', () => {
    const node = makeNode({ flipY: true })
    expect(portWorldSide(node, sideStyle, 't')).toBe('bottom')
    expect(portWorldSide(node, sideStyle, 'b')).toBe('top')
    expect(portWorldSide(node, sideStyle, 'l')).toBe('left')
  })

  /** 验证未知端口回落到默认首选朝向。 */
  it('端口查不到时回优先序的头一档——路由只吃四档，没有「没有」', () => {
    expect(portWorldSide(BASE_NODE, sideStyle, 'zz')).toBe('top')
  })
})

/** 验证 portWorldSide 对 auto 朝向端口的推导规则。 */
describe('portWorldSide 的 auto 解析', () => {
  /**
   * 推导指定自动朝向端口在世界空间中的最终朝向。
   * @param at 端口位置描述
   * @param node 目标测试节点
   */
  function sideOf(at: Twin2dPortAt, node: Twin2dNode = BASE_NODE): string {
    return portWorldSide(node, makeStyle([makePort('p', at, 'auto')]), 'p')
  }

  /** 验证周长参数位置按所在边推导朝向。 */
  it('perim 的 t 落在哪一段就朝哪一档', () => {
    expect(sideOf({ kind: 'perim', t: 0.1 })).toBe('top')
    expect(sideOf({ kind: 'perim', t: 0.3 })).toBe('right')
    expect(sideOf({ kind: 'perim', t: 0.6 })).toBe('bottom')
    expect(sideOf({ kind: 'perim', t: 0.9 })).toBe('left')
  })

  /** 验证相对坐标按最近边界推导朝向。 */
  it('xy 按到四条边的最近边推', () => {
    expect(sideOf({ kind: 'xy', x: 0.5, y: 0.05 })).toBe('top')
    expect(sideOf({ kind: 'xy', x: 0.95, y: 0.5 })).toBe('right')
    expect(sideOf({ kind: 'xy', x: 0.5, y: 0.95 })).toBe('bottom')
    expect(sideOf({ kind: 'xy', x: 0.05, y: 0.5 })).toBe('left')
  })

  /** 验证距多边等距时按优先级顺序选取朝向。 */
  it('并列时取 TWIN_2D_SIDE_PRIORITY 里靠前的一档', () => {
    expect(sideOf({ kind: 'xy', x: 0.5, y: 0.5 })).toBe('top')
  })

  /** 验证最近边计算采用回落后的真实节点尺寸。 */
  it('判最近边用的是节点的真实盒——盒没传进去、或没回落到样式 size 就会判错', () => {
    const node = makeNode({ x: 0, y: 0, w: 0, h: 0 })
    const style = makeStyle(
      [makePort('p', { kind: 'xy', x: 0.3, y: 0.4 }, 'auto')],
      {
        w: 200,
        h: 50,
      },
    )
    expect(portWorldSide(node, style, 'p')).toBe('top')
  })

  /** 验证自动推导的朝向同样随节点旋转变换。 */
  it('auto 解析出来的朝向照样跟着旋转转', () => {
    const node = makeNode({ rotate: 90 })
    expect(sideOf({ kind: 'xy', x: 0.05, y: 0.5 }, node)).toBe('top')
  })
})

/** 验证 keepUprightCss 对旋转和镜像的抵消变换输出。 */
describe('keepUprightCss', () => {
  /** 验证旋转 90 度时输出反向旋转 90 度变换。 */
  it('节点转 90 度时该图元的反向角是 -90', () => {
    expect(keepUprightCss(makeNode({ rotate: 90 }))).toBe(
      'scale(1, 1) rotate(-90deg)',
    )
  })

  /** 验证无旋转无镜像时返回 none。 */
  it('既不转也不镜时没有要撤的，回 none', () => {
    expect(keepUprightCss(BASE_NODE)).toBe('none')
  })

  /** 验证仅水平镜像时输出水平反向缩放。 */
  it('只镜 X 时也要撤，否则标号是反着的', () => {
    expect(keepUprightCss(makeNode({ flipX: true }))).toBe(
      'scale(-1, 1) rotate(0deg)',
    )
  })

  /** 验证仅垂直镜像时输出垂直反向缩放。 */
  it('只镜 Y 时同样要撤', () => {
    expect(keepUprightCss(makeNode({ flipY: true }))).toBe(
      'scale(1, -1) rotate(0deg)',
    )
  })

  /** 验证组合旋转与双轴镜像时同时输出抵消缩放与反向旋转。 */
  it('转 180 又两轴都镜时旋转与镜像各撤各的', () => {
    const node = makeNode({ rotate: 180, flipX: true, flipY: true })
    expect(keepUprightCss(node)).toBe('scale(-1, -1) rotate(-180deg)')
  })
})
