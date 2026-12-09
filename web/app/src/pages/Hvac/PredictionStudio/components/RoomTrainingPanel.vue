<script setup lang="ts">
/** @fileoverview 所选房间预测配置的训练状态、开机折外评估和工作流版本评估。 */
import { computed, ref, watch } from 'vue'
import type { AcModel } from '@dt/contracts'
import { DtEmpty, DtNotice, DtSelect, DtTag } from '@dt/ui'
import {
  hasStartup,
  MODEL_STATUS_VIEW,
  predictionModeLabel,
} from '@/features/hvac/modelView'
import RoomTrainingStartup from './RoomTrainingStartup.vue'
import RoomTrainingWorkflows from './RoomTrainingWorkflows.vue'

const props = defineProps<{
  models: readonly AcModel[]
  initialModel?: string
}>()
const selectedId = ref('')
watch(
  () => props.initialModel,
  (id) => {
    selectedId.value = id ?? ''
  },
  { immediate: true },
)
const selected = computed(
  () =>
    props.models.find((item) => item.id === selectedId.value) ??
    props.models[0],
)
const options = computed(() =>
  props.models.map((item) => ({
    value: item.id,
    label: item.name + ' · ' + predictionModeLabel(item.prediction_mode),
  })),
)
</script>
<template>
  <section
    aria-label="房间训练评估"
    class="training-panel flex min-w-0 max-w-[100rem] flex-col gap-4"
  >
    <header class="flex flex-wrap items-end justify-between gap-3">
      <h2 class="m-0 text-lg font-semibold">训练评估</h2>
      <p v-if="selected" class="mt-1 text-sm text-text-secondary">
        {{ selected.room.name }} · {{ selected.name }}
      </p>
      <DtSelect
        v-if="selected && models.length !== 1"
        label="预测配置"
        :model-value="selected.id"
        :options="options"
        @update:model-value="selectedId = $event"
      />
    </header>
    <div
      v-if="selected"
      class="training-panels"
      :class="{ 'has-startup': hasStartup(selected.prediction_mode) }"
    >
      <div
        v-if="hasStartup(selected.prediction_mode) && selected.metrics"
        class="flex flex-col gap-3"
      >
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="m-0 text-base font-semibold">历史开机折外评估</h3>
          <DtTag
            size="sm"
            :intent="MODEL_STATUS_VIEW[selected.status].intent"
            >{{ MODEL_STATUS_VIEW[selected.status].label }}</DtTag
          >
        </div>
        <DtNotice v-if="selected.status === 'failed'" intent="danger">{{
          selected.error || '开机训练失败，请在模型详情中查看训练配置。'
        }}</DtNotice>
        <p
          v-if="selected.metrics && selected.status !== 'ready'"
          class="text-sm text-text-secondary"
        >
          以下为上次成功训练的结果。
        </p>
        <DtNotice
          v-if="selected.is_batch_stale || selected.is_feature_stale"
          intent="warning"
        >
          <span
            >训练后数据批次或特征口径已更新。可重新训练以核对当前效果。</span
          >
        </DtNotice>
        <RoomTrainingStartup
          v-if="selected.metrics"
          :key="selected.id"
          :model="selected"
          :metrics="selected.metrics"
        />
        <p
          v-else
          class="rounded border border-border-subtle p-3 text-sm text-text-secondary"
        >
          本配置还没有可展示的开机折外评估。
        </p>
      </div>
      <RoomTrainingWorkflows :key="selected.id" :model="selected" />
    </div>
    <DtEmpty
      v-else
      title="该房间尚无预测配置"
      hint="创建预测配置并完成训练后，可在这里查看误差、评估样本和工作流版本。"
    />
  </section>
</template>

<style scoped lang="scss">
.training-panel {
  container-type: inline-size;
}
.training-panels {
  display: grid;
  align-items: start;
  gap: 1.25rem;
}
@container (min-width: 72rem) {
  .training-panels.has-startup {
    grid-template-columns: minmax(0, 3fr) minmax(22rem, 2fr);
  }
  .training-panels:not(.has-startup) {
    max-width: 72rem;
  }
}
</style>
