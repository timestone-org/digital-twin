/** @fileoverview 建模算子公式目录及按算子编码生成公式列表的入口。 */
import type { FormulaNode, FormulaTerm } from './formula'
import {
  cases,
  columnOf,
  frac,
  nameOf,
  numOf,
  opOf,
  run,
  sum,
  varOf,
  warnOf,
} from './formula'
import type {
  FormulaContext,
  FormulaLegend,
  FormulaMaker,
  FormulaSpec,
} from './formulaArgs'
import {
  frameAt,
  hyperAt,
  hyperNumber,
  modelAt,
  numberAt,
  percent,
  textAt,
} from './formulaArgs'
import { CLEAN_FORMULAS } from './formulaClean'
import { POSTPROCESS_FORMULAS } from './formulaPostprocess'
import { EVAL_FORMULAS } from './formulaEval'
import { FEATURE_FORMULAS } from './formulaFeature'
import { PREPARATION_FORMULAS } from './formulaPreparation'
import { ENERGY_RULE_FORMULAS } from './formulaRules'
import { SUPERVISED_FORMULAS } from './formulaSupervised'
import { UNSUPERVISED_FORMULAS } from './formulaUnsupervised'
import { TABLE_FORMULAS } from './formulaTableOps'
import { VALUE_FORMULAS } from './formulaValueOps'
import { SEQUENCE_STATS_FORMULAS } from './formulaSequenceStats'
import { niceNumber } from './numbers'
import type { ModelPreview } from './preview'

export type { FormulaContext, FormulaLegend, FormulaSpec }

const RATIO_GAP = 0.005 // 触发比例差异提示的最小差值

const DEFAULT_THRESHOLD = 0.5 // 默认正类判定阈值

/**
 * 生成无法代入模型系数时的说明文本。
 * @param model 模型端口预览
 */
function coefFallback(model: ModelPreview | null): string {
  if (model === null) return '当前结果摘要未包含模型，无法代入数值。'
  if (model.servingChannel === 'binary') {
    return '树模型的拟合结果以二进制文件保存，无法直接将系数代入公式。'
  }
  if (model.isFittedTrimmed) {
    return '结果摘要超出容量上限，未包含模型系数。模型训练已完成。'
  }
  return '当前模型没有可读取的系数。'
}

/**
 * 将模型系数列表转换为公式项序列。
 * @param model 模型端口预览
 * @param isHead 首项前是否省略正号
 */
function weightTerms(model: ModelPreview, isHead: boolean): FormulaTerm[] {
  const terms: FormulaTerm[] = []
  for (const [key, weight] of model.coefficients) {
    const first = isHead && terms.length === 0
    if (first) {
      if (weight < 0) terms.push(opOf('−'))
    } else {
      terms.push(opOf(weight < 0 ? '−' : '+'))
    }
    terms.push(numOf(Math.abs(weight)), opOf('·'), columnOf(key))
  }
  return terms
}

/**
 * 生成代入模型系数与截距后的公式行。
 * @param model 模型端口预览
 * @param head 左侧目标符号
 */
function fittedRun(model: ModelPreview, head: FormulaTerm): FormulaNode {
  const intercept = model.intercept
  const lead = intercept === null ? [] : [numOf(intercept)]
  return run(
    head,
    opOf('='),
    ...lead,
    ...weightTerms(model, intercept === null),
  )
}

/**
 * 构建包含符号态与代入态的线性公式规格。
 * @param context 公式上下文
 * @param id 公式标识
 * @param title 公式标题
 * @param head 左侧目标符号
 * @param notes 附加说明列表
 */
function linearShape(
  context: FormulaContext,
  id: string,
  title: string,
  head: FormulaTerm,
  notes: string[],
): FormulaSpec {
  const model = modelAt(context.ports)
  const hasCoef = model !== null && model.coefficients.length > 0
  return {
    id,
    title,
    symbolic: [
      run(head, opOf('='), varOf('β₀'), opOf('+')),
      sum('j = 1', 'p', [run(varOf('βⱼ'), opOf('·'), varOf('xⱼ'))]),
    ],
    filled: hasCoef ? [fittedRun(model, head)] : null,
    fallback: hasCoef ? null : coefFallback(model),
    isOpen: true,
    legend: [
      { symbol: head.text, text: title },
      { symbol: 'β₀', text: '截距' },
      { symbol: 'βⱼ', text: '第 j 个特征列的系数' },
      { symbol: 'xⱼ', text: '第 j 个特征在当前样本中的取值' },
      { symbol: 'p', text: '特征列的个数' },
    ],
    notes,
  }
}

/**
 * 构建线性回归预测公式。
 * @param context 公式上下文
 */
function linearPredict(context: FormulaContext): FormulaSpec {
  return linearShape(context, 'predict', '预测值', varOf('ŷ'), [
    '回归系数受特征量纲影响。未经标准化时，不能直接按系数绝对值比较特征重要性。',
  ])
}

/**
 * 从配置快照或模型超参读取正则化方式与系数。
 * @param context 公式上下文
 */
function ridgeOf(context: FormulaContext): [string, number | null] {
  const configured = textAt(context.config, 'regularization')
  const kind =
    configured === '' ? hyperAt(context.ports, 'regularization') : configured
  const alpha =
    numberAt(context.config, 'ridge_alpha') ??
    hyperNumber(context.ports, 'ridge_alpha')
  return [kind, alpha]
}

/**
 * 生成无法代入正则化系数时的说明文本。
 * @param kind 正则化方式
 */
function alphaFallback(kind: string): string {
  return kind === 'ridge'
    ? '这次运行没有记下岭回归的 α，代不进'
    : '这次运行没有记下正则化方式，代不进 α'
}

/**
 * 构建线性回归系数估计公式。
 * @param context 公式上下文
 */
function linearFit(context: FormulaContext): FormulaSpec {
  const [kind, ridgeAlpha] = ridgeOf(context)
  const alpha = kind === 'none' ? 0 : kind === 'ridge' ? ridgeAlpha : null
  const head = [
    run(varOf('β'), opOf('='), varOf('argmin')),
    sum('i = 1', 'n', [run(varOf('eᵢ²'))]),
  ]
  const penalty: FormulaNode[] =
    alpha === null || alpha === 0
      ? [run(nameOf('（普通最小二乘，没有惩罚项）'))]
      : [run(opOf('+'), numOf(alpha)), sum('j = 1', 'p', [run(varOf('βⱼ²'))])]
  return {
    id: 'fit',
    title: '回归系数估计',
    symbolic: [
      ...head,
      run(opOf('+'), varOf('α')),
      sum('j = 1', 'p', [run(varOf('βⱼ²'))]),
    ],
    filled: alpha === null ? null : [...head, ...penalty],
    fallback: alpha === null ? alphaFallback(kind) : null,
    isOpen: false,
    legend: [
      { symbol: 'eᵢ', text: '第 i 行的残差 yᵢ − β₀ − Σ βⱼ·xᵢⱼ' },
      { symbol: 'α', text: '岭回归的惩罚强度，普通最小二乘是 0' },
      { symbol: 'n', text: '训练集行数' },
    ],
    notes:
      alpha !== null && alpha > 0 ? ['数据已经中心化，截距不进惩罚项。'] : [],
  }
}

/**
 * 构建切分样本数的代入公式与差异提示。
 * @param train 训练集行数
 * @param test 测试集行数
 * @param ratio 配置的测试集比例
 */
function splitFilled(
  train: number,
  test: number,
  ratio: number,
): { nodes: FormulaNode[]; notes: string[] } {
  const total = train + test
  const taken = `min(max(⌊${niceNumber(total)}·${niceNumber(ratio)}⌋, 1), ${niceNumber(total - 1)})`
  const actual = total === 0 ? 0 : test / total
  const nodes = [
    run(
      varOf('n_test'),
      opOf('='),
      varOf(taken),
      opOf('='),
      numOf(test),
      opOf(','),
      varOf('n_train'),
      opOf('='),
      numOf(train),
    ),
  ]
  if (Math.abs(actual - ratio) < RATIO_GAP) return { nodes, notes: [] }
  return {
    nodes,
    notes: [
      `配的是 ${percent(ratio)}，一共 ${niceNumber(total)} 行；向下取整再夹到至少 1 行之后实际切出 ${niceNumber(test)} 行 = ${percent(actual)}。`,
    ],
  }
}

/**
 * 构建训练集与测试集样本数公式。
 * @param context 公式上下文
 */
function splitSize(context: FormulaContext): FormulaSpec {
  const ratio = numberAt(context.config, 'test_ratio')
  const train = frameAt(context.ports, 'train')
  const test = frameAt(context.ports, 'test')
  const body =
    train === null || test === null || ratio === null
      ? null
      : splitFilled(train.rowCount, test.rowCount, ratio)
  return {
    id: 'size',
    title: '训练集与测试集样本数',
    symbolic: [
      run(
        varOf('n_test'),
        opOf('='),
        varOf('min(max(⌊N·r⌋, 1), N − 1)'),
        opOf(','),
        varOf('n_train'),
        opOf('='),
        varOf('N − n_test'),
      ),
    ],
    filled: body?.nodes ?? null,
    fallback:
      body === null
        ? '结果摘要未包含训练集与测试集的行数，无法代入数值。'
        : null,
    isOpen: true,
    legend: [
      { symbol: 'N', text: '切分前的总行数' },
      { symbol: 'r', text: '配置的测试集比例' },
    ],
    notes: body?.notes ?? [],
  }
}

/**
 * 构建测试集样本下标划分规则的代入公式。
 * @param method 切分方式
 * @param seed 随机种子
 * @param train 训练集行数
 * @param test 测试集行数
 */
function orderFilled(
  method: string,
  seed: number | null,
  train: number,
  test: number,
): FormulaNode[] | null {
  const total = train + test
  if (method === 'time_order') {
    return [
      run(
        varOf('I_test'),
        opOf('='),
        varOf(`{${niceNumber(train)}, …, ${niceNumber(total - 1)}}`),
        nameOf('按时间顺序选取末段样本作为测试集'),
      ),
    ]
  }
  if (method !== 'random') return null
  const label = seed === null ? '' : `; 种子 ${niceNumber(seed)}`
  return [
    run(
      varOf('I_test'),
      opOf('='),
      varOf(
        `π({0, …, ${niceNumber(total - 1)}}${label}) 的最后 ${niceNumber(test)} 个`,
      ),
      warnOf('随机划分可能将未来信息引入训练集'),
    ),
  ]
}

/**
 * 构建测试集划分规则公式。
 * @param context 公式上下文
 */
function splitOrder(context: FormulaContext): FormulaSpec {
  const train = frameAt(context.ports, 'train')
  const test = frameAt(context.ports, 'test')
  const blind = train === null || test === null
  const filled = blind
    ? null
    : orderFilled(
        textAt(context.config, 'method'),
        numberAt(context.config, 'random_state'),
        train.rowCount,
        test.rowCount,
      )
  return {
    id: 'order',
    title: '测试集划分规则',
    symbolic: [
      run(varOf('I_test'), opOf('=')),
      cases([
        {
          when: 'method = time_order',
          then: [run(varOf('{N − n_test, …, N − 1}'))],
        },
        {
          when: 'method = random',
          then: [run(varOf('π({0, …, N − 1}) 的最后 n_test 个'))],
        },
      ]),
    ],
    filled,
    fallback: blind
      ? '结果摘要未包含训练集与测试集的行数，无法代入数值。'
      : filled === null
        ? '这次运行没有记下切分方式，代不进实参'
        : null,
    isOpen: false,
    legend: [
      { symbol: 'I_test', text: '进了测试集的那些行的下标' },
      { symbol: 'π', text: '按随机种子生成的一个全排列' },
    ],
    notes: [],
  }
}

/**
 * 读取正类判定阈值，缺省时使用默认阈值。
 * @param context 公式上下文
 */
function thresholdOf(context: FormulaContext): number {
  return (
    numberAt(context.config, 'positive_threshold') ??
    hyperNumber(context.ports, 'positive_threshold') ??
    DEFAULT_THRESHOLD
  )
}

/**
 * 构建逻辑回归判别式公式。
 * @param context 公式上下文
 */
function logitScore(context: FormulaContext): FormulaSpec {
  const line = niceNumber(thresholdOf(context))
  return linearShape(context, 'score', '判别式 z', varOf('z'), [
    `⚠ z 还要过一层 sigmoid 再跟 ${line} 比，别把这些系数当线性回归的系数直接读。`,
  ])
}

/** 构建逻辑回归概率转换公式。 */
function logitProbability(): FormulaSpec {
  return {
    id: 'probability',
    title: '逻辑回归概率转换',
    symbolic: [
      run(varOf('p(x)'), opOf('=')),
      frac([run(varOf('1'))], [run(varOf('1'), opOf('+'), varOf('exp(−z)'))]),
    ],
    filled: null,
    fallback: null,
    isOpen: false,
    legend: [{ symbol: 'p(x)', text: '当前样本属于正类的预测概率' }],
    notes: ['计算指数前，将 z 限制在 [−700, 700] 内，避免数值溢出。'],
  }
}

/**
 * 构建逻辑回归分类判定规则公式。
 * @param context 公式上下文
 */
function logitDecide(context: FormulaContext): FormulaSpec {
  const model = modelAt(context.ports)
  const [low, high] = model?.classes ?? []
  const known = low !== undefined && high !== undefined
  const line = niceNumber(thresholdOf(context))
  /**
   * 按判定阈值生成双分支类别规则节点。
   * @param small 负类符号
   * @param large 正类符号
   */
  const rule = (small: FormulaTerm, large: FormulaTerm): FormulaNode[] => [
    run(varOf('ŷ'), opOf('=')),
    cases([
      { when: `p(x) ≥ ${line}`, then: [run(large)] },
      { when: `p(x) < ${line}`, then: [run(small)] },
    ]),
  ]
  return {
    id: 'decide',
    title: '分类判定规则',
    symbolic: rule(varOf('c₀'), varOf('c₁')),
    filled: known ? rule(numOf(low), numOf(high)) : null,
    fallback: known ? null : '结果摘要缺少类别信息，无法确定正类。',
    isOpen: false,
    legend: [{ symbol: 'c₀ / c₁', text: '目标列的两个类目，升序；c₁ 是正类' }],
    notes: [
      `本次正类判定阈值为 ${line}，分类指标均按该阈值计算。调低阈值通常有利于提高召回率，调高阈值通常有利于提高精确率。`,
      'penalty 与 solver 用的是 sklearn 的默认值，本仓只传了截距开关与 C。',
    ],
  }
}

/** 构建逻辑回归优势比公式。 */
function logitOdds(): FormulaSpec {
  return {
    id: 'odds',
    title: '优势比（OR）',
    help: '保持其他特征不变时，某项特征每增加一个单位，正类与负类的概率之比将乘以该特征的优势比。',
    symbolic: [
      frac([run(varOf('p'))], [run(varOf('1'), opOf('−'), varOf('p'))]),
      run(opOf('='), varOf('exp(z)')),
    ],
    filled: null,
    fallback: null,
    isOpen: false,
    legend: [{ symbol: 'p / (1 − p)', text: '出事与不出事的几率之比' }],
    notes: [
      '某一列每加 1 个单位，出事的几率乘 exp(βⱼ) 倍——这是逻辑回归唯一能直接讲给业务听的读法。',
    ],
  }
}

/**
 * 构建树模型集成预测公式。
 * @param context 公式上下文
 */
function treeEnsemble(context: FormulaContext): FormulaSpec {
  const shape = textAt(context.config, 'shape')
  const trees = numberAt(context.config, 'n_estimators')
  const isBoost = shape === 'gbdt'
  const notes = [
    '⚠ 两种都是分段常数：x 落在训练区间之外时，预测值恒等于边界那片叶子的值——树不外推。',
  ]
  if (isBoost) {
    notes.push('学习率 ν = 0.1（算法默认值），当前算子不支持调整此参数。')
  }
  if (trees !== null) notes.push(`这次配的是 M = ${niceNumber(trees)} 棵树。`)
  return {
    id: 'ensemble',
    title: isBoost ? '梯度提升预测值计算' : '随机森林预测值计算',
    symbolic: isBoost
      ? [
          run(
            varOf('ŷ(x)'),
            opOf('='),
            varOf('F₀'),
            opOf('+'),
            varOf('ν'),
            opOf('·'),
          ),
          sum('m = 1', 'M', [run(varOf('hₘ(x)'))]),
        ]
      : [
          run(varOf('ŷ(x)'), opOf('=')),
          frac([run(varOf('1'))], [run(varOf('M'))]),
          run(opOf('·')),
          sum('m = 1', 'M', [run(varOf('Tₘ(x)'))]),
        ],
    filled: null,
    fallback: coefFallback(modelAt(context.ports)),
    isOpen: false,
    legend: [
      { symbol: 'M', text: '树的棵数' },
      { symbol: isBoost ? 'hₘ' : 'Tₘ', text: '第 m 棵树' },
      ...(isBoost
        ? [{ symbol: 'F₀', text: '起点，取训练集目标列的均值' }]
        : []),
    ],
    notes,
  }
}

/** 构建决策树节点分裂条件公式。 */
function treeSplit(): FormulaSpec {
  return {
    id: 'split',
    title: '决策树节点分裂条件',
    symbolic: [
      run(varOf('Δ'), opOf('='), varOf('Var(S)'), opOf('−')),
      frac([run(varOf('|S_L|'))], [run(varOf('|S|'))]),
      run(opOf('·'), varOf('Var(S_L)'), opOf('−')),
      frac([run(varOf('|S_R|'))], [run(varOf('|S|'))]),
      run(opOf('·'), varOf('Var(S_R)')),
    ],
    filled: null,
    fallback: null,
    isOpen: false,
    legend: [
      { symbol: 'S', text: '当前节点包含的样本集合' },
      { symbol: 'S_L / S_R', text: '切开之后落到左右两边的行' },
    ],
    notes: ['每次分裂选择使 Δ 最大的切分点。'],
  }
}

/**
 * 构建无目标列样本切分数量公式。
 * @param context 公式上下文
 */
function splitSamples(context: FormulaContext): FormulaSpec {
  const spec = splitSize(context)
  return {
    ...spec,
    isOpen: false,
    notes: [...spec.notes, '按时间顺序保留末段测试样本，不需要目标列。'],
  }
}

// 按算子编码索引的公式生成器表
const CATALOG: Record<string, readonly FormulaMaker[]> = {
  ...CLEAN_FORMULAS,
  ...FEATURE_FORMULAS,
  ...EVAL_FORMULAS,
  ...PREPARATION_FORMULAS,
  ...ENERGY_RULE_FORMULAS,
  ...SUPERVISED_FORMULAS,
  ...UNSUPERVISED_FORMULAS,
  ...TABLE_FORMULAS,
  ...VALUE_FORMULAS,
  ...SEQUENCE_STATS_FORMULAS,
  ...POSTPROCESS_FORMULAS,
  split_dataset: [splitSize, splitOrder],
  split_samples: [splitSamples],
  linear_regression: [linearPredict, linearFit],
  logistic_regression: [logitScore, logitProbability, logitDecide, logitOdds],
  tree_regressor: [treeEnsemble, treeSplit],
}

/** 返回已登记公式的算子编码列表。 */
export function formulaCodes(): string[] {
  return Object.keys(CATALOG).sort()
}

/**
 * 按算子编码与上下文生成公式列表。
 * @param code 算子编码
 * @param context 公式上下文
 */
export function formulasOf(
  code: string,
  context: FormulaContext,
): FormulaSpec[] {
  return (CATALOG[code] ?? []).map((make) => make(context))
}
