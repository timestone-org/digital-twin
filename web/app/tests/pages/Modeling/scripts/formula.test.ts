/** @fileoverview 验证公式文本序列化、折行切分以及核心建模与切分算子的公式目录规则。 */
import { describe, expect, it } from 'vitest'

import {
  cases,
  formulaText,
  frac,
  nameOf,
  numOf,
  opOf,
  run,
  sqrt,
  sum,
  termItems,
  varOf,
  warnOf,
} from '@/pages/Modeling/Canvas/scripts/formula'
import type { FormulaSpec } from '@/pages/Modeling/Canvas/scripts/formulaCatalog'
import {
  formulaCodes,
  formulasOf,
} from '@/pages/Modeling/Canvas/scripts/formulaCatalog'
import type {
  FramePreview,
  ModelPreview,
  PortPreview,
} from '@/pages/Modeling/Canvas/scripts/preview'

/**
 * 构造测试用模型预览对象。
 * @param patch 需要覆盖的模型字段
 */
function model(patch: Partial<ModelPreview> = {}): ModelPreview {
  return {
    kind: 'model',
    algo: 'linear_regression',
    task: 'regression',
    featureKeys: ['温度', '负荷'],
    targetKey: 'y',
    hyperParams: [],
    isFitted: true,
    isFittedTrimmed: false,
    coefficients: [
      ['温度', 3.21],
      ['负荷', -0.84],
    ],
    classes: [],
    intercept: 1403.2,
    servingChannel: 'json',
    ...patch,
  }
}

/**
 * 构造测试用数据帧预览对象。
 * @param rows 数据帧行数
 */
function frame(rows: number): FramePreview {
  return {
    kind: 'frame',
    rowCount: rows,
    colCount: 3,
    columns: [],
    indexName: '时刻',
    indexHead: [],
    head: [],
    isRowsTruncated: false,
    isColsTruncated: false,
    provenance: {
      tableCodes: [],
      since: null,
      until: null,
      isTruncated: false,
    },
  }
}

/**
 * 构造包含训练集与测试集的端口预览列表。
 * @param train 训练集行数
 * @param test 测试集行数
 */
function split(train: number, test: number): PortPreview[] {
  return [
    { port: 'train', preview: frame(train) },
    { port: 'test', preview: frame(test) },
  ]
}

/**
 * 按标识查找公式规格并在缺失时抛出错误。
 * @param specs 公式规格列表
 * @param id 目标公式标识
 */
function pick(specs: FormulaSpec[], id: string): FormulaSpec {
  const found = specs.find((spec) => spec.id === id)
  if (found === undefined) throw new Error(`没有这条公式：${id}`)
  return found
}

/** 验证公式树序列化为纯文本表达式的规则。 */
describe('公式折成纯 ASCII', () => {
  /** 验证线性公式正确转换为纯文本运算表达式。 */
  it('线性式折成能直接粘进 Excel 的一行', () => {
    const line = run(
      nameOf('ŷ'),
      opOf('='),
      numOf(1403.2),
      opOf('+'),
      numOf(3.21),
      opOf('·'),
      varOf('温度'),
      opOf('−'),
      numOf(0.84),
      opOf('·'),
      varOf('负荷'),
    )

    expect(formulaText([line])).toBe('y = 1403.2 + 3.21*温度 - 0.84*负荷')
  })

  /** 验证分式分子分母均包裹括号以保持优先级。 */
  it('分式两侧各自套括号，优先级读不错', () => {
    const nodes = [
      run(varOf('x'), opOf('+')),
      frac([run(varOf('a'), opOf('+'), varOf('b'))], [run(varOf('c'))]),
    ]

    expect(formulaText(nodes)).toBe('x + (a + b) / (c)')
  })

  /** 验证根号与求和节点序列化为函数形式。 */
  it('根号与 Σ 折成函数调用，上下限进括号', () => {
    expect(formulaText([sqrt([run(varOf('x'), opOf('+'), varOf('1'))])])).toBe(
      'sqrt(x + 1)',
    )
    expect(formulaText([sum('i = 1', 'n', [run(varOf('eᵢ²'))])])).toBe(
      'sum(i = 1..n, ei^2)',
    )
  })

  /** 验证分段函数序列化为花括号条件列表。 */
  it('分档式折成一对花括号，每档带上它的条件', () => {
    const node = cases([
      { when: 'p(x) ≥ 0.5', then: [run(varOf('c₁'))] },
      { when: 'p(x) < 0.5', then: [run(varOf('c₀'))] },
    ])

    expect(formulaText([node])).toBe('{ c1 若 p(x) >= 0.5; c0 若 p(x) < 0.5 }')
  })

  /** 验证向下取整符号成对转换为函数调用。 */
  it('取整符号成对翻成 floor(…)', () => {
    expect(formulaText([run(varOf('⌊N·r⌋'))])).toBe('floor(N*r)')
  })

  /** 验证组合字符表示的预测变量符号正确规范化。 */
  it('组合符写的 ŷ 也翻得出来', () => {
    expect(formulaText([run(nameOf('y\u0302'))])).toBe('y')
  })

  /** 验证空文本项被忽略且不生成多余空格。 */
  it('空文本的项不占位，不会在式子里留出一个空格', () => {
    expect(formulaText([run(varOf(''), varOf('x'))])).toBe('x')
  })

  /** 验证未映射字形保持原样输出。 */
  it('认不出的字形原样留着，不悄悄吞掉', () => {
    expect(formulaText([run(varOf('θ'))])).toBe('θ')
  })
})

/** 验证公式项按运算符边界进行折行切分。 */
describe('折行只发生在运算符前', () => {
  /** 验证各分组以运算符开头以保持变量项完整。 */
  it('每一项以运算符打头，变量名不会被拆到两行', () => {
    const items = termItems([
      nameOf('ŷ'),
      opOf('='),
      numOf(1403.2),
      opOf('+'),
      numOf(3.21),
      opOf('·'),
      varOf('温度'),
    ])

    expect(items.map((item) => item.map((term) => term.text).join(''))).toEqual(
      ['ŷ', '=1403.2', '+3.21·温度'],
    )
  })

  /** 验证乘号不作为折行断点。 */
  it('乘号不断行——断在它上面会把「3.21·温度」劈成两半', () => {
    const items = termItems([numOf(3.21), opOf('·'), varOf('温度')])

    expect(items).toHaveLength(1)
  })

  /** 验证空输入返回空分组列表。 */
  it('一项都没有时给空清单，不给一个空组', () => {
    expect(termItems([])).toEqual([])
  })

  /** 验证首项为运算符时不产生前导空组。 */
  it('首项就是运算符时不冒出一个空组', () => {
    expect(termItems([opOf('+'), numOf(1)])).toHaveLength(1)
  })
})

/** 验证线性回归算子的预测与拟合公式生成。 */
describe('线性回归的公式', () => {
  const ports: PortPreview[] = [{ port: 'model', preview: model() }]

  /** 验证预测公式代入截距与系数并默认展开。 */
  it('代入态就是那一行能抄走的式子', () => {
    const spec = pick(
      formulasOf('linear_regression', { blocks: [], ports, config: {} }),
      'predict',
    )

    expect(spec.filled).not.toBeNull()
    expect(formulaText(spec.filled ?? [])).toBe(
      'y = 1403.2 + 3.21*温度 - 0.84*负荷',
    )
    expect(spec.isOpen).toBe(true)
  })

  /** 验证符号态保留求和上下限。 */
  it('符号态里 Σ 的上下限都在', () => {
    const spec = pick(
      formulasOf('linear_regression', { blocks: [], ports, config: {} }),
      'predict',
    )

    expect(formulaText(spec.symbolic)).toBe('y = b0 + sum(j = 1..p, bj*xj)')
  })

  /** 验证负系数以减号连接而非加负号形式。 */
  it('负系数拆成减号，不印成「+ -0.84」', () => {
    const spec = pick(
      formulasOf('linear_regression', { blocks: [], ports, config: {} }),
      'predict',
    )

    expect(formulaText(spec.filled ?? [])).not.toContain('+ -')
  })

  /** 验证极小系数采用科学计数法展示。 */
  it('极小的系数走指数记法而不是一片 0', () => {
    const tiny = model({ coefficients: [['温度', 3e-5]], intercept: 0 })
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports: [{ port: 'model', preview: tiny }],
        config: {},
      }),
      'predict',
    )

    expect(formulaText(spec.filled ?? [])).toBe('y = 0 + 3e-5*温度')
  })

  /** 验证缺少截距时保留首项负号。 */
  it('没有截距时第一项顶上来，符号不丢', () => {
    const headless = model({
      intercept: null,
      coefficients: [['温度', -3.21]],
    })
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports: [{ port: 'model', preview: headless }],
        config: {},
      }),
      'predict',
    )

    expect(formulaText(spec.filled ?? [])).toBe('y = - 3.21*温度')
  })

  /** 验证无系数时回退符号态并说明原因。 */
  it('一个系数都没有时只出符号态，并说清是哪一种「没有」', () => {
    const bare = model({ coefficients: [] })
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports: [{ port: 'model', preview: bare }],
        config: {},
      }),
      'predict',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toBe('当前模型没有可读取的系数。')
  })

  /** 验证摘要裁剪与模型无系数返回不同回退说明。 */
  it('摘要被削掉系数与压根没系数是两句话', () => {
    const trimmed = model({ coefficients: [], isFittedTrimmed: true })
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports: [{ port: 'model', preview: trimmed }],
        config: {},
      }),
      'predict',
    )

    expect(spec.fallback).toContain('摘要超出容量上限')
  })

  /** 验证缺少模型端口时仍提供回退提示。 */
  it('连模型端口都没有时也不空着', () => {
    const spec = pick(
      formulasOf('linear_regression', { blocks: [], ports: [], config: {} }),
      'predict',
    )

    expect(spec.fallback).toBe('当前结果摘要未包含模型，无法代入数值。')
  })

  /** 验证岭回归拟合公式代入正则化系数并附加说明。 */
  it('L2 惩罚项把 alpha 代进去', () => {
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports,
        config: { regularization: 'ridge', ridge_alpha: 0.5 },
      }),
      'fit',
    )

    expect(formulaText(spec.filled ?? [])).toBe(
      'b = argmin sum(i = 1..n, ei^2) + 0.5 sum(j = 1..p, bj^2)',
    )
    expect(spec.notes).toContain('数据已经中心化，截距不进惩罚项。')
  })

  /** 验证无正则化时仅展示普通最小二乘描述。 */
  it('普通最小二乘干脆不画惩罚项', () => {
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports,
        config: { regularization: 'none' },
      }),
      'fit',
    )

    expect(formulaText(spec.filled ?? [])).toContain('普通最小二乘')
    expect(spec.notes).toEqual([])
  })

  /** 验证未记录正则化方式时不假设默认值。 */
  it('这次运行没记下正则化方式时不瞎猜成 0', () => {
    const spec = pick(
      formulasOf('linear_regression', { blocks: [], ports, config: {} }),
      'fit',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toContain('正则化方式')
  })

  /** 验证配置缺少 alpha 时从模型超参读取。 */
  it('config 快照里没有 α 时改从模型超参上取', () => {
    const kept: PortPreview[] = [
      {
        port: 'model',
        preview: model({ hyperParams: [['ridge_alpha', '0.5']] }),
      },
    ]
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports: kept,
        config: { regularization: 'ridge' },
      }),
      'fit',
    )

    expect(formulaText(spec.filled ?? [])).toBe(
      'b = argmin sum(i = 1..n, ei^2) + 0.5 sum(j = 1..p, bj^2)',
    )
  })

  /** 验证两处均无 alpha 时回退文案明确指向 alpha 缺失。 */
  it('两处都取不到 α 时那句话只说 α，不赖到正则化方式头上', () => {
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports,
        config: { regularization: 'ridge' },
      }),
      'fit',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toBe('这次运行没有记下岭回归的 α，代不进')
    expect(spec.fallback).not.toContain('正则化方式')
  })

  /** 验证配置缺少正则化方式时从模型超参回退读取。 */
  it('config 没记下正则化方式时也看一眼模型超参', () => {
    const kept: PortPreview[] = [
      {
        port: 'model',
        preview: model({ hyperParams: [['regularization', 'none']] }),
      },
    ]
    const spec = pick(
      formulasOf('linear_regression', {
        blocks: [],
        ports: kept,
        config: {},
      }),
      'fit',
    )

    expect(formulaText(spec.filled ?? [])).toContain('普通最小二乘')
  })
})

/** 验证逻辑回归算子的判别、概率、分类与几率比公式。 */
describe('逻辑回归的公式', () => {
  const two = model({
    algo: 'logistic_regression',
    task: 'classification',
    classes: [0, 1],
  })
  const ports: PortPreview[] = [{ port: 'model', preview: two }]

  /** 验证判别式代入系数并默认展开。 */
  it('判别式代入系数，且默认就展开', () => {
    const spec = pick(
      formulasOf('logistic_regression', { blocks: [], ports, config: {} }),
      'score',
    )

    expect(formulaText(spec.filled ?? [])).toBe(
      'z = 1403.2 + 3.21*温度 - 0.84*负荷',
    )
    expect(spec.isOpen).toBe(true)
    expect(spec.notes[0]).toContain('sigmoid')
  })

  /** 验证概率公式作为纯说明不提示缺少实参。 */
  it('概率那条是纯口径说明：没有实参可代，也不该报「代不进」', () => {
    const spec = pick(
      formulasOf('logistic_regression', { blocks: [], ports, config: {} }),
      'probability',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toBeNull()
    expect(formulaText(spec.symbolic)).toBe('p(x) = (1) / (1 + exp(-z))')
  })

  /** 验证类别判定公式以最后一个类别作为正类。 */
  it('判成哪一类：正类是后一个类目', () => {
    const spec = pick(
      formulasOf('logistic_regression', { blocks: [], ports, config: {} }),
      'decide',
    )

    expect(formulaText(spec.filled ?? [])).toBe(
      'y = { 1 若 p(x) >= 0.5; 0 若 p(x) < 0.5 }',
    )
    expect(spec.notes[0]).toContain('0.5')
  })

  /** 验证类别判定公式使用配置的分类阈值。 */
  it('判正类的阈值照这一次配的那个印，不写死 0.5', () => {
    const spec = pick(
      formulasOf('logistic_regression', {
        blocks: [],
        ports,
        config: { positive_threshold: 0.7 },
      }),
      'decide',
    )

    expect(formulaText(spec.filled ?? [])).toBe(
      'y = { 1 若 p(x) >= 0.7; 0 若 p(x) < 0.7 }',
    )
    expect(spec.notes[0]).toContain('0.7')
    expect(spec.notes[0]).not.toContain('写死')
  })

  /** 验证判别式说明文本同步反映配置的分类阈值。 */
  it('判别式那句提醒里的阈值也跟着配置走', () => {
    const spec = pick(
      formulasOf('logistic_regression', {
        blocks: [],
        ports,
        config: { positive_threshold: 0.7 },
      }),
      'score',
    )

    expect(spec.notes[0]).toContain('跟 0.7 比')
  })

  /** 验证配置缺少阈值时使用默认阈值 0.5。 */
  it('config 里读不出阈值时退回出厂值，与后端落在同一个数上', () => {
    const spec = pick(
      formulasOf('logistic_regression', { blocks: [], ports, config: {} }),
      'decide',
    )

    expect(formulaText(spec.filled ?? [])).toContain('p(x) >= 0.5')
  })

  /** 验证模型超参中的阈值优先于默认阈值。 */
  it('出厂值只是最后一步：模型超参上有阈值时按它印', () => {
    const kept = model({
      algo: 'logistic_regression',
      task: 'classification',
      classes: [0, 1],
      hyperParams: [['positive_threshold', '0.7']],
    })
    const spec = pick(
      formulasOf('logistic_regression', {
        blocks: [],
        ports: [{ port: 'model', preview: kept }],
        config: {},
      }),
      'decide',
    )

    expect(formulaText(spec.filled ?? [])).toContain('p(x) >= 0.7')
  })

  /** 验证缺少类别信息时不伪造正类标签。 */
  it('摘要里没有类目时不硬编一个正类出来', () => {
    const blind = model({ classes: [] })
    const spec = pick(
      formulasOf('logistic_regression', {
        blocks: [],
        ports: [{ port: 'model', preview: blind }],
        config: {},
      }),
      'decide',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toContain('摘要缺少类别信息')
  })

  /** 验证几率比公式输出正确符号形式。 */
  it('几率比那条给的是业务读法', () => {
    const spec = pick(
      formulasOf('logistic_regression', { blocks: [], ports, config: {} }),
      'odds',
    )

    expect(formulaText(spec.symbolic)).toBe('(p) / (1 - p) = exp(z)')
  })
})

/** 验证训练测试切分算子的样本量与顺序公式。 */
describe('训练测试切分的公式', () => {
  /** 验证样本量公式同时代入两段行数与配置比例。 */
  it('两段行数与配置比例一起代进去', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: split(800, 200),
        config: { test_ratio: 0.2, method: 'time_order' },
      }),
      'size',
    )

    expect(formulaText(spec.filled ?? [])).toBe(
      'n_test = min(max(floor(1000*0.2), 1), 999) = 200, n_train = 800',
    )
    expect(spec.notes).toEqual([])
  })

  /** 验证实际测试占比偏离配置比例时生成提示。 */
  it('配 5% 只有 10 行时实得 10%，必须当场说出来', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: split(9, 1),
        config: { test_ratio: 0.05 },
      }),
      'size',
    )

    expect(spec.notes[0]).toContain('配的是 5%')
    expect(spec.notes[0]).toContain('= 10%')
  })

  /** 验证缺少两路行数时回退符号态并说明原因。 */
  it('两路行数取不到时只出符号态', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: [],
        config: { test_ratio: 0.2 },
      }),
      'size',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toContain('训练集与测试集的行数')
  })

  /** 验证空数据集不产生 NaN 比例结果。 */
  it('一行都没有也不会除出个 NaN', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: split(0, 0),
        config: { test_ratio: 0.2 },
      }),
      'size',
    )

    expect(formulaText(spec.filled ?? [])).toContain('= 0, n_train = 0')
    expect(spec.notes[0]).toContain('= 0%')
  })

  /** 验证随机切分公式包含随机种子与泄漏警告。 */
  it('随机切把泄漏警告写进式子里', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: split(800, 200),
        config: { method: 'random', random_state: 42 },
      }),
      'order',
    )

    expect(formulaText(spec.filled ?? [])).toContain(
      'pi({0, ..., 999}; 种子 42)',
    )
    expect(formulaText(spec.filled ?? [])).toContain('引入训练集')
  })

  /** 验证时序切分将末尾区段作为测试集。 */
  it('按时间切的测试段是最后那一截', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: split(800, 200),
        config: { method: 'time_order' },
      }),
      'order',
    )

    expect(formulaText(spec.filled ?? [])).toContain('{800, ..., 999}')
  })

  /** 验证缺少切分方式时给出方式缺失说明。 */
  it('没记下切分方式时说的是「没记下方式」而不是「没有行数」', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: split(8, 2),
        config: {},
      }),
      'order',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toContain('切分方式')
  })

  /** 验证缺少行数时给出行数缺失说明。 */
  it('两路行数缺席时的措辞另算一档', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: [],
        config: { method: 'random' },
      }),
      'order',
    )

    expect(spec.fallback).toContain('训练集与测试集的行数')
  })
})

/** 验证树回归算子的集成与分裂准则公式。 */
describe('树回归的公式', () => {
  const tree = model({
    algo: 'tree_regressor',
    coefficients: [],
    intercept: null,
    servingChannel: 'binary',
  })
  const ports: PortPreview[] = [{ port: 'model', preview: tree }]

  /** 验证二进制模型回退符号态并说明无法代入系数。 */
  it('通道 B 画不出系数是正常的，措辞要说清这一点', () => {
    const spec = pick(
      formulasOf('tree_regressor', {
        blocks: [],
        ports,
        config: { shape: 'forest' },
      }),
      'ensemble',
    )

    expect(spec.filled).toBeNull()
    expect(spec.fallback).toContain('二进制文件')
    expect(spec.fallback).toContain('无法直接将系数代入公式')
  })

  /** 验证随机森林形态展示平均集成公式与树数量说明。 */
  it('随机森林是一堆树取平均', () => {
    const spec = pick(
      formulasOf('tree_regressor', {
        blocks: [],
        ports,
        config: { shape: 'forest', n_estimators: 100 },
      }),
      'ensemble',
    )

    expect(formulaText(spec.symbolic)).toBe(
      'y(x) = (1) / (M)*sum(m = 1..M, Tm(x))',
    )
    expect(spec.notes).toContain('这次配的是 M = 100 棵树。')
  })

  /** 验证梯度提升形态展示累加公式与学习率符号说明。 */
  it('梯度提升换一副骨架，并交代改不了的学习率', () => {
    const spec = pick(
      formulasOf('tree_regressor', {
        blocks: [],
        ports,
        config: { shape: 'gbdt' },
      }),
      'ensemble',
    )

    expect(formulaText(spec.symbolic)).toBe(
      'y(x) = F0 + nu*sum(m = 1..M, hm(x))',
    )
    expect(spec.notes.some((note) => note.includes('nu = 0.1'))).toBe(false)
    expect(spec.notes.some((note) => note.includes('ν = 0.1'))).toBe(true)
  })

  /** 验证两种树回归形态均包含不外推提示。 */
  it('不外推这条坑两种形态都要说', () => {
    for (const shape of ['forest', 'gbdt']) {
      const spec = pick(
        formulasOf('tree_regressor', { blocks: [], ports, config: { shape } }),
        'ensemble',
      )

      expect(spec.notes[0]).toContain('不外推')
    }
  })

  /** 验证分裂准则作为纯符号说明完整展示方差扣减项。 */
  it('分裂准则是纯口径说明，两个分式都在', () => {
    const spec = pick(
      formulasOf('tree_regressor', { blocks: [], ports, config: {} }),
      'split',
    )

    expect(spec.fallback).toBeNull()
    expect(formulaText(spec.symbolic)).toBe(
      'delta = Var(S) - (|S_L|) / (|S|)*Var(S_L) - (|S_R|) / (|S|)*Var(S_R)',
    )
  })
})

/** 验证公式目录的边界处理与算子覆盖度。 */
describe('骨架表的边界', () => {
  /** 验证未登记算子返回空公式列表而非抛错。 */
  it('没登记的算子给空清单，不是抛错', () => {
    expect(
      formulasOf('将来某个算子', { blocks: [], ports: [], config: {} }),
    ).toEqual([])
  })

  /** 验证全部已注册算子均可查到至少一条公式。 */
  it('59 个算子逐个都登记了', () => {
    expect(formulaCodes()).toHaveLength(59)
    for (const code of [
      'hvac_compliance_zero',
      'split_dataset',
      'linear_regression',
      'logistic_regression',
      'tree_regressor',
      'cast_type',
      'ledger_source',
      'cross_validate',
      'select_columns',
      'time_shift',
      'cyclic_time',
      'split_samples',
      'anomaly_distance',
      'deduplicate',
      'sort_rows',
      'sample_rows',
      'group_aggregate',
      'key_join',
      'concat_rows',
      'text_transform',
      'numeric_transform',
      'column_math',
      'difference',
      'cumulative_stats',
      'describe_stats',
      'correlation',
      'binning',
      'rank_rows',
      'replace_values',
    ]) {
      expect(
        formulasOf(code, { blocks: [], ports: [], config: {} }).length,
        code,
      ).toBeGreaterThan(0)
    }
  })

  /** 验证公式警示项具备独立语义种类。 */
  it('警示项是有的，颜色之外还得有第二重编码', () => {
    const spec = pick(
      formulasOf('split_dataset', {
        blocks: [],
        ports: split(8, 2),
        config: { method: 'random' },
      }),
      'order',
    )
    const terms = (spec.filled ?? []).flatMap((node) =>
      node.node === 'run' ? node.terms : [],
    )

    expect(terms.some((term) => term.kind === 'warn')).toBe(true)
    expect(warnOf('x').kind).toBe('warn')
  })
})
