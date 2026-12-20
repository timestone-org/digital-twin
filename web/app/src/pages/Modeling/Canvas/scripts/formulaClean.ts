/** @fileoverview 构建取数与预处理算子的公式骨架与实参代入说明。 */
import type { FormulaCase, FormulaNode } from './formula'
import {
  cases,
  columnOf,
  frac,
  nameOf,
  numOf,
  opOf,
  run,
  sqrt,
  varOf,
} from './formula'
import type { FormulaContext, FormulaSpec } from './formulaArgs'
import {
  NO_BLOCK,
  NO_CONFIG,
  blockAt,
  firstParams,
  fitParamsOf,
  numberAt,
  numberIn,
  percent,
  textAt,
} from './formulaArgs'
import { niceNumber } from './numbers'

const BUCKET_MS = 'bucket_ms' // 重采样桶宽毫秒数字段名

/**
 * 构建台账取数范围算子的公式说明。
 *
 * @param context 公式上下文
 */
function windowRows(context: FormulaContext): FormulaSpec {
  const limit = numberAt(context.config, 'row_limit')
  const table = textAt(context.config, 'table_code')
  const rows = blockAt(context.blocks, 'rows')
  const took = rows === null ? null : numberIn(rows.payload, 'after')
  return {
    id: 'window',
    title: '台账取数范围',
    symbolic: [
      run(
        varOf('rows'),
        opOf('='),
        varOf('last'),
        varOf('L'),
        varOf('{ r ∈ T : t_since ≤ t(r) ≤ t_until }'),
      ),
    ],
    filled:
      limit === null
        ? null
        : [
            run(
              varOf('rows'),
              opOf('='),
              varOf('last'),
              numOf(limit),
              columnOf(table || 'T', '{ r ∈ ', ' : 时间窗内 }'),
              ...(took === null ? [] : [opOf('='), numOf(took), nameOf('行')]),
            ),
          ],
    fallback: limit === null ? NO_CONFIG : null,
    isOpen: false,
    legend: [
      { symbol: 'T', text: '台账表' },
      { symbol: 'L', text: '行数上限 row_limit' },
      { symbol: 'last', text: '按时间倒序保留最新记录' },
    ],
    notes: [
      '取数达到上限时，较早的记录会被截断。可提高行数上限，或缩短查询时段后重新运行。',
    ],
  }
}

/**
 * 构建台账时间对齐匹配算子的公式说明。
 *
 * @param context 公式上下文
 */
function joinMatch(context: FormulaContext): FormulaSpec {
  const tolerance = numberAt(context.config, 'tolerance_ms')
  const how = textAt(context.config, 'how')
  return {
    id: 'match',
    title: '时间对齐与记录匹配',
    symbolic: [
      run(varOf('j(i)'), opOf('='), varOf('argmin')),
      run(varOf('|t_j^R − t_i^L|'), varOf('，且这个差 ≤ τ')),
    ],
    filled:
      tolerance === null
        ? null
        : [
            run(
              varOf('τ'),
              opOf('='),
              numOf(tolerance),
              nameOf('毫秒'),
              opOf('='),
              varOf(`${niceNumber(tolerance / 1000)} 秒`),
            ),
          ],
    fallback: tolerance === null ? NO_CONFIG : null,
    isOpen: false,
    legend: [
      { symbol: 'tᴸ / tᴿ', text: '左表和右表中待匹配记录的时间戳' },
      { symbol: 'τ', text: '时间容差 tolerance_ms，时间差超过该值时不匹配' },
    ],
    notes: [
      how === 'left'
        ? '保留左表中未匹配的记录，右表对应列留空，不补零。'
        : '仅保留左表中匹配成功的记录。',
      '右表中的同一条记录可匹配左表中的多条记录。核对结果时请注意重复匹配。',
    ],
  }
}

/**
 * 生成类型转换失败分支的公式条件行。
 *
 * @param onError 转换失败处理策略
 */
function castFailureRows(onError: string): FormulaCase[] {
  if (onError === 'coerce' || onError === 'error') {
    return [
      {
        when: '转换失败（当前配置）',
        then: [run(onError === 'error' ? varOf('当场报错') : varOf('∅'))],
      },
    ]
  }
  return [
    { when: '转换失败且 on_error = coerce', then: [run(varOf('∅'))] },
    { when: '转换失败且 on_error = error', then: [run(varOf('当场报错'))] },
  ]
}

/**
 * 生成类型转换失败处理策略的说明文案。
 *
 * @param onError 转换失败处理策略
 */
function castFailureNote(onError: string): string {
  if (onError === 'coerce') {
    return '转换失败的单元格将设为空值，当前步骤继续执行。失败数量见类型转换统计。'
  }
  if (onError === 'error')
    return '任一单元格转换失败时，整个步骤将报错并停止，不生成转换结果。'
  return '本次记录未保存转型失败时的处理方式；coerce 将该格留空，error 会中止本步。'
}

/**
 * 构建数据类型转换算子的公式说明。
 *
 * @param context 公式上下文
 */
function castRule(context: FormulaContext): FormulaSpec {
  const onError = textAt(context.config, 'on_error')
  const to = textAt(context.config, 'to')
  const rows: { when: string; then: FormulaNode[] }[] = [
    { when: 'v 是空', then: [run(varOf('∅'))] },
    ...(to === 'number'
      ? [{ when: 'v 是 true / false', then: [run(varOf('1.0 / 0.0'))] }]
      : []),
    {
      when: 'v 解析得动',
      then: [run(nameOf(`${to === '' ? '目标类型' : to}(v)`))],
    },
    ...castFailureRows(onError),
  ]
  return {
    id: 'cast',
    title: '数据类型转换规则',
    symbolic: [run(varOf('cast(v)'), opOf('=')), cases(rows)],
    filled: null,
    fallback: null,
    isOpen: false,
    legend: [{ symbol: 'v', text: '转换前的原始值' }],
    notes: [castFailureNote(onError)],
  }
}

/**
 * 生成缺失值删除规则的符号表达式。
 *
 * @param isColumn 是否按列删除
 * @param isAny 是否满足任一列为空即删除
 */
function dropShape(isColumn: boolean, isAny: boolean): FormulaNode[] {
  if (isColumn) {
    return [
      run(varOf('ρ_c'), opOf('=')),
      frac([run(varOf('当前列空值数'))], [run(varOf('n'))]),
      run(varOf('，删除列 c ⟺ ρ_c > θ')),
    ]
  }
  const rule = isAny ? '判定列全部非空' : '至少一列非空'
  return [run(varOf('keep(i)'), opOf('⟺'), varOf(rule))]
}

/**
 * 构建缺失值删除算子的公式说明。
 *
 * @param context 公式上下文
 */
function dropRule(context: FormulaContext): FormulaSpec {
  const how = textAt(context.config, 'how')
  const axis = textAt(context.config, 'axis')
  const isColumn = axis === 'col' || axis === 'column'
  const theta = numberAt(context.config, 'max_null_ratio')
  const isAny = how !== 'all'
  return {
    id: 'drop',
    title: isColumn ? '缺失值处理 · 列删除条件' : '缺失值处理 · 行删除条件',
    symbolic: dropShape(isColumn, isAny),
    filled:
      isColumn && theta !== null
        ? [
            run(
              varOf('θ'),
              opOf('='),
              numOf(theta),
              opOf('='),
              varOf(percent(theta)),
            ),
          ]
        : null,
    fallback: isColumn && theta === null ? NO_CONFIG : null,
    isOpen: false,
    legend: [
      { symbol: 'n', text: '当前步骤的输入行数' },
      { symbol: 'θ', text: '空值率上限 max_null_ratio' },
    ],
    notes: [
      isColumn
        ? '空值率超过上限的列将被删除，等于上限的列仍保留。'
        : isAny
          ? '判定列中任意一列为空时，删除该行。'
          : '所有判定列均为空时，删除该行。',
    ],
  }
}

/**
 * 构建行筛选算子的公式说明。
 *
 * @param context 公式上下文
 */
function filterRule(context: FormulaContext): FormulaSpec {
  const op = textAt(context.config, 'op')
  const column = textAt(context.config, 'column')
  const value = numberAt(context.config, 'value')
  const name = column === '' ? 'x' : column
  const marks: Record<string, string> = {
    gte: '≥',
    gt: '>',
    lte: '≤',
    lt: '<',
    eq: '=',
    ne: '≠',
  }
  const mark = marks[op] ?? ''
  const isCompare = mark !== ''
  return {
    id: 'keep',
    title: '行筛选条件',
    symbolic: [
      run(varOf('keep(i)'), opOf('⟺')),
      cases([
        { when: 'op 是比较', then: [run(varOf('xᵢ ≠ ∅ 且 xᵢ ⋈ v'))] },
        { when: 'op = is_blank', then: [run(varOf('xᵢ = ∅'))] },
        { when: 'op = not_blank', then: [run(varOf('xᵢ ≠ ∅'))] },
      ]),
    ],
    filled:
      isCompare && value !== null
        ? [
            run(
              varOf('keep(i)'),
              opOf('⟺'),
              columnOf(name, '', ' ≠ ∅'),
              opOf('且'),
              columnOf(name, '', ` ${mark} ${niceNumber(value)}`),
            ),
          ]
        : null,
    fallback: isCompare && value === null ? NO_CONFIG : null,
    isOpen: false,
    legend: [{ symbol: 'xᵢ', text: `第 i 行「${name}」的取值` }],
    notes: [
      isCompare
        ? '用于比较的列为空时，将排除该行。空值不按零参与比较。'
        : '仅检查值是否为空，不比较数值大小。',
    ],
  }
}

/**
 * 生成重采样桶宽与时区偏移的代入公式节点。
 *
 * @param width 聚合间隔毫秒数
 * @param offset 时区相对 UTC 的分钟偏移量
 */
function bucketFilled(width: number, offset: number): FormulaNode[] {
  return [
    run(
      varOf('w'),
      opOf('='),
      numOf(width),
      nameOf('毫秒'),
      opOf(','),
      varOf('Δ'),
      opOf('='),
      numOf(offset),
      nameOf(`分钟（UTC${offset < 0 ? '' : '+'}${niceNumber(offset / 60)}）`),
    ),
  ]
}

/**
 * 构建重采样算子的公式说明。
 *
 * @param context 公式上下文
 */
function resampleBucket(context: FormulaContext): FormulaSpec {
  const axis = blockAt(context.blocks, 'axis')
  const width = axis === null ? null : numberIn(axis.payload, BUCKET_MS)
  const offset =
    axis === null ? null : numberIn(axis.payload, 'tz_offset_minutes')
  const blind = width === null || offset === null
  const agg = textAt(context.config, 'agg')
  return {
    id: 'bucket',
    title: '重采样时间区间',
    help: '将时间轴划分为固定长度的区间，再对每个区间内的观测值分别汇总。',
    symbolic: [
      run(
        varOf('b(t)'),
        opOf('='),
        varOf('⌊(t + Δ) / w⌋'),
        opOf('·'),
        varOf('w'),
        opOf('−'),
        varOf('Δ'),
      ),
    ],
    filled: blind ? null : bucketFilled(width, offset),
    fallback: blind ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      { symbol: 'w', text: '聚合间隔' },
      { symbol: 'Δ', text: '业务时区相对 UTC 的偏移' },
      { symbol: 'b(t)', text: '当前记录所属时间区间的起始时刻' },
    ],
    notes: [
      '按 UTC 划分自然日时，区间起点对应东八区当日 08:00。请核对时区偏移量 Δ。',
      `默认按 ${agg === '' ? 'avg' : agg} 汇总；单独配置的列使用各自的汇总方式。`,
    ],
  }
}

/**
 * 构建缺失值填充算子的公式说明。
 *
 * @param context 公式上下文
 */
function fillValue(context: FormulaContext): FormulaSpec {
  const block = blockAt(context.blocks, 'fits')
  const head = firstParams(fitParamsOf(block))
  const strategy = textAt(context.config, 'strategy')
  const value = head === null ? null : numberIn(head[1], 'fill')
  return {
    id: 'fill',
    title: '缺失值填充规则',
    symbolic: [
      run(
        varOf('x̂_c'),
        opOf('='),
        nameOf(
          strategy === 'value'
            ? 'value'
            : `${strategy === '' ? 'mean' : strategy}`,
        ),
        varOf('{ x_{i,c} : i ∈ 训练行, x ≠ ∅ }'),
      ),
    ],
    filled:
      head === null || value === null
        ? null
        : [run(columnOf(head[0], 'x̂(', ')'), opOf('='), numOf(value))],
    fallback: head === null || value === null ? NO_BLOCK : null,
    isOpen: false,
    legend: [
      { symbol: 'x̂_c', text: '当前列的缺失值填充值' },
      { symbol: '训练行', text: '将来会进训练集的那些行' },
    ],
    notes: [
      '仅使用训练样本计算填充值，以避免引入测试集信息。填充值可能与全体样本的统计量不同。',
    ],
  }
}

/**
 * 构建异常值裁剪边界算子的公式说明。
 *
 * @param context 公式上下文
 */
function clipBound(context: FormulaContext): FormulaSpec {
  const items = fitParamsOf(blockAt(context.blocks, 'fits'))
  const head = firstParams(items)
  const method = textAt(context.config, 'method')
  const isZ = method !== 'iqr'
  return {
    id: 'bound',
    title: '异常值上下界',
    help: isZ
      ? '以均值为中心，按指定的标准差倍数确定上下界。'
      : '四分位距（IQR）为第 75 百分位数与第 25 百分位数之差。上下界按该距离的指定倍数向外延伸。',
    symbolic: isZ
      ? [
          run(varOf('σ'), opOf('=')),
          sqrt([frac([run(varOf('Σ(xᵢ − μ)²'))], [run(varOf('n'))])]),
          run(
            opOf(','),
            varOf('[lo, hi]'),
            opOf('='),
            varOf('[μ − kσ, μ + kσ]'),
          ),
        ]
      : [
          run(varOf('IQR'), opOf('='), varOf('Q₃ − Q₁')),
          run(
            opOf(','),
            varOf('[lo, hi]'),
            opOf('='),
            varOf('[Q₁ − k·IQR, Q₃ + k·IQR]'),
          ),
        ],
    filled: head === null ? null : boundLine(head[0], head[1], isZ),
    fallback: head === null ? NO_BLOCK : null,
    isOpen: true,
    legend: isZ
      ? [
          { symbol: 'μ / σ', text: '训练行上的均值与标准差（总体口径，除 n）' },
          { symbol: 'k', text: '边界倍数参数 threshold' },
        ]
      : [
          { symbol: 'Q₁ / Q₃', text: '训练行上的上下四分位数' },
          { symbol: 'k', text: '边界倍数参数 threshold' },
        ],
    notes: [
      '上下界由训练样本确定，并应用于全部数据。裁剪后最大值等于 hi 时，可核对原始值是否达到或超过上界。',
      '如果所有数值均在指定范围内，裁剪前后的极值保持不变，实际极值可能与设定边界不同。',
    ],
  }
}

/**
 * 生成异常值边界统计量的代入公式节点。
 *
 * @param key 列标识
 * @param params 拟合得到的边界统计参数
 * @param isZ 是否采用均值标准差法
 */
function boundLine(
  key: string,
  params: Record<string, unknown>,
  isZ: boolean,
): FormulaNode[] | null {
  const low = numberIn(params, 'low')
  const high = numberIn(params, 'high')
  const k = numberIn(params, 'k')
  if (low === null || high === null || k === null) return null
  const lead = isZ
    ? [
        varOf('μ'),
        opOf('='),
        numOf(numberIn(params, 'mean') ?? 0),
        opOf(','),
        varOf('σ'),
        opOf('='),
        numOf(numberIn(params, 'sd') ?? 0),
      ]
    : [
        varOf('Q₁'),
        opOf('='),
        numOf(numberIn(params, 'q1') ?? 0),
        opOf(','),
        varOf('Q₃'),
        opOf('='),
        numOf(numberIn(params, 'q3') ?? 0),
      ]
  return [
    run(
      nameOf(key),
      opOf('：'),
      ...lead,
      opOf(','),
      varOf('k'),
      opOf('='),
      numOf(k),
    ),
    run(
      varOf('[lo, hi]'),
      opOf('='),
      varOf(`[${niceNumber(low)}, ${niceNumber(high)}]`),
    ),
  ]
}

// 取数与预处理算子的公式说明注册表。
export const CLEAN_FORMULAS = {
  bdm_source: [bdmRows],
  hvac_startup_source: [hvacStartupRows],
  hvac_startup_events: [allStartupEvents],
  hvac_startup_filter: [startupTrainingFilter],
  hvac_shutdown_source: [hvacShutdownRows],
  ledger_source: [windowRows],
  ledger_join: [joinMatch],
  cast_type: [castRule],
  drop_missing: [dropRule],
  filter_rows: [filterRule],
  resample: [resampleBucket],
  fill_missing: [fillValue],
  clip_outlier: [clipBound],
} as const

/**
 * 构建多源对齐取数算子的公式说明。
 *
 * @param context 公式上下文
 */
function bdmRows(context: FormulaContext): FormulaSpec {
  const limit = numberAt(context.config, 'row_limit')
  return {
    id: 'bdm-window',
    title: '按时刻对齐取数',
    symbolic: [
      run(varOf('X(t,k)'), opOf('='), nameOf('标识 k 在时刻 t 的值；缺失为空')),
    ],
    filled:
      limit === null
        ? null
        : [run(nameOf('最多保留最新'), numOf(limit), nameOf('个时刻'))],
    fallback: limit === null ? NO_CONFIG : null,
    isOpen: false,
    legend: [
      { symbol: 't', text: 'UTC 时刻' },
      { symbol: 'k', text: '点位 ID、属性 ID 或公式编码' },
    ],
    notes: ['窗口左闭右开；公式以业务周期起点标记；缺失值不补零。'],
  }
}

/**
 * 构建空调开机观测取数算子的公式说明。
 *
 * @param context 公式上下文
 */
function hvacStartupRows(context: FormulaContext): FormulaSpec {
  return hvacRows(context, '开机', '开机到达标的观测分钟数')
}

/**
 * 构建空调停机观测取数算子的公式说明。
 *
 * @param context 公式上下文
 */
function hvacShutdownRows(context: FormulaContext): FormulaSpec {
  return hvacRows(
    context,
    '停机',
    context.config['target'] === 'loss_minutes'
      ? '从全停到首次实测失标的分钟数'
      : '全停后连续达标的已观测分钟数',
  )
}

/**
 * 构建空调启停观测取数算子的通用公式说明。
 *
 * @param context 公式上下文
 * @param operation 启停操作名称
 * @param target 训练目标含义说明
 */
function hvacRows(
  context: FormulaContext,
  operation: string,
  target: string,
): FormulaSpec {
  const limit = numberAt(context.config, 'row_limit')
  return {
    id: 'hvac-observations',
    title: `空调${operation}观测`,
    symbolic: [run(varOf('y'), opOf('='), nameOf(target))],
    filled:
      limit === null
        ? null
        : [run(nameOf('最多保留最近'), numOf(limit), nameOf('条有效观测'))],
    fallback: limit === null ? NO_CONFIG : null,
    isOpen: false,
    legend: [{ symbol: 'y', text: '训练目标，单位分钟' }],
    notes: [],
  }
}

/**
 * 构建批次内全部开机事件算子的公式说明。
 *
 * @param context 公式上下文
 */
function allStartupEvents(context: FormulaContext): FormulaSpec {
  const info = hvacStartupRows(context)
  return {
    ...info,
    title: '批次内全部开机事件',
    filled: null,
    fallback: null,
    notes: ['每次开机一行；未观测到达标时长的标签保留为空，人工排除仅作标记。'],
  }
}

/**
 * 构建可训练开机事件筛选算子的公式说明。
 *
 * @param context 公式上下文
 */
function startupTrainingFilter(context: FormulaContext): FormulaSpec {
  return {
    ...hvacStartupRows(context),
    title: '筛选可训练事件',
    notes: [
      '零分钟是已知标签，保留；无标签事件停留在源表。其他条件由本节点参数决定。',
    ],
  }
}
