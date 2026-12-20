/** @fileoverview 模型实例编辑器的状态容器、派生状态与上下文重置。 */
import type {
  ModelingConfigurationDetail,
  ModelingInstance,
  ModelingRunSummary,
  ModelingVersionSummary,
} from '@dt/contracts'
import { computed, ref } from 'vue'
import { isTraining } from '../../scripts/instancePresentation'
import { parseConfiguration } from './parameters'
/** 创建模型实例编辑器的响应式状态集合。 */
export function createState() {
  const instance = ref<ModelingInstance | null>(null)
  const detail = ref<ModelingConfigurationDetail | null>(null)
  const history = createHistory()
  const draft = ref('')
  const name = ref('')
  const description = ref('')
  const baseline = ref('')
  const baselineRevision = ref(0)
  const sourceRunId = ref('')
  const sessionRevision = ref(0)
  const resetKey = ref(0)
  const error = ref('')
  const loading = ref(false)
  const busy = ref(false)
  const fieldErrors = ref<Record<string, string>>({})
  const parsed = computed(() => parseConfiguration(draft.value))
  const dirty = computed(
    () =>
      baseline.value !== '' &&
      (sourceRunId.value !== '' ||
        JSON.stringify([parsed.value.value, name.value, description.value]) !==
          baseline.value),
  )
  const training = computed(() =>
    isTraining(instance.value?.latest_run?.status),
  )
  const fieldError = computed(() => getFieldError(fieldErrors.value))
  return {
    instance,
    detail,
    ...history,
    draft,
    name,
    description,
    baseline,
    baselineRevision,
    sourceRunId,
    sessionRevision,
    resetKey,
    error,
    loading,
    busy,
    fieldErrors,
    parsed,
    dirty,
    training,
    fieldError,
  }
}
/** 模型实例编辑器状态类型。 */
export type EditorState = ReturnType<typeof createState>

/**
 * 提取字段错误映射中的第一条错误文案。
 * @param errors 字段错误消息映射
 */
function getFieldError(errors: Record<string, string>): string {
  return Object.values(errors).find(Boolean) ?? ''
}

/** 创建训练记录、模型版本及其总数的响应式状态。 */
function createHistory() {
  return {
    runs: ref<ModelingRunSummary[]>([]),
    versions: ref<ModelingVersionSummary[]>([]),
    totals: ref({ runs: 0, versions: 0 }),
  }
}

/**
 * 重置编辑器会话中的实例、配置草稿与历史列表状态。
 * @param state 待重置的编辑器状态
 */
export function resetEditorContext(state: EditorState): void {
  state.sessionRevision.value += 1
  state.busy.value = false
  state.instance.value = null
  state.detail.value = null
  state.draft.value = ''
  state.baseline.value = ''
  state.sourceRunId.value = ''
  state.runs.value = []
  state.versions.value = []
  state.totals.value = { runs: 0, versions: 0 }
}
