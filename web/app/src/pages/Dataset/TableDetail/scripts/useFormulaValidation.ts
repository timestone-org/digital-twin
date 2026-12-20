/** @fileoverview 台账公式的实时校验状态管理与校验请求触发控制。 */

import { onScopeDispose, ref, type Ref } from 'vue'
import type {
  DatasetFormulaDeps,
  DatasetFormulaValidation,
} from '@dt/contracts'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

export const VALIDATE_DEBOUNCE_MS = 400 // 公式校验防抖间隔（毫秒）

/** 公式校验状态类型。 */
export type FormulaCheckStatus =
  'idle' | 'checking' | 'ok' | 'invalid' | 'unavailable'

/** 公式校验展示状态字段。 */
interface CheckState {
  status: Ref<FormulaCheckStatus>
  /** 公式本身的校验错误信息。 */
  error: Ref<string>
  /** 校验服务不可用时的错误原因。 */
  failure: Ref<string>
  /** 公式对应的记号树数据。 */
  notation: Ref<unknown>
  /** 公式的文本可读回显。 */
  readback: Ref<string>
  deps: Ref<DatasetFormulaDeps | null>
}

/** 公式校验状态与操作接口。 */
export interface FormulaCheck extends CheckState {
  /**
   * 判断当前校验结论是否对应指定公式文本。
   * @param formula 当前公式文本
   */
  isFresh: (formula: string) => boolean
  /**
   * 根据新公式文本重置状态并重新触发校验。
   * @param formula 待校验的公式文本
   */
  retest: (formula: string) => void
}

/** 公式校验目标配置。 */
export interface FormulaCheckTarget {
  tableId: () => string
  /** 当前编辑列的标识，用于依赖环检查。 */
  columnKey: () => string
}

/** 创建初始空闲状态的校验数据对象。 */
function emptyState(): CheckState {
  return {
    status: ref<FormulaCheckStatus>('idle'),
    error: ref(''),
    failure: ref(''),
    notation: ref<unknown>(null),
    readback: ref(''),
    deps: ref<DatasetFormulaDeps | null>(null),
  }
}

/**
 * 清空校验详情并设置新的校验状态。
 * @param state 校验展示状态
 * @param next 目标校验状态
 */
function darken(state: CheckState, next: FormulaCheckStatus): void {
  state.status.value = next
  state.error.value = ''
  state.failure.value = ''
  state.notation.value = null
  state.readback.value = ''
  state.deps.value = null
}

/**
 * 将公式校验结果写入展示状态。
 * @param state 校验展示状态
 * @param result 校验结果
 */
function accept(state: CheckState, result: DatasetFormulaValidation): void {
  state.status.value = result.is_ok ? 'ok' : 'invalid'
  state.error.value = result.is_ok ? '' : (result.error ?? '公式校验失败')
  state.notation.value = result.is_ok ? result.notation : null
  state.readback.value = result.is_ok ? (result.notation_text ?? '') : ''
  state.deps.value = result.is_ok ? result.deps : null
}

/**
 * 将校验状态置为不可用并记录失败原因。
 * @param state 校验展示状态
 * @param caught 捕获的异常对象
 */
function unreachable(state: CheckState, caught: unknown): void {
  darken(state, 'unavailable')
  state.failure.value = describeError(caught)
}

/**
 * 创建指定台账与列的实时公式校验控制器。
 * @param target 校验目标配置
 */
export function useFormulaValidation(target: FormulaCheckTarget): FormulaCheck {
  const state = emptyState()
  const checked = ref<string | null>(null)
  const raced = useRacedFetch()
  let timer: ReturnType<typeof setTimeout> | null = null

  /**
   * 发起公式校验请求并更新结果状态。
   * @param formula 待校验的公式文本
   */
  async function validate(formula: string): Promise<void> {
    const draft = { formula, column_key: target.columnKey() || undefined }
    await raced.run(
      (signal) =>
        dataset.validateDatasetFormula(target.tableId(), draft, signal),
      {
        ok: (result) => {
          accept(state, result)
          checked.value = formula
        },
        fail: (caught) => {
          unreachable(state, caught)
          checked.value = formula
        },
        settled: () => undefined,
      },
    )
  }

  /**
   * 重置当前结论并按新文本重新安排校验。
   * @param formula 待校验的公式文本
   */
  function retest(formula: string): void {
    if (timer !== null) clearTimeout(timer)
    checked.value = null
    if (formula.trim() === '') {
      raced.cancel()
      darken(state, 'idle')
      return
    }
    darken(state, 'checking')
    timer = setTimeout(() => void validate(formula), VALIDATE_DEBOUNCE_MS)
  }

  onScopeDispose(() => {
    if (timer !== null) clearTimeout(timer)
    raced.cancel()
  })

  return { ...state, isFresh: (formula) => checked.value === formula, retest }
}
