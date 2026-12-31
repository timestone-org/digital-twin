/**
 * @fileoverview 验证仪表卡片几何计算、比例钳制、弧形路径、刻度与取景框契约。
 */
import { describe, expect, it } from 'vitest'

import {
  arcFrame,
  GAUGE_NEEDLE_HUB_RADIUS,
  arcAngleAt,
  arcAngles,
  arcDashOffset,
  arcPath,
  arcRadius,
  completionPercent,
  describeArc,
  fillPercent,
  GAUGE_ARC_BOX,
  GAUGE_ARC_CENTER,
  GAUGE_ARC_PATH_LENGTH,
  GAUGE_ARC_SPAN_DEFAULT,
  GAUGE_ARC_SPAN_MAX,
  GAUGE_ARC_SPAN_MIN,
  GAUGE_TICK_COUNT_DEFAULT,
  GAUGE_TICK_COUNT_MAX,
  GAUGE_TICK_COUNT_MIN,
  isFillVisible,
  labelAnchorShift,
  normalizePercent,
  polarToCartesian,
  resolveThickness,
  tickPercents,
} from '../../../src/modules/gauge-card/geometry'
import { GAUGE_SHAPE_VALUES } from '../../../src/modules/gauge-card/options'

/**
 * 提取路径指令中的大弧标志位。
 * @param path SVG 弧路径字符串
 */
function largeArcFlag(path: string): string | undefined {
  return path.split(' ')[7]
}

/** 校验量程归一化百分比与边界钳制规则。 */
describe('量程 → 百分比', () => {
  /** 校验正常值映射与越界钳制。 */
  it('读数落在量程里就是那个百分比，两端各夹一次', () => {
    expect(normalizePercent(50, 0, 100)).toBe(50)
    expect(normalizePercent(25, 20, 30)).toBe(50)
    expect(normalizePercent(0, 0, 100)).toBe(0)
    expect(normalizePercent(150, 0, 100)).toBe(100)
    expect(normalizePercent(-10, 0, 100)).toBe(0)
  })

  /** 校验空值、非数值与字符串输入返回 null。 */
  it('缺值、非数与数字字符串一律 null——不是 0%', () => {
    expect(normalizePercent(null, 0, 100)).toBeNull()
    expect(normalizePercent(undefined, 0, 100)).toBeNull()
    expect(normalizePercent('42', 0, 100)).toBeNull()
    expect(normalizePercent(Number.NaN, 0, 100)).toBeNull()
  })

  /** 校验非法量程区间返回 null。 */
  it('量程非法给 null，不除零也不把上界伪造成下界加一百', () => {
    expect(normalizePercent(50, 100, 100)).toBeNull()
    expect(normalizePercent(50, 100, 0)).toBeNull()
    expect(normalizePercent(50, 0, Number.NaN)).toBeNull()
  })
})

/** 校验完成率计算不进行上限钳制。 */
describe('完成率不夹', () => {
  /** 校验超过目标时完成率允许大于一百。 */
  it('值除目标可以超过一百', () => {
    expect(completionPercent(96, 80, 96)).toBe(120)
  })

  /** 校验目标无效时回退至量程百分比。 */
  it('目标缺失、为零或写成字符串时退回量程口径，不返回 0', () => {
    expect(completionPercent(50, null, 50)).toBe(50)
    expect(completionPercent(50, 0, 50)).toBe(50)
    expect(completionPercent(50, '80', 50)).toBe(50)
  })

  /** 校验无有效读数时完成率返回 null。 */
  it('没有读数时整条给 null', () => {
    expect(completionPercent(null, 80, 42)).toBeNull()
    expect(completionPercent(96, null, null)).toBeNull()
  })
})

/** 校验填充比例钳制与可见性判断规则。 */
describe('填充比例', () => {
  /** 校验异常值归零且有效比例钳制在零到一百。 */
  it('缺值与非数当零，负数与超量程各夹一次', () => {
    expect(fillPercent(null)).toBe(0)
    expect(fillPercent(Number.NaN)).toBe(0)
    expect(fillPercent(42.5)).toBe(42.5)
    expect(fillPercent(-3)).toBe(0)
    expect(fillPercent(250)).toBe(100)
  })

  /** 校验零与空值判定为不可见而正数判定为可见。 */
  it('真实的零不画填充，一丝也算画', () => {
    expect(isFillVisible(null)).toBe(false)
    expect(isFillVisible(0)).toBe(false)
    expect(isFillVisible(0.01)).toBe(true)
  })
})

/** 校验各仪表形状默认厚度与取值钳制规则。 */
describe('厚度的「零 = 随形状」', () => {
  /** 校验零值厚度按形状映射为各自默认值。 */
  it('三档吃厚度的各有缺省，储罐与温度计不吃厚度', () => {
    expect(resolveThickness('arc', 0)).toBe(9)
    expect(resolveThickness('linear', 0)).toBe(12)
    expect(resolveThickness('track', 0)).toBe(18)
    expect(resolveThickness('tank', 0)).toBe(0)
    expect(resolveThickness('thermometer', 0)).toBe(0)
  })

  /** 校验负数与非有限值与零值一样回落默认厚度。 */
  it('清空输入框的三种落库形态同义：零、负数、非有限数都回缺省', () => {
    expect(resolveThickness('arc', -5)).toBe(9)
    expect(resolveThickness('arc', Number.NaN)).toBe(9)
    expect(resolveThickness('linear', Number.POSITIVE_INFINITY)).toBe(12)
  })

  /** 校验显式厚度被钳制在合法区间内。 */
  it('配了就钳进区间，不许塌成看不见也不许粗到出框', () => {
    expect(resolveThickness('arc', 1)).toBe(2)
    expect(resolveThickness('arc', 99)).toBe(24)
    expect(resolveThickness('arc', 12)).toBe(12)
  })

  /** 校验所有仪表形状均返回有限厚度值。 */
  it('五档形状一档不漏，缺一档就是 undefined 塞进 SVG', () => {
    for (const shape of GAUGE_SHAPE_VALUES) {
      expect([shape, Number.isFinite(resolveThickness(shape, 0))]).toEqual([
        shape,
        true,
      ])
    }
  })
})

/** 校验极坐标到笛卡尔坐标的转换约定。 */
describe('极坐标', () => {
  /** 校验零度位于正上方并按顺时针递增。 */
  it('零度在正上方、顺时针递增', () => {
    const top = polarToCartesian(50, 50, 40, 0)
    const right = polarToCartesian(50, 50, 40, 90)
    const bottom = polarToCartesian(50, 50, 40, 180)
    const left = polarToCartesian(50, 50, 40, 270)

    expect(top.x).toBeCloseTo(50, 6)
    expect(top.y).toBeCloseTo(10, 6)
    expect(right.x).toBeCloseTo(90, 6)
    expect(right.y).toBeCloseTo(50, 6)
    expect(bottom.y).toBeCloseTo(90, 6)
    expect(left.x).toBeCloseTo(10, 6)
  })
})

/** 校验张角到起止角的对称计算与范围约束。 */
describe('张角 → 起止角', () => {
  /** 校验常见张角的缺口围绕正下方对称分布。 */
  it('缺口永远在正下方居中，两百七十度就是参考仓那一对角', () => {
    expect(arcAngles(GAUGE_ARC_SPAN_DEFAULT)).toEqual({ start: 225, end: 495 })
    expect(arcAngles(180)).toEqual({ start: 270, end: 450 })
    expect(arcAngles(300)).toEqual({ start: 210, end: 510 })
  })

  /** 校验张角越界钳制与非法输入回落默认值。 */
  it('张角钳进区间，非有限数回落缺省', () => {
    expect(arcAngles(10)).toEqual(arcAngles(GAUGE_ARC_SPAN_MIN))
    expect(arcAngles(720)).toEqual(arcAngles(GAUGE_ARC_SPAN_MAX))
    expect(arcAngles(Number.NaN)).toEqual(arcAngles(GAUGE_ARC_SPAN_DEFAULT))
  })

  /** 校验整圆张角从顶部顺时针生成双半圆路径与角度映射。 */
  it('完整进度环从顶部顺时针绘制，两段半圆共用连续的填充长度', () => {
    expect(arcAngles(360)).toEqual({ start: 0, end: 360 })
    expect(arcPath(0, 360)).toBe(
      'M 50 5.5 A 44.5 44.5 0 0 1 50 94.5 A 44.5 44.5 0 0 1 50 5.5',
    )
    expect(arcFrame(9, 360, false)).toMatchObject({
      height: 100,
      centerRatio: 0.5,
    })
    expect(arcAngleAt(25, 360)).toBe(90)
  })
})

/** 校验弧路径大弧标志与坐标精度控制。 */
describe('描弧', () => {
  /** 校验张角超过半圈时大弧标志切换为一。 */
  it('大弧标志跟着张角翻——超过半圈还写零，画出来是短的那一边', () => {
    expect(largeArcFlag(describeArc(50, 50, 40, 0, 180))).toBe('0')
    expect(largeArcFlag(describeArc(50, 50, 40, 0, 180.1))).toBe('1')
    expect(largeArcFlag(describeArc(50, 50, 40, 0, 181))).toBe('1')
    expect(largeArcFlag(describeArc(50, 50, 40, 225, 495))).toBe('1')
  })

  /** 校验跨圈与逆序起止角仍按归一化张角判定大弧标志。 */
  it('起止角超过一圈或倒着写也按同一个圈内张角判', () => {
    expect(largeArcFlag(describeArc(50, 50, 40, 585, 855))).toBe('1')
    expect(largeArcFlag(describeArc(50, 50, 40, 0, -90))).toBe('1')
    expect(largeArcFlag(describeArc(50, 50, 40, 0, -350))).toBe('0')
  })

  /** 校验弧路径坐标保留三位小数。 */
  it('坐标取到三位小数，浮点尘埃不进 d 串', () => {
    expect(describeArc(50, 50, 44.5, 225, 495)).toBe(
      'M 18.534 81.466 A 44.5 44.5 0 1 1 81.466 81.466',
    )
  })
})

/** 校验弧形仪表半径、路径、填充偏移与角度插值。 */
describe('弧度盘那一整条', () => {
  /** 校验圆心居中且半径随厚度向内收缩。 */
  it('圆心在画布正中，半径按厚度收缩到不顶边', () => {
    expect(GAUGE_ARC_CENTER).toBe(GAUGE_ARC_BOX / 2)
    expect(arcRadius(0)).toBe(44.5)
    expect(arcRadius(12)).toBe(43)
    expect(arcRadius(24)).toBe(37)
    expect(arcRadius(0) + resolveThickness('arc', 0) / 2).toBeLessThan(
      GAUGE_ARC_CENTER,
    )
  })

  /** 校验默认厚度与张角生成标准弧形路径。 */
  it('缺省厚度与缺省张角画出参考仓那条弧', () => {
    expect(arcPath(0, GAUGE_ARC_SPAN_DEFAULT)).toBe(
      'M 18.534 81.466 A 44.5 44.5 0 1 1 81.466 81.466',
    )
  })

  /** 校验半圈弧形路径的大弧标志为零。 */
  it('半圈那一档正好落在大弧标志的翻转点上', () => {
    expect(arcPath(0, 180)).toBe('M 5.5 50 A 44.5 44.5 0 0 1 94.5 50')
  })

  /** 校验填充偏移在空值、零值与超界值下的表现。 */
  it('填充走归一长度：没有读数时整条藏起来', () => {
    expect(arcDashOffset(null)).toBe(GAUGE_ARC_PATH_LENGTH)
    expect(arcDashOffset(0)).toBe(100)
    expect(arcDashOffset(68)).toBe(32)
    expect(arcDashOffset(120)).toBe(0)
  })

  /** 校验按百分比在弧线上线性插值角度。 */
  it('弧上按百分比取角：起点、正中与终点', () => {
    expect(arcAngleAt(0, 270)).toBe(225)
    expect(arcAngleAt(50, 270)).toBe(360)
    expect(arcAngleAt(100, 270)).toBe(495)
    expect(arcAngleAt(null, 270)).toBe(225)
  })
})

/** 校验刻度百分比分布与贴边标签对齐偏移。 */
describe('刻度与贴边标签', () => {
  /** 校验等距刻度包含首尾端点。 */
  it('等距刻度首尾各占一个', () => {
    const four = tickPercents(GAUGE_TICK_COUNT_DEFAULT)

    expect(four).toHaveLength(4)
    expect(four[0]).toBe(0)
    expect(four[1]).toBeCloseTo(100 / 3, 6)
    expect(four[3]).toBe(100)
    expect(tickPercents(2)).toEqual([0, 100])
  })

  /** 校验刻度数量钳制到合法区间并维持有限值输出。 */
  it('刻度个数钳进区间：一个刻度会让分母塌成零，整排全是 NaN', () => {
    expect(tickPercents(1)).toEqual(tickPercents(GAUGE_TICK_COUNT_MIN))
    expect(tickPercents(99)).toHaveLength(GAUGE_TICK_COUNT_MAX)
    expect(tickPercents(Number.NaN)).toHaveLength(GAUGE_TICK_COUNT_DEFAULT)
    expect(tickPercents(4.6)).toHaveLength(5)
    expect(tickPercents(99).every((tick) => Number.isFinite(tick))).toBe(true)
  })

  /** 校验两端区间采用贴边对齐而中间区间居中对齐。 */
  it('两端换对齐基准，居中的那一半才不会被卡片裁掉', () => {
    expect(labelAnchorShift(null)).toBe('0')
    expect(labelAnchorShift(0)).toBe('0')
    expect(labelAnchorShift(2)).toBe('0')
    expect(labelAnchorShift(2.1)).toBe('-50%')
    expect(labelAnchorShift(50)).toBe('-50%')
    expect(labelAnchorShift(97.9)).toBe('-50%')
    expect(labelAnchorShift(98)).toBe('-100%')
    expect(labelAnchorShift(150)).toBe('-100%')
  })

  /** 校验四刻度场景下各刻度标签对齐基准分布。 */
  it('四个刻度的基准与参考仓按下标那套逐个相同', () => {
    expect(tickPercents(4).map(labelAnchorShift)).toEqual([
      '0',
      '-50%',
      '-50%',
      '-100%',
    ])
  })
})

/** 校验弧形取景框随张角与指示器模式的裁剪规则。 */
describe('弧的取景裁剪', () => {
  /** 校验小张角下裁剪底部空白以降低取景框高度。 */
  it('张角不到 270° 时裁掉下方空白，取景比正方形矮', () => {
    const frame = arcFrame(14, 200, false)
    expect(frame.minY).toBeGreaterThanOrEqual(0)
    expect(frame.height).toBeLessThan(80)
  })

  /** 校验圆心比例换算回原画布中心坐标。 */
  it('圆心比例换算回取景坐标正好落在画布正中', () => {
    const frame = arcFrame(14, 200, false)
    expect(frame.minY + frame.centerRatio * frame.height).toBeCloseTo(50, 5)
  })

  /** 校验指针模式读数上沿位于轴心下缘之下且在框内。 */
  it('指针档的读数上沿落在轴心下缘之下，且仍在取景之内', () => {
    const frame = arcFrame(14, 200, true)
    const readY = frame.minY + frame.needleReadRatio * frame.height
    expect(readY).toBeGreaterThan(50 + GAUGE_NEEDLE_HUB_RADIUS)
    expect(frame.needleReadRatio).toBeLessThan(1)
  })

  /** 校验指针模式相比居中模式预留更高取景空间。 */
  it('指针档给读数留的空间比摆圆心那一档多', () => {
    expect(arcFrame(14, 200, true).height).toBeGreaterThan(
      arcFrame(14, 200, false).height,
    )
  })

  /** 校验更大张角增加取景高度且不超过画布下界。 */
  it('张角越大弧口越低，取景跟着加高，但不超出画布', () => {
    const wide = arcFrame(14, 300, false)
    expect(wide.height).toBeGreaterThan(arcFrame(14, 200, false).height)
    expect(wide.minY + wide.height).toBeLessThanOrEqual(100)
  })
})
