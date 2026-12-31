<script setup lang="ts">
/** @fileoverview 数据视图卡片项组件，按列角色渲染标题、元信息、操作与字段列表。 */
import type { DtDataColumn } from '@dt/contracts'
import DtCard from '../DtCard/DtCard.vue'

defineProps<{
  titleColumn: DtDataColumn | undefined
  metaColumns: readonly DtDataColumn[]
  actionsColumn: DtDataColumn | undefined
  fieldColumns: readonly DtDataColumn[]
}>()

defineSlots<{
  [key: `cell-${string}`]: () => unknown
}>()
</script>

<template>
  <DtCard padding="sm">
    <template #header>
      <div class="dt-data-view__card-head">
        <div class="dt-data-view__card-title">
          <slot v-if="titleColumn" :name="`cell-${titleColumn.key}`" />
        </div>
        <div
          v-for="column in metaColumns"
          :key="column.key"
          class="dt-data-view__card-meta"
        >
          <slot :name="`cell-${column.key}`" />
        </div>
      </div>
    </template>

    <template v-if="actionsColumn" #actions>
      <slot :name="`cell-${actionsColumn.key}`" />
    </template>

    <dl class="dt-data-view__fields">
      <div v-for="column in fieldColumns" :key="column.key">
        <dt>{{ column.label }}</dt>
        <dd><slot :name="`cell-${column.key}`">—</slot></dd>
      </div>
    </dl>
  </DtCard>
</template>

<style scoped lang="scss">
@use './data-card';
</style>
