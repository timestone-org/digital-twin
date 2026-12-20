<script setup lang="ts">
/** @fileoverview 从具名输出选择可画图型，并核对时序列与单位。 */
import type {
  ModelingGraphCheck,
  ModelingNodeRun,
  ModelingObservation,
  ModelingObservationKind,
  ModelingOperator,
} from '@dt/contracts'
import { DtButton, DtModal, DtNotice, DtSelect } from '@dt/ui'
import { computed, ref, watch } from 'vue'
import {
  observationSources,
  OBSERVER_KINDS,
  OBSERVER_LABELS,
  OBSERVER_REQUIREMENTS,
} from '../scripts/observerCatalog'
import type { PaletteChoice } from '../scripts/useObserverPalette'
import { timeColumns } from '../scripts/observerInputs'

const props = defineProps<{
  nodeId: string
  title: string
  port: string
  operator?: ModelingOperator | undefined
  palette?: PaletteChoice | undefined
  existing?: ModelingObservation | undefined
  check?: ModelingGraphCheck | undefined
  detail?: ModelingNodeRun | undefined
}>()
const emit = defineEmits<{
  close: []
  selectSource: [value: string]
  apply: [port: string, kind: ModelingObservationKind, columns: string[]]
}>()
const selectedPort = ref('')
const kind = ref<ModelingObservationKind | null>(null)
const first = ref('')
const second = ref('')
watch(
  [
    () => props.nodeId,
    () => props.port,
    () => props.existing,
    () => props.palette?.kind,
  ],
  ([, source, previous, requested]) => {
    selectedPort.value = source
    kind.value = requested ?? previous?.kind ?? null
    first.value = previous?.columns[0] ?? ''
    second.value = previous?.columns[1] ?? ''
  },
  { immediate: true },
)
const outputs = computed(() =>
  (props.operator?.outputs ?? []).map((p) => ({
    value: p.name,
    label: p.label || p.name,
  })),
)
const sources = computed(() => observationSources(props.check))
const axis = computed(() =>
  timeColumns(
    props.check?.observation_outputs?.[props.nodeId]?.[selectedPort.value],
    props.detail,
    selectedPort.value,
  ),
)
const columns = computed(() =>
  axis.value.columns.map((c) => ({
    value: c.key,
    label: c.label + (c.unit ? ' (' + c.unit + ')' : ''),
  })),
)
const extraColumns = computed(() => {
  const unit = axis.value.columns.find((c) => c.key === first.value)?.unit
  return [
    { value: '', label: '只画一列' },
    ...columns.value.filter(
      (c) =>
        c.value !== first.value &&
        unit &&
        axis.value.columns.some(
          (col) => col.key === c.value && col.unit === unit,
        ),
    ),
  ]
})
/**
 * 返回指定图型当前不可挂载的原因说明；可挂载时返回空字符串。
 * @param value 观察图型
 */
function reason(value: ModelingObservationKind): string {
  if (!props.check) return '正在核对输出端口'
  if (!selectedPort.value) return '请选择具体的输出端口'
  if (!sources.value.permits(props.nodeId, selectedPort.value, value))
    return OBSERVER_REQUIREMENTS[value]
  if (value === 'time_series') {
    if (axis.value.hasIndex === false) return '该输出没有时间索引'
    if (axis.value.hasIndex !== true || !columns.value.length)
      return '先运行此步骤，确认时间索引及数值列后可挂图'
  }
  return ''
}
const paletteHint = computed(() => {
  const selected = props.palette
  return selected?.hint || (selected?.value ? reason(selected.kind) : '')
})
const canApply = computed(
  () =>
    kind.value !== null &&
    (!props.palette || Boolean(props.palette.value)) &&
    !reason(kind.value) &&
    (kind.value !== 'time_series' ||
      (columns.value.some((c) => c.value === first.value) &&
        extraColumns.value.some((c) => c.value === second.value))),
)
const available = computed(() => OBSERVER_KINDS.filter((k) => !reason(k)))
const unavailable = computed(() => OBSERVER_KINDS.filter((k) => reason(k)))
watch(selectedPort, () => {
  if (!props.existing && !props.palette) kind.value = null
  first.value = ''
  second.value = ''
})
watch(first, () => {
  if (!extraColumns.value.some((c) => c.value === second.value))
    second.value = ''
})
/** 提交所选的观察图配置。 */
function submit(): void {
  if (kind.value && canApply.value)
    emit(
      'apply',
      selectedPort.value,
      kind.value,
      kind.value === 'time_series'
        ? [first.value, second.value].filter(Boolean)
        : [],
    )
}
</script>
<template>
  <DtModal
    :model-value="true"
    :title="palette ? '添加' + OBSERVER_LABELS[palette.kind] : '挂载可视化'"
    :description="palette ? OBSERVER_REQUIREMENTS[palette.kind] : title"
    width="34rem"
    @update:model-value="emit('close')"
  >
    <div class="dt-observe-picker">
      <template v-if="palette">
        <DtSelect
          v-if="palette.options.length"
          :model-value="palette.value"
          label="来源步骤与输出口"
          :options="palette.options"
          @update:model-value="emit('selectSource', $event)"
        />
        <DtNotice v-if="paletteHint" intent="info">{{ paletteHint }}</DtNotice>
      </template>
      <DtSelect
        v-else
        v-model="selectedPort"
        label="来源输出口"
        :options="outputs"
      />
      <p v-if="!palette && !selectedPort">请选择输出口。</p>
      <div
        v-if="!palette && available.length"
        class="dt-observe-picker__types"
        aria-label="可用图型"
      >
        <DtButton
          v-for="value in available"
          :key="value"
          :variant="kind === value ? 'solid' : 'outline'"
          :aria-pressed="kind === value"
          :data-observer-kind="value"
          @click="kind = value"
          >{{ OBSERVER_LABELS[value] }}</DtButton
        >
      </div>
      <DtNotice v-if="!palette && !available.length" intent="info">{{
        !check
          ? '正在核对挂载条件…'
          : '当前输出没有可直接绘制的图型。可切换输出口或查看下方条件。'
      }}</DtNotice>
      <details v-if="!palette && unavailable.length" :open="!available.length">
        <summary>其他图型的挂载条件</summary>
        <dl>
          <template v-for="value in unavailable" :key="value"
            ><dt>{{ OBSERVER_LABELS[value] }}</dt>
            <dd>{{ reason(value) }}</dd></template
          >
        </dl>
      </details>
      <template v-if="kind === 'time_series' && !reason(kind)">
        <DtSelect v-model="first" label="数值列" :options="columns" />
        <DtSelect
          v-model="second"
          label="同单位对照列"
          :options="extraColumns"
        />
      </template>
    </div>
    <template #footer
      ><DtButton variant="ghost" intent="neutral" @click="emit('close')"
        >取消</DtButton
      ><DtButton :disabled="!canApply" data-observer-apply @click="submit">{{
        existing ? '更新观察图' : '添加观察图'
      }}</DtButton></template
    >
  </DtModal>
</template>
<style scoped lang="scss">
.dt-observe-picker {
  display: grid;
  gap: 1rem;
}
.dt-observe-picker__types {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}
summary {
  cursor: pointer;
  color: var(--text-secondary);
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.5rem 0.75rem;
  font-size: var(--ctl-fs-sm);
}
dd {
  margin: 0;
  color: var(--text-secondary);
}
</style>
