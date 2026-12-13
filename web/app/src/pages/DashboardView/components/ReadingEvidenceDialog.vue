<script setup lang="ts">
/** @fileoverview 大屏上的设备读数依据，趋势在新标签打开以保留原场景。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { PERMISSION_CODES, type BindingView } from '@dt/contracts'
import type { TableEvidence } from '@dt/modules'
import { DtModal } from '@dt/ui'
import { useAuthStore } from '@/stores/auth'
import { useRacedFetch } from '@/composables/useRacedFetch'
import type { ReadPointSample } from '@/runtime/bindingReader'
import {
  evidenceRows,
  resolveOrigins,
  type EvidenceRow,
} from '../scripts/readingEvidence'

const props = defineProps<{
  row: TableEvidence
  bindings: readonly BindingView[]
  read: ReadPointSample
}>()
defineEmits<{ close: [] }>()
const auth = useAuthStore()
const allowed = computed(() => auth.can([PERMISSION_CODES.collectView]))
const rows = ref<EvidenceRow[]>([])
const raced = useRacedFetch()
watch(
  [() => props.row, allowed],
  () => {
    raced.cancel()
    const initial = evidenceRows(
      props.row,
      props.bindings,
      props.read,
      allowed.value,
    )
    rows.value = initial
    if (!allowed.value) return
    void raced.run(
      (signal) => resolveOrigins(initial, props.bindings, signal),
      {
        ok: (items) => {
          rows.value = items
        },
        fail: () => {
          rows.value = initial
        },
        settled: () => undefined,
      },
    )
  },
  { immediate: true },
)
onBeforeUnmount(raced.cancel)
</script>
<template>
  <DtModal
    :model-value="true"
    :title="row.name + ' · 读数依据'"
    description="显示打开时的读数和来源。历史趋势将在新标签页打开。"
    width="46rem"
    @update:model-value="!$event && $emit('close')"
  >
    <div class="flex flex-col gap-2">
      <div
        v-for="item in rows"
        :key="item.fieldKey"
        class="flex items-center justify-between gap-3 rounded border border-border-subtle p-3"
      >
        <div class="min-w-0 break-words">
          <strong>{{ item.label }} · {{ item.text }}</strong>
          <p class="m-0 text-sm text-text-secondary">{{ item.origin }}</p>
          <p v-if="item.sample" class="m-0 text-xs text-text-secondary">
            {{ item.sample }}
          </p>
        </div>
        <RouterLink
          v-if="item.link && allowed"
          class="shrink-0 text-sm text-accent-on-surface underline"
          :to="item.link"
          target="_blank"
          rel="noopener noreferrer"
          >查看趋势</RouterLink
        >
      </div>
    </div>
  </DtModal>
</template>
