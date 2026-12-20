<script setup lang="ts">
/** @fileoverview 点位汇总来源配置区块，选择绑定点位与聚合口径。 */
import { computed, ref } from 'vue'
import type { CollectPoint, DatasetAggFunc } from '@dt/contracts'
import { DATASET_AGG_FUNCS } from '@dt/contracts'
import { DtField, DtSelect } from '@dt/ui'

import PointPickerDialog from '@/components/binding/PointPickerDialog.vue'
import PointRefField from '@/components/binding/PointRefField.vue'

import { aggMeta, aggOptionsFor } from '../scripts/columnView'

const props = defineProps<{
  nodeKeyError: string
  columnKey: string
}>()

const nodeKey = defineModel<string>('nodeKey', { required: true })
const agg = defineModel<DatasetAggFunc>('agg', { required: true })

const picking = ref(false)

const aggHint = computed(() => aggMeta(agg.value).desc)
const aggOptions = computed(() => aggOptionsFor(agg.value))

/**
 * 更新点位聚合口径。
 * @param value 选中的聚合口径标识
 */
function onAgg(value: string): void {
  const found = DATASET_AGG_FUNCS.find((one) => one === value)
  if (found !== undefined) agg.value = found
}

/**
 * 写入从选点面板选择的点位标识。
 * @param point 选中的采集点位
 */
function onPick(point: CollectPoint): void {
  nodeKey.value = point.node_key
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <DtField
      label="点位"
      required
      :error="props.nodeKeyError"
      hint="请选择数据源和点位。台账按点位身份关联数据，支持不同采集协议。"
    >
      <template #default="{ id, describedby }">
        <PointRefField
          :node-key="nodeKey"
          :control-id="id"
          :describedby="describedby"
          @pick="picking = true"
        />
      </template>
    </DtField>
    <DtSelect
      :model-value="agg"
      label="聚合口径"
      :options="aggOptions"
      :hint="aggHint"
      :display="{ placement: 'top' }"
      @update:model-value="onAgg"
    />
    <PointPickerDialog
      v-model="picking"
      :field-key="props.columnKey === '' ? null : props.columnKey"
      layer="confirm"
      @pick="onPick"
    />
  </div>
</template>
