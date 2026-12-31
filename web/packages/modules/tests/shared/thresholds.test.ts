/**
 * @fileoverview 阈值规则规整、严重度判定与阈值评估边界的契约测试。
 */
import { describe, expect, it } from 'vitest'

import {
  LEVEL_VAR,
  SEVERITY_RANK,
  THRESHOLD_LEVELS,
  evaluateThresholds,
  isAlarmLevel,
  levelColor,
  normalizeRules,
  type ThresholdRule,
} from '../../src/shared/thresholds'

const DANGER: ThresholdRule = { op: 'gt', value: 80, level: 'danger' } // 示例危险阈值规则

/** 校验阈值严重度权重、告警判定与颜色映射。 */
describe('严重度', () => {
  /** 验证各级别严重度权重按升序排列。 */
  it('权重升序', () => {
    expect(SEVERITY_RANK.normal).toBeLessThan(SEVERITY_RANK.info)
    expect(SEVERITY_RANK.info).toBeLessThan(SEVERITY_RANK.warning)
    expect(SEVERITY_RANK.warning).toBeLessThan(SEVERITY_RANK.danger)
  })

  /** 验证仅 normal 不视为告警级别。 */
  it('normal 不算告警，其余都算', () => {
    expect(isAlarmLevel('normal')).toBe(false)
    expect(isAlarmLevel('info')).toBe(true)
    expect(isAlarmLevel('danger')).toBe(true)
  })

  /** 验证严重度颜色仅返回 CSS 自定义属性引用。 */
  it('颜色只给 CSS 变量引用', () => {
    for (const level of THRESHOLD_LEVELS) {
      expect(levelColor(level)).toBe(LEVEL_VAR[level])
      expect(levelColor(level)).toMatch(/^var\(--/)
    }
  })
})

/** 校验阈值评估在缺值、空规则与零值场景下的表现。 */
describe('evaluateThresholds 的诚实态', () => {
  /** 验证缺失与 NaN 输入不触发告警。 */
  it('缺值不告警', () => {
    expect(evaluateThresholds(null, [DANGER])).toBeNull()
    expect(evaluateThresholds(undefined, [DANGER])).toBeNull()
    expect(evaluateThresholds(Number.NaN, [DANGER])).toBeNull()
  })

  /** 验证规则列表为空时不触发告警。 */
  it('没配规则不告警，也不给兜底色', () => {
    expect(evaluateThresholds(999, [])).toBeNull()
  })

  /** 验证数值 0 正常参与阈值比较。 */
  it('真实 0 参与评估', () => {
    expect(
      evaluateThresholds(0, [{ op: 'lte', value: 0, level: 'info' }]),
    ).toEqual({ level: 'info', color: LEVEL_VAR.info, blink: false })
  })

  /** 验证无规则命中时返回 null。 */
  it('一条都没命中时给 null', () => {
    expect(evaluateThresholds(10, [DANGER])).toBeNull()
  })
})

/** 校验阈值规则命中顺序及返回结果字段。 */
describe('evaluateThresholds 的命中', () => {
  /** 验证多条规则同时满足时按声明顺序返回首条命中。 */
  it('按声明序取首个命中', () => {
    const hit = evaluateThresholds(90, [
      DANGER,
      { op: 'gt', value: 60, level: 'warning' },
    ])

    expect(hit?.level).toBe('danger')
  })

  /** 验证调整规则声明顺序会改变首条命中结果。 */
  it('声明序反过来就命中另一条', () => {
    const hit = evaluateThresholds(90, [
      { op: 'gt', value: 60, level: 'warning' },
      DANGER,
    ])

    expect(hit?.level).toBe('warning')
  })

  /** 验证命中结果包含颜色、闪烁标志与可选文案。 */
  it('命中带出颜色、闪烁与文案', () => {
    const hit = evaluateThresholds(90, [
      { ...DANGER, blink: true, label: '超温' },
    ])

    expect(hit).toEqual({
      level: 'danger',
      color: LEVEL_VAR.danger,
      blink: true,
      label: '超温',
    })
  })

  /** 验证规则未配置文案时结果不包含 label 键。 */
  it('没写文案时不带 label 键', () => {
    expect(evaluateThresholds(90, [DANGER])).not.toHaveProperty('label')
  })
})

/** 校验全部阈值比较运算符的边界条件。 */
describe('各运算符的边界', () => {
  /**
   * 判断给定数值是否命中单条阈值规则。
   * @param value 待评估数值
   * @param rule 单条阈值规则
   */
  const hits = (value: number, rule: ThresholdRule) =>
    evaluateThresholds(value, [rule]) !== null

  /** 验证小于及小于等于运算符边界。 */
  it('小于与小于等于', () => {
    expect(hits(9, { op: 'lt', value: 10, level: 'info' })).toBe(true)
    expect(hits(10, { op: 'lt', value: 10, level: 'info' })).toBe(false)
    expect(hits(10, { op: 'lte', value: 10, level: 'info' })).toBe(true)
  })

  /** 验证大于及大于等于运算符边界。 */
  it('大于与大于等于', () => {
    expect(hits(11, { op: 'gt', value: 10, level: 'info' })).toBe(true)
    expect(hits(10, { op: 'gt', value: 10, level: 'info' })).toBe(false)
    expect(hits(10, { op: 'gte', value: 10, level: 'info' })).toBe(true)
  })

  /** 验证等于及不等于运算符边界。 */
  it('等于与不等于', () => {
    expect(hits(10, { op: 'eq', value: 10, level: 'info' })).toBe(true)
    expect(hits(11, { op: 'eq', value: 10, level: 'info' })).toBe(false)
    expect(hits(11, { op: 'neq', value: 10, level: 'info' })).toBe(true)
    expect(hits(10, { op: 'neq', value: 10, level: 'info' })).toBe(false)
  })

  /** 验证 between 运算符按闭区间判断命中。 */
  it('区间内取闭区间', () => {
    const rule: ThresholdRule = {
      op: 'between',
      value: 10,
      value2: 20,
      level: 'info',
    }

    expect(hits(10, rule)).toBe(true)
    expect(hits(20, rule)).toBe(true)
    expect(hits(9.99, rule)).toBe(false)
    expect(hits(20.01, rule)).toBe(false)
  })

  /** 验证 outside 运算符按闭区间补集判断命中。 */
  it('区间外是闭区间的补集', () => {
    const rule: ThresholdRule = {
      op: 'outside',
      value: 10,
      value2: 20,
      level: 'info',
    }

    expect(hits(9.99, rule)).toBe(true)
    expect(hits(20.01, rule)).toBe(true)
    expect(hits(10, rule)).toBe(false)
    expect(hits(15, rule)).toBe(false)
  })

  /** 验证上下界顺序倒置时仍按升序区间判断。 */
  it('上下界写反了照样按 [小, 大] 算', () => {
    const rule: ThresholdRule = {
      op: 'between',
      value: 20,
      value2: 10,
      level: 'info',
    }

    expect(hits(15, rule)).toBe(true)
    expect(hits(25, rule)).toBe(false)
  })

  /** 验证区间运算符缺少上界时判定为不命中。 */
  it('区间档缺上界一律判不中', () => {
    expect(hits(15, { op: 'between', value: 10, level: 'info' })).toBe(false)
    expect(hits(15, { op: 'outside', value: 10, level: 'info' })).toBe(false)
  })
})

/** 校验原始阈值规则列表的规整与过滤逻辑。 */
describe('normalizeRules', () => {
  /** 验证非数组输入返回空规则列表。 */
  it('非数组的原值给空表', () => {
    expect(normalizeRules(undefined)).toEqual([])
    expect(normalizeRules('[]')).toEqual([])
    expect(normalizeRules({ op: 'gt' })).toEqual([])
  })

  /** 验证包含未知或缺失运算符的条目被过滤。 */
  it('认不出运算符的行丢掉', () => {
    expect(normalizeRules([{ op: 'nope', value: 1 }])).toEqual([])
    expect(normalizeRules([{ value: 1 }])).toEqual([])
  })

  /** 验证阈值非有限数值的条目被过滤。 */
  it('阈值不是有限数的行丢掉', () => {
    expect(normalizeRules([{ op: 'gt', value: '80' }])).toEqual([])
    expect(normalizeRules([{ op: 'gt', value: Number.NaN }])).toEqual([])
    expect(normalizeRules([{ op: 'gt' }])).toEqual([])
  })

  /** 验证非对象条目被过滤。 */
  it('不是对象的行丢掉', () => {
    expect(normalizeRules([null, 'gt', 42])).toEqual([])
  })

  /** 验证未知严重度级别回落为 warning。 */
  it('规整出强类型规则，严重度认不出时回落 warning', () => {
    expect(normalizeRules([{ op: 'gt', value: 80, level: 'bogus' }])).toEqual([
      { op: 'gt', value: 80, level: 'warning', blink: false },
    ])
  })

  /** 验证闪烁标志仅保留真实布尔值。 */
  it('闪烁只认真正的布尔', () => {
    expect(
      normalizeRules([{ op: 'gt', value: 1, blink: 'yes' }])[0]?.blink,
    ).toBe(false)
    expect(
      normalizeRules([{ op: 'gt', value: 1, blink: true }])[0]?.blink,
    ).toBe(true)
  })

  /** 验证仅当上界为有限数值时保留 value2 字段。 */
  it('上界是有限数才留下', () => {
    expect(normalizeRules([{ op: 'between', value: 1, value2: 9 }])[0]).toEqual(
      {
        op: 'between',
        value: 1,
        value2: 9,
        level: 'warning',
        blink: false,
      },
    )
    expect(
      normalizeRules([{ op: 'between', value: 1, value2: '' }])[0],
    ).not.toHaveProperty('value2')
  })

  /** 验证提示文案会去除首尾空白且纯空白时不输出 label 字段。 */
  it('文案去首尾空白，空白文案不落键', () => {
    expect(
      normalizeRules([{ op: 'gt', value: 1, label: '  超温 ' }])[0],
    ).toEqual({
      op: 'gt',
      value: 1,
      level: 'warning',
      blink: false,
      label: '超温',
    })
    expect(
      normalizeRules([{ op: 'gt', value: 1, label: '   ' }])[0],
    ).not.toHaveProperty('label')
  })

  /** 验证过滤脏条目后有效规则保持原有相对顺序。 */
  it('好行留下、脏行丢掉，顺序不变', () => {
    const rules = normalizeRules([
      { op: 'gt', value: 80, level: 'danger' },
      { op: 'bogus', value: 1 },
      { op: 'lt', value: 10, level: 'info' },
    ])

    expect(rules.map((rule) => rule.level)).toEqual(['danger', 'info'])
  })

  /** 验证规整输出可直接传入阈值评估函数执行判断。 */
  it('规整出来的规则能直接喂给评估', () => {
    const rules = normalizeRules([{ op: 'gte', value: 80, level: 'danger' }])

    expect(evaluateThresholds(80, rules)?.level).toBe('danger')
  })
})
