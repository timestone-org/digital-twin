/** @fileoverview 读取可选公式及其已有绑定，丢弃过期的查找结果。 */
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { DatasetFormulaDef, ModelingBinding } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { listDatasetFormulas } from '@/api/datasetFormulas'
import { listModelingBindings } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'

export interface BindingReplacement {
  id: string
  isRemapConfirmed: boolean
}

async function findBinding(code: string, signal: AbortSignal) {
  for (let page = 1; ; page += 1) {
    const found = await listModelingBindings({ q: code, page }, signal)
    const exact = found.items.find((row) => row.fx_code === code)
    if (exact) return exact
    if (found.items.length === 0 || found.page * found.size >= found.total)
      return null
  }
}

function useBindingRead(selected: () => DatasetFormulaDef | null) {
  const request = useRacedFetch()
  const current = ref<ModelingBinding | null>(null)
  const loading = ref(false)
  const error = ref('')
  const confirmed = ref(false)

  async function check(): Promise<void> {
    request.cancel()
    current.value = null
    confirmed.value = false
    loading.value = false
    error.value = ''
    const formula = selected()
    if (formula === null) return
    loading.value = true
    await request.run((signal) => findBinding(formula.code, signal), {
      ok: (found) => (current.value = found),
      fail: (caught) => (error.value = describeError(caught)),
      settled: () => (loading.value = false),
    })
  }

  watch(selected, check)
  onScopeDispose(request.cancel)
  return { current, loading, error, confirmed, check }
}

export function useFormulaBindingChoice(versionId: () => string | null) {
  const auth = useAuthStore()
  const canRead = computed(() => auth.can([PERMISSION_CODES.formulaView]))
  const request = useRacedFetch()
  const formulas = ref<DatasetFormulaDef[]>([])
  const id = ref('')
  const manualCode = ref('')
  const catalogError = ref('')
  const loading = ref(false)
  const manual = computed(() => !canRead.value || catalogError.value !== '')
  const selected = computed(
    () => formulas.value.find((item) => item.id === id.value) ?? null,
  )
  const binding = useBindingRead(() => selected.value)

  async function load(): Promise<void> {
    request.cancel()
    id.value = ''
    manualCode.value = ''
    catalogError.value = ''
    formulas.value = []
    loading.value = false
    if (!versionId() || !canRead.value) return
    loading.value = true
    await request.run(listDatasetFormulas, {
      ok: (items) =>
        (formulas.value = items.filter(
          (item) => !item.is_builtin && item.is_enabled,
        )),
      fail: (caught) => (catalogError.value = describeError(caught)),
      settled: () => (loading.value = false),
    })
  }
  watch([versionId, canRead], load, { immediate: true })
  onScopeDispose(request.cancel)

  return {
    formulas,
    id,
    selected,
    manualCode,
    manual,
    catalogError,
    load,
    ...binding,
    isCatalogLoading: loading,
  }
}
