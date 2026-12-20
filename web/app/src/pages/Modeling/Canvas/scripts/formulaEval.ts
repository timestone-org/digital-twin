/** @fileoverview 评估类算子的公式说明与指标代入配置。 */
import type { FormulaNode } from './formula'
import { frac, nameOf, numOf, opOf, run, sqrt, sum, varOf } from './formula'
import type { FormulaContext, FormulaSpec } from './formulaArgs'
import {
  NO_BLOCK,
  blockAt,
  breakdownItems,
  itemAt,
  numberAt,
  numberIn,
  textAt,
} from './formulaArgs'
import { niceNumber } from './numbers'
import { tableExplanation } from './formulaTabularArgs'

// 评估指标分组标题映射
const METRIC_TITLES = {
  regression: '回归指标',
  classification: '分类指标',
  residual: '残差统计量',
  folds: '逐折分数',
} as const

/**
 * 读取指定指标分组中的单项数值。
 * @param context 公式上下文
 * @param title 指标分组标题
 * @param key 指标键名
 */
function metricAt(context: FormulaContext, title: string, key: string) {
  const items = breakdownItems(blockAt(context.blocks, 'breakdown', title))
  const found = itemAt(items, key)
  return found === null ? null : numberIn(found, 'value')
}

/**
 * 构建决定系数公式说明。
 * @param context 公式上下文
 */
function r2Formula(context: FormulaContext): FormulaSpec {
  const value = metricAt(context, METRIC_TITLES.regression, 'r2')
  return {
    id: 'r2',
    title: '决定系数（R²）',
    help: '将模型误差与使用实际值均值预测的误差进行比较。越接近 1，拟合越好。负值表示模型在这批样本上表现低于均值基准。',
    symbolic: [
      run(varOf('R²'), opOf('='), varOf('1'), opOf('−')),
      frac([run(varOf('Σ e_i²'))], [run(varOf('Σ (y_i − ȳ)²'))]),
    ],
    filled: value === null ? null : [run(varOf('R²'), opOf('='), numOf(value))],
    fallback:
      value === null
        ? 'R² 不可用。当实际值均相同时，分母为 0，R² 无定义。'
        : null,
    isOpen: value === null,
    legend: [
      { symbol: 'e_i', text: '第 i 行的残差 = 真值 − 预测值' },
      { symbol: 'ȳ', text: '真值这一列的均值' },
    ],
    notes: [
      '实际值波动较小时，较小的预测误差也可能明显降低 R²。建议同时参考绝对误差。',
    ],
  }
}

/**
 * 构建回归误差指标公式说明。
 * @param context 公式上下文
 */
function errorFormulas(context: FormulaContext): FormulaSpec {
  const mape = metricAt(context, METRIC_TITLES.regression, 'mape')
  const rmse = metricAt(context, METRIC_TITLES.regression, 'rmse')
  return {
    id: 'errors',
    title: '回归误差指标（RMSE、MAE、MAPE）',
    help: '均方根误差（RMSE）对较大偏差更敏感。平均绝对误差（MAE）表示平均偏差幅度。平均绝对百分比误差（MAPE）反映相对偏差。',
    symbolic: [
      run(nameOf('RMSE'), opOf('=')),
      sqrt([frac([run(varOf('Σ e_i²'))], [run(varOf('n'))])]),
      run(opOf(','), nameOf('MAE'), opOf('=')),
      frac([run(varOf('Σ |e_i|'))], [run(varOf('n'))]),
      run(opOf(','), nameOf('MAPE'), opOf('=')),
      frac([run(numOf(100))], [run(varOf('|Z|'))]),
      run(opOf('·'), varOf('Σ_{i∈Z}')),
      frac([run(varOf('|e_i|'))], [run(varOf('|y_i|'))]),
    ],
    filled:
      rmse === null
        ? null
        : [
            run(nameOf('RMSE'), opOf('='), numOf(rmse)),
            ...(mape === null
              ? []
              : [
                  run(
                    opOf(','),
                    nameOf('MAPE'),
                    opOf('='),
                    numOf(mape),
                    nameOf('%'),
                  ),
                ]),
          ],
    fallback:
      mape === null && rmse !== null
        ? '计算 MAPE 时排除实际值为 0 的样本。无有效样本时，该指标无定义。'
        : rmse === null
          ? NO_BLOCK
          : null,
    isOpen: mape === null,
    legend: [
      { symbol: 'n', text: '参与评估的行数' },
      { symbol: 'Z', text: '实际值非零的样本集合' },
    ],
    notes: ['RMSE 和 MAE 与目标列的单位相同，需结合实际数值范围判断误差大小。'],
  }
}

/**
 * 构建宏平均或加权分类指标公式说明。
 * @param context 公式上下文
 */
function averagedClassification(context: FormulaContext): FormulaSpec {
  const weighted = textAt(context.config, 'average') === 'weighted'
  return tableExplanation(context, {
    id: 'confusion',
    title: weighted ? '按真实样本数加权的分类指标' : '各类等权的宏平均分类指标',
    expressions: [
      weighted
        ? 'metric_weighted = sum_c(support_c·metric_c) / sum_c(support_c)'
        : 'metric_macro = sum_c(metric_c) / 有定义的类数',
    ],
    parameters: [['average', '汇总方式']],
    legend: [
      {
        symbol: 'metric_c',
        text: '对类别 c 一对其余计算的精确率、召回率或 F1',
      },
      { symbol: 'support_c', text: '类别 c 的真实样本数' },
    ],
    notes: [
      '每个指标独立排除无定义的类别，并按剩余类别重新计算分母；没有有效权重时留空，不补零。',
      'F1 是逐类算出后再平均，不是对平均精确率和召回率再取调和平均。',
      '准确率仍为全部测试样本预测正确的比例；这些汇总不对应单一正类，也不生成单类概率曲线。',
    ],
  })
}

/**
 * 构建混淆矩阵与分类指标公式说明。
 * @param context 公式上下文
 */
function confusionFormula(context: FormulaContext): FormulaSpec {
  if (['macro', 'weighted'].includes(textAt(context.config, 'average')))
    return averagedClassification(context)
  const precision = metricAt(context, METRIC_TITLES.classification, 'precision')
  const recall = metricAt(context, METRIC_TITLES.classification, 'recall')
  const label = numberAt(context.config, 'positive_label')
  const blind = precision === null || recall === null
  return {
    id: 'confusion',
    title: '混淆矩阵与分类指标',
    help: '精确率衡量预测为正类的样本中有多少确实为正类。召回率衡量实际正类中有多少被正确识别。F1 是二者的调和平均数。',
    symbolic: [
      run(varOf('P'), opOf('=')),
      frac([run(varOf('TP'))], [run(varOf('TP + FP'))]),
      run(opOf(','), varOf('R'), opOf('=')),
      frac([run(varOf('TP'))], [run(varOf('TP + FN'))]),
      run(opOf(','), varOf('F₁'), opOf('=')),
      frac([run(varOf('2PR'))], [run(varOf('P + R'))]),
    ],
    filled: blind
      ? null
      : [
          run(
            varOf('P'),
            opOf('='),
            numOf(precision),
            opOf(','),
            varOf('R'),
            opOf('='),
            numOf(recall),
          ),
        ],
    fallback: blind
      ? '部分分类指标无定义。没有预测为正类的样本时，精确率的分母为 0。没有实际正类样本时，召回率的分母为 0。'
      : null,
    isOpen: blind,
    legend: [
      {
        symbol: 'TP',
        text: `真的是正类${label === null ? '' : `「${niceNumber(label)}」`}、也判成了正类的行数`,
      },
      { symbol: 'FP', text: '实际为负类、预测为正类的样本数' },
      { symbol: 'FN', text: '实际为正类、预测为负类的样本数' },
    ],
    notes: [
      '矩阵的行对应实际类别，列对应预测类别。对角线表示分类正确的样本数。',
      '类别列表取自测试集。若测试集中不存在正类样本，混淆矩阵将不含对应行。',
    ],
  }
}

/**
 * 构建残差均值与离散程度公式说明。
 * @param context 公式上下文
 */
function residualStats(context: FormulaContext): FormulaSpec {
  const mean = metricAt(context, METRIC_TITLES.residual, 'residual_mean')
  const std = metricAt(context, METRIC_TITLES.residual, 'residual_std')
  return {
    id: 'spread',
    title: '残差均值与离散程度',
    symbolic: [
      run(varOf('ē'), opOf('=')),
      frac([run(varOf('Σ e_i'))], [run(varOf('n'))]),
      run(opOf(','), varOf('s_e'), opOf('=')),
      sqrt([frac([run(varOf('Σ (e_i − ē)²'))], [run(varOf('n'))])]),
    ],
    filled:
      mean === null || std === null
        ? null
        : [
            run(
              varOf('ē'),
              opOf('='),
              numOf(mean),
              opOf(','),
              varOf('s_e'),
              opOf('='),
              numOf(std),
            ),
          ],
    fallback: mean === null || std === null ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      { symbol: 'ē', text: '残差均值，用于判断整体偏差方向' },
      { symbol: 's_e', text: '残差的离散度（总体口径，除 n）' },
    ],
    notes: [
      '总体标准差的方差分母为 n，Excel 的 STDEV 函数使用 n−1。核对时请选择一致的计算口径。',
      '将残差排序后，按位置 t = q(n−1) 在相邻数值间进行线性插值。',
    ],
  }
}

/**
 * 构建置换特征重要性公式说明。
 * @param context 公式上下文
 */
function permutationFormula(context: FormulaContext): FormulaSpec {
  const repeats = numberAt(context.config, 'repeats')
  const base = blockAt(context.blocks, 'breakdown', '打乱前的基线分')
  const baseline = base === null ? null : numberIn(base.payload, 'baseline')
  return {
    id: 'permutation',
    title: '置换特征重要性',
    help: '随机打乱单个特征的取值，观察模型评分的平均下降幅度。降幅越大，模型在这批样本上越依赖该特征。',
    symbolic: [
      run(varOf('I_j'), opOf('=')),
      frac([run(varOf('1'))], [run(varOf('R'))]),
      run(opOf('·')),
      sum('r = 1', 'R', [run(varOf('[ s(y, f(X)) − s(y, f(X^π)) ]'))]),
    ],
    filled:
      baseline === null
        ? null
        : [
            run(
              varOf('s(y, f(X))'),
              opOf('='),
              numOf(baseline),
              ...(repeats === null
                ? []
                : [opOf(','), varOf('R'), opOf('='), numOf(repeats)]),
            ),
          ],
    fallback: baseline === null ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      { symbol: 'R', text: '每列的置换次数' },
      { symbol: 'X^π', text: '仅随机重排第 j 列后的数据' },
      { symbol: 's', text: '打分口径：回归是 R²、分类是准确率' },
    ],
    notes: [
      'I_j ≤ 0 表示本次置换未降低平均评分。特征相关性或样本噪声都可能影响结果，删除特征前应重新验证。',
      '请结合置换前的基准评分判断下降幅度。',
    ],
  }
}

/**
 * 构建交叉验证折数代入公式。
 * @param configured 配置折数
 * @param got 实际得到折数
 * @param isChain 是否为前向链验证
 */
function foldFilled(
  configured: number,
  got: number,
  isChain: boolean,
): FormulaNode[] {
  return [
    run(
      varOf('K'),
      opOf('='),
      numOf(configured),
      opOf(','),
      varOf('实得'),
      opOf('='),
      numOf(got),
      nameOf(isChain ? '折（第一折没有可训的行，整折丢弃）' : '折'),
    ),
  ]
}

/**
 * 构建交叉验证公式说明。
 * @param context 公式上下文
 */
function foldFormula(context: FormulaContext): FormulaSpec {
  const method = textAt(context.config, 'method')
  const configured = numberAt(context.config, 'folds')
  const isChain = method !== 'kfold'
  const rows = blockAt(context.blocks, 'rows')
  const got = rows === null ? null : foldCount(rows.payload)
  const blind = configured === null || got === null
  return {
    id: 'folds',
    title: isChain ? '前向链交叉验证' : 'K 折交叉验证',
    symbolic: [
      run(
        varOf('w'),
        opOf('='),
        varOf('⌊N / K⌋'),
        opOf(','),
        varOf('T_k'),
        opOf('='),
        varOf('[kw, (k+1)w)'),
      ),
      run(
        opOf(','),
        varOf('Tr_k'),
        opOf('='),
        varOf(isChain ? '[0, kw)' : '全部行 \\ T_k'),
      ),
    ],
    filled: blind ? null : foldFilled(configured, got, isChain),
    fallback: blind ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      { symbol: 'N', text: '总行数' },
      { symbol: 'w', text: '每折测试样本数，余下的样本计入最后一折' },
      { symbol: 'T_k / Tr_k', text: '第 k 折的测试段与训练段' },
    ],
    notes: [
      isChain
        ? '每轮仅使用测试段之前的数据训练。首段只用于训练，实际评估轮数比配置折数少一轮。'
        : 'K 折验证可能使用未来数据预测过去的样本，导致时序数据的评估结果偏高。',
      '均值远离零时，可用标准差与均值绝对值之比衡量各折指标的相对波动。',
    ],
  }
}

/**
 * 从漏斗数据中提取实际得到的折数。
 * @param payload 报告块载荷
 */
function foldCount(payload: Record<string, unknown>): number | null {
  const funnel = payload['funnel']
  if (!Array.isArray(funnel)) return null
  for (const one of funnel) {
    if (typeof one !== 'object' || one === null) continue
    const item = one as Record<string, unknown>
    if (item['name'] === '实得折数') return numberIn(item, 'value')
  }
  return null
}

// 评估算子公式构建器映射
export const EVAL_FORMULAS = {
  regression_metrics: [r2Formula, errorFormulas],
  classification_metrics: [confusionFormula],
  residual_analysis: [residualStats],
  feature_importance: [permutationFormula],
  cross_validate: [foldFormula],
} as const
