<script setup lang="ts">
/** @fileoverview 对比所选房间各配置采用的冻结工作流版本。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { PERMISSION_CODES, type AcModel, type DtTableSort } from '@dt/contracts'
import {
  applyRoomEvaluations,
  readRowEvaluation,
} from '../../Models/scripts/roomEvaluations'
import ModelTable from '../../Models/components/ModelTable.vue'
import { useAuthStore } from '@/stores/auth'
import { useViewMode } from '@/composables/useViewMode'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import {
  toModelRows,
  sortModelRows,
  type ModelRow,
} from '@/features/hvac/modelView'

const props = defineProps<{ models: readonly AcModel[] }>()
const router = useRouter()
const roomModels = computed(() => props.models)
const error = ref<string | null>(null)
const revision = ref(0)
const sort = ref<DtTableSort | null>({ key: 'r2', desc: true })
const view = useViewMode('hvac-models')
const evalFetch = useRacedFetch()
const auth = useAuthStore()
const mayViewEvaluations = computed(() =>
  auth.can([PERMISSION_CODES.modelingView]),
)
type RoomEvaluation = Awaited<ReturnType<typeof readRowEvaluation>>
const evaluations = ref(new Map<string, RoomEvaluation>())
const evaluationRevision = computed(() =>
  JSON.stringify(
    roomModels.value.map((m) => [
      m.id,
      m.status,
      m.updated_at,
      m.training_pipeline_id,
      m.workflow_run_id,
    ]),
  ),
)
watch(
  [revision, evaluationRevision, mayViewEvaluations],
  () => {
    error.value = null
    const items = roomModels.value
    const mayView = mayViewEvaluations.value
    evaluations.value = new Map()
    void evalFetch.run(
      async (signal) => {
        const results = new Map<string, RoomEvaluation>()
        for (
          let offset = 0;
          offset < items.length && !signal.aborted;
          offset += 4
        ) {
          await Promise.all(
            items.slice(offset, offset + 4).map(async (m) => {
              results.set(m.id, await readRowEvaluation(m, mayView, signal))
            }),
          )
        }
        return results
      },
      {
        ok: (value) => {
          evaluations.value = value
        },
        fail: (cause) => {
          error.value = describeError(cause)
        },
        settled: () => undefined,
      },
    )
  },
  { immediate: true },
)
onBeforeUnmount(evalFetch.cancel)
const rows = computed<ModelRow[]>(() =>
  sortModelRows(
    applyRoomEvaluations(toModelRows(roomModels.value), evaluations.value),
    sort.value,
  ),
)
</script>
<template>
  <ModelTable
    :rows="rows"
    :loading="false"
    :error="error"
    :sort="sort"
    :view="view"
    @open="
      router.push({
        path: '/hvac/models/' + $event.id,
        query: { from: 'studio', tab: 'metrics' },
      })
    "
    @retry="revision++"
    @update:sort="sort = $event"
    @update:view="view = $event"
  />
</template>
