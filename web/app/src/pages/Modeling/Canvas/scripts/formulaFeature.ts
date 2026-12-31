/** @fileoverview 特征工程算子的公式展示规格定义。 */
import type { FormulaNode } from './formula'
import {
  cases,
  columnOf,
  frac,
  nameOf,
  numOf,
  opOf,
  run,
  sqrt,
  sum,
  varOf,
  warnOf,
} from './formula'
import type { FormulaContext, FormulaSpec } from './formulaArgs'
import {
  NO_BLOCK,
  NO_CONFIG,
  blockAt,
  breakdownItems,
  firstParams,
  fitParamsOf,
  numberAt,
  numberIn,
  numbersAt,
  textsAt,
  textAt,
} from './formulaArgs'
import { niceNumber } from './numbers'
import { recordOf } from './reportBlocks'

const MAX_TERMS = 6 // 公式中最多展开的项数

/**
 * 生成代入中心与尺度参数后的标准化公式行。
 * @param head 列名与对应的拟合参数
 */
function scaleLine(head: [string, Record<string, unknown>] | null) {
  if (head === null) return null
  const center = numberIn(head[1], 'center')
  const scale = numberIn(head[1], 'scale')
  if (center === null || scale === null || scale === 0) return null
  return [
    run(columnOf(head[0], 'z(', ')'), opOf('=')),
    frac(
      [run(columnOf(head[0]), opOf('−'), numOf(center))],
      [run(numOf(scale))],
    ),
  ]
}

/**
 * 构建标准化或归一化算子的公式规格。
 * @param context 公式渲染上下文
 */
function standardScale(context: FormulaContext): FormulaSpec {
  const head = firstParams(fitParamsOf(blockAt(context.blocks, 'fits')))
  const method = textAt(context.config, 'method')
  const isZ = method !== 'minmax'
  return {
    id: 'scale',
    title: isZ ? 'Z 分数标准化' : '最小值与最大值归一化',
    help: isZ
      ? '原值减去均值后除以标准差，结果表示该值偏离均值的标准差倍数。'
      : '以拟合数据的最小值和最大值为基准，分别映射到 0 和 1。超出拟合范围的新值可能小于 0 或大于 1。',
    symbolic: [
      run(varOf('z_j'), opOf('=')),
      frac(
        [run(varOf(isZ ? 'x_j − μ_j' : 'x_j − min_j'))],
        [run(varOf(isZ ? 'σ_j' : 'max_j − min_j'))],
      ),
    ],
    filled: scaleLine(head),
    fallback: head === null ? NO_BLOCK : null,
    isOpen: true,
    legend: isZ
      ? [
          { symbol: 'μ_j', text: '当前列在训练集中的均值' },
          { symbol: 'σ_j', text: '训练行上的标准差（总体口径，除 n）' },
        ]
      : [{ symbol: 'min_j / max_j', text: '当前列在训练集中的最小值和最大值' }],
    notes: [
      '标准化参数基于训练样本，列统计基于全部样本。因此，标准化后的全列均值可能不为 0。',
    ],
  }
}

/**
 * 构建独热编码算子的公式规格。
 * @param context 公式渲染上下文
 */
function oneHotRule(context: FormulaContext): FormulaSpec {
  const items = breakdownItems(blockAt(context.blocks, 'breakdown'))
  const names = items
    .map((one) => one['name'])
    .filter((one): one is string => typeof one === 'string')
    .slice(0, MAX_TERMS)
  const cap = numberAt(context.config, 'max_categories')
  return {
    id: 'encode',
    title: '独热编码与类别映射',
    help: '将每个保留类别转换为一列。样本属于该类别时记为 1，否则记为 0。',
    symbolic: [
      run(
        varOf('e_{j,c}(x)'),
        opOf('='),
        varOf('1[x = c]'),
        nameOf('，列名 = key=c'),
      ),
    ],
    filled:
      names.length === 0
        ? null
        : [run(nameOf('新增特征列'), ...names.map((one) => columnOf(one)))],
    fallback: names.length === 0 ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      {
        symbol: 'C_j',
        text: `保留下来的类目，按 (命中行数降序, 字典序) 排${cap === null ? '' : `，最多 ${niceNumber(cap)} 个`}`,
      },
      { symbol: '1[·]', text: '成立记 1，不成立记 0' },
    ],
    notes: [
      '未知类别与缺失值均编码为全零。两者在编码后无法区分，请结合原始数据分别核查。',
    ],
  }
}

/**
 * 构建特征选择评分算子的公式规格。
 * @param context 公式渲染上下文
 */
function selectScore(context: FormulaContext): FormulaSpec {
  const method = textAt(context.config, 'method')
  const topK = numberAt(context.config, 'top_k')
  const items = breakdownItems(blockAt(context.blocks, 'breakdown'))
  const isVariance = method !== 'correlation'
  const cut = items.length === 0 ? null : cutLine(items, topK)
  return {
    id: 'score',
    title: isVariance ? '特征评分 · 方差' : '特征评分 · 相关系数',
    symbolic: isVariance
      ? [
          run(varOf('s_j'), opOf('=')),
          frac([run(varOf('Σ(x_ij − x̄_j)²'))], [run(varOf('n'))]),
        ]
      : [
          run(varOf('s_j'), opOf('=')),
          frac(
            [run(varOf('|Σ(x − x̄)(y − ȳ)|'))],
            [run(varOf('√(Σ(x − x̄)² · Σ(y − ȳ)²)'))],
          ),
        ],
    filled: cut,
    fallback: cut === null ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      { symbol: 's_j', text: '第 j 列的特征评分' },
      {
        symbol: 'k',
        text: `留下前几名 top_k${topK === null ? '' : ` = ${niceNumber(topK)}`}`,
      },
    ],
    notes: [
      isVariance
        ? '方差受计量单位和取值范围影响。若上游未执行标准化，请先核对不同特征的量纲是否可比。'
        : '相关系数仅使用两列均非空的样本计算。缺失值较多时，有效样本数可能不足。',
      '按 (分数降序, 列名) 排，前 k 名留下。',
    ],
  }
}

/**
 * 生成保留阈值与下一候选分数的截断说明行。
 * @param items 评分明细列表
 * @param topK 保留的特征数量
 */
function cutLine(
  items: readonly Record<string, unknown>[],
  topK: number | null,
): FormulaNode[] | null {
  const kept = items.filter((one) => one['kept'] === true)
  const head = kept[kept.length - 1]
  const next = items[kept.length]
  if (head === undefined) return null
  const line = [
    varOf(`第 ${niceNumber(topK ?? kept.length)} 名`),
    opOf('='),
    numOf(numberIn(head, 'value') ?? 0),
  ]
  if (next === undefined) return [run(...line, nameOf('，后面没有别的列了'))]
  return [
    run(...line),
    run(
      opOf(','),
      varOf('下一名'),
      opOf('='),
      numOf(numberIn(next, 'value') ?? 0),
    ),
  ]
}

/**
 * 构建主成分分析算子的公式规格。
 * @param context 公式渲染上下文
 */
function pcaTerms(context: FormulaContext): FormulaSpec {
  const items = fitParamsOf(blockAt(context.blocks, 'fits'))
  const head = firstParams(items)
  const filled = head === null ? null : pcTerms(head[0], head[1])
  return {
    id: 'component',
    title: '主成分的线性组合',
    help: '主成分由多个原始特征按权重组合而成，用更少的变量保留数据中的主要变化。',
    symbolic: [
      run(varOf('z_k'), opOf('=')),
      sum('j = 1', 'J', [run(varOf('w_kj'), opOf('·'), varOf('(x_j − μ_j)'))]),
    ],
    filled,
    fallback: filled === null ? NO_BLOCK : null,
    isOpen: true,
    legend: [
      { symbol: 'w_kj', text: '载荷：第 k 条主成分给第 j 列的权重' },
      { symbol: 'μ_j', text: '第 j 列在训练行上的中心点' },
      { symbol: 'J', text: '压之前的列数' },
    ],
    notes: [
      '主成分 pc1…pcK 由原始特征线性组合得到，可结合特征权重解释各主成分。',
      '降维输入列含有缺失值时，当前步骤将失败。请先在上游填充缺失值。',
    ],
  }
}

/**
 * 解析单条主成分载荷项。
 * @param raw 原始载荷项数据
 */
function pcTerm(
  raw: unknown,
): { key: string; weight: number; center: number } | null {
  const item = recordOf(raw)
  const key = item['key']
  const weight = numberIn(item, 'weight')
  const center = numberIn(item, 'center')
  if (typeof key !== 'string' || weight === null || center === null) return null
  return { key, weight, center }
}

/**
 * 生成单条主成分的线性组合展开式。
 * @param key 主成分列名
 * @param params 主成分拟合参数
 */
function pcTerms(
  key: string,
  params: Record<string, unknown>,
): FormulaNode[] | null {
  const raw = params['terms']
  if (!Array.isArray(raw)) return null
  const terms = raw.slice(0, MAX_TERMS).map((one) => pcTerm(one))
  const kept = terms.filter((one) => one !== null)
  if (kept.length === 0) return null
  const line = [columnOf(key), opOf('=')]
  for (const one of kept) {
    if (line.length > 2) line.push(opOf(one.weight < 0 ? '−' : '+'))
    else if (one.weight < 0) line.push(opOf('−'))
    line.push(
      numOf(Math.abs(one.weight)),
      opOf('·'),
      columnOf(one.key, '(', ` − ${niceNumber(one.center)})`),
    )
  }
  const total = numberIn(params, 'terms_total') ?? kept.length
  const rest = total - kept.length
  const tail = rest > 0 ? [warnOf(`还有 ${niceNumber(rest)} 项没列出来`)] : []
  return [run(...line, ...tail)]
}

/**
 * 构建时间特征提取算子的公式规格。
 * @param context 公式渲染上下文
 */
function timeParts(context: FormulaContext): FormulaSpec {
  const axis = blockAt(context.blocks, 'axis')
  const offset =
    axis === null ? null : numberIn(axis.payload, 'tz_offset_minutes')
  const parts = textsAt(context.config, 'parts')
  return {
    id: 'parts',
    title: '时间特征提取规则',
    symbolic: [
      run(varOf('t_local'), opOf('='), varOf('t'), opOf('+'), varOf('Δ')),
      run(
        opOf(','),
        varOf('ts_hour ∈ [0, 23]'),
        opOf(','),
        varOf('ts_dayofweek ∈ [0, 6]'),
        nameOf('（周一 = 0）'),
      ),
    ],
    filled:
      offset === null
        ? null
        : [
            run(
              varOf('Δ'),
              opOf('='),
              numOf(offset),
              nameOf(
                `分钟 = UTC${offset < 0 ? '' : '+'}${niceNumber(offset / 60)}`,
              ),
            ),
          ],
    fallback: offset === null ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      { symbol: 'Δ', text: '业务时区相对 UTC 的偏移' },
      { symbol: 'ts_is_weekend', text: '周几 ≥ 5 记 1，否则记 0' },
    ],
    notes: [
      `本次提取的时间特征为${parts.length === 0 ? '所选项目' : parts.join('、')}。`,
      '业务时区设置不正确时，提取出的时间特征可能整体偏移。请核对时区设置。',
    ],
  }
}

/**
 * 构建滞后特征算子的公式规格。
 * @param context 公式渲染上下文
 */
function lagShift(context: FormulaContext): FormulaSpec {
  const lags = numbersAt(context.config, 'lags')
  const kept = [...new Set(lags)].sort((left, right) => left - right)
  return {
    id: 'shift',
    title: '滞后特征取值规则',
    help: '滞后期数按行计算。例如滞后 1 期取上一行的值，实际时间跨度取决于相邻记录的间隔。',
    symbolic: [
      run(varOf('x@lagL_i'), opOf('=')),
      cases([
        { when: 'i > L', then: [run(varOf('x_{i−L}'))] },
        { when: 'i ≤ L', then: [run(varOf('∅'))] },
      ]),
    ],
    filled:
      kept.length === 0
        ? null
        : [
            run(
              varOf('L'),
              opOf('∈'),
              varOf(`{${kept.map((one) => niceNumber(one)).join(', ')}}`),
              ...(kept.length === lags.length
                ? []
                : [
                    warnOf(
                      `配了 ${niceNumber(lags.length)} 档，去重后只造得出 ${niceNumber(kept.length)} 列`,
                    ),
                  ]),
            ),
          ],
    fallback: kept.length === 0 ? NO_CONFIG : null,
    isOpen: false,
    legend: [
      { symbol: 'L', text: '往回取几行' },
      { symbol: 'i', text: '行序号，按当前数据顺序计数' },
    ],
    notes: [
      '滞后特征按行顺序计算。若上游改变了行顺序，请核对记录是否仍按时间排列。',
      '前 L 行缺少足够的历史记录，结果保留为空值，不补零。',
      '此算子依赖历史记录，当前在线推理无法提供这些记录，因此包含该算子的模型无法部署。',
    ],
  }
}

/**
 * 构建滚动窗口特征算子的公式规格。
 * @param context 公式渲染上下文
 */
function rollingWindow(context: FormulaContext): FormulaSpec {
  const width = numberAt(context.config, 'window')
  const stats = textsAt(context.config, 'stats')
  return {
    id: 'window',
    title: '滚动窗口统计范围',
    symbolic: [
      run(
        varOf('S_i'),
        opOf('='),
        varOf('{ x_t : i − W + 1 ≤ t ≤ i, x_t ≠ ∅ }'),
      ),
      run(opOf(','), varOf('m_i'), opOf('='), varOf('|S_i|')),
      run(opOf(','), varOf('std'), opOf('=')),
      sqrt([frac([run(varOf('Σ(x − x̄)²'))], [run(varOf('m_i'))])]),
    ],
    filled:
      width === null
        ? null
        : [
            run(
              varOf('W'),
              opOf('='),
              numOf(width),
              nameOf(`行 = 当前行 + 前 ${niceNumber(width - 1)} 行`),
            ),
          ],
    fallback: width === null ? NO_CONFIG : null,
    isOpen: false,
    legend: [
      { symbol: 'W', text: '窗口长度，含当前行' },
      { symbol: 'm_i', text: '当前窗口内参与计算的非空样本数' },
    ],
    notes: [
      `本次统计指标为${stats.length === 0 ? '所选项目' : stats.join('、')}。`,
      '计算时排除空值，各行的有效样本数 m_i 可能不同。例如 3 期窗口中若有 2 期缺失，均值仅由 1 个样本确定。',
      `前 ${width === null ? 'W − 1' : niceNumber(width - 1)} 行未形成完整窗口，结果保留为空值，不补零。`,
    ],
  }
}

// 特征工程算子与公式规格列表映射
export const FEATURE_FORMULAS = {
  standardize: [standardScale],
  one_hot: [oneHotRule],
  select_feature: [selectScore],
  pca: [pcaTerms],
  time_feature: [timeParts],
  lag_feature: [lagShift],
  rolling_feature: [rollingWindow],
} as const
