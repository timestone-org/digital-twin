/** @fileoverview 验证后端注册的建模算子在前端公式目录中均有完整骨架及默认展开契约。 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { FormulaContext } from '@/pages/Modeling/Canvas/scripts/formulaCatalog'
import {
  formulaCodes,
  formulasOf,
} from '@/pages/Modeling/Canvas/scripts/formulaCatalog'

// 后端算子目录路径
const OPERATORS = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'src',
  'platform_server',
  'apps',
  'modeling',
  'operators',
)

/** 读取后端注册的算子编码列表并按字母序返回。 */
function backendCodes(): string[] {
  const found: string[] = []
  for (const name of readdirSync(OPERATORS)) {
    if (!name.endsWith('.py')) continue
    const source = readFileSync(join(OPERATORS, name), 'utf8')
    for (const hit of source.matchAll(/^\s{4}CODE = "(\w+)"/gm)) {
      found.push(hit[1] ?? '')
    }
  }
  return found.sort()
}

const EMPTY: FormulaContext = { blocks: [], ports: [], config: {} } // 空公式上下文

/** 校验前端公式目录完整覆盖后端已注册算子。 */
describe('公式表覆盖后端每一个算子', () => {
  /** 校验每个后端算子编码均存在于前端公式目录中。 */
  it('后端注册的算子一个不少', () => {
    const backend = backendCodes()

    expect(backend.length).toBeGreaterThan(0)
    for (const code of backend) expect(formulaCodes()).toContain(code)
  })

  /** 校验每个后端算子至少生成一条公式定义。 */
  it('每个算子至少产得出一条公式', () => {
    for (const code of backendCodes()) {
      expect(formulasOf(code, EMPTY).length).toBeGreaterThan(0)
    }
  })

  /** 校验缺少实参时所有公式仍具有标题与符号表达式。 */
  it('一个实参都取不到时符号态照样画得出来', () => {
    for (const code of backendCodes()) {
      for (const spec of formulasOf(code, EMPTY)) {
        expect(spec.symbolic.length).toBeGreaterThan(0)
        expect(spec.title).not.toBe('')
      }
    }
  })

  /** 校验除纯口径说明外缺失代入态的公式均提供非空说明。 */
  it('代入态缺席时必有一句话说明为什么，除了这六条纯口径说明', () => {
    const pure = [
      'cast_type:cast',
      'drop_missing:drop',
      'filter_rows:keep',
      'logistic_regression:probability',
      'logistic_regression:odds',
      'tree_regressor:split',
    ]
    const silent: string[] = []
    for (const code of backendCodes()) {
      for (const spec of formulasOf(code, EMPTY)) {
        if (spec.filled === null && spec.fallback === null) {
          silent.push(`${code}:${spec.id}`)
        }
        if (spec.fallback !== null) expect(spec.fallback, code).not.toBe('')
      }
    }

    expect(silent.sort()).toEqual([...pure].sort())
  })

  /** 校验同一算子内的公式标识唯一。 */
  it('同一个算子里的公式 id 互不重名', () => {
    for (const code of backendCodes()) {
      const ids = formulasOf(code, EMPTY).map((spec) => spec.id)

      expect(new Set(ids).size).toBe(ids.length)
    }
  })
})

/** 校验公式默认展开范围符合既定规则。 */
describe('默认展开只有那六处', () => {
  const OPEN = [
    'clip_outlier',
    'standardize',
    'pca',
    'split_dataset',
    'linear_regression',
    'logistic_regression',
  ]

  /** 校验指定的六个算子各有一条默认展开的公式。 */
  it('点名的那六个算子各有一条默认张开的', () => {
    for (const code of OPEN) {
      const opened = formulasOf(code, EMPTY).filter((spec) => spec.isOpen)

      expect(opened.length, code).toBe(1)
    }
  })

  /** 校验其余算子仅在缺失指标说明场景下默认展开公式。 */
  it('别的算子一条都不默认张开，除非那个指标算不出来', () => {
    const rest = backendCodes().filter((code) => !OPEN.includes(code))
    const opened = rest.filter((code) =>
      formulasOf(code, EMPTY).some((spec) => spec.isOpen),
    )

    expect(opened).toEqual(['classification_metrics', 'regression_metrics'])
  })
})
