<script setup lang="ts">
/** @fileoverview 节点的配置和运行读数；日期起止分行，长字段在本行可用宽度内换行。 */
import type { CardFact } from '../scripts/nodeCardConfig'
defineProps<{ facts: readonly CardFact[]; mode: 'settings' | 'facts' }>()
</script>
<template>
  <dl class="dt-ml-readings" :class="`dt-ml-node__${mode}`">
    <div v-for="fact in facts" :key="fact.label" class="dt-ml-readings__row">
      <dt :title="fact.label">{{ fact.label }}</dt>
      <dd :title="fact.value">
        <template v-if="fact.period">
          <span data-time-bound="since">起 {{ fact.period.since }}</span>
          <span data-time-bound="until">止 {{ fact.period.until }}</span>
        </template>
        <template v-else>{{ fact.value }}</template>
      </dd>
    </div>
  </dl>
</template>
<style scoped lang="scss">
.dt-ml-readings {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
  margin: 0;
  gap: 0.24rem;
  line-height: 1.4;
  &__row {
    display: grid;
    min-width: 0;
    grid-template-columns: minmax(0, 0.7fr) minmax(0, 1.35fr);
    align-items: baseline;
    gap: 0.4rem;
  }
  dt,
  dd {
    min-width: 0;
    margin: 0;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  dt {
    color: var(--text-secondary);
  }
  dd {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  dd span {
    display: block;
  }
  &.dt-ml-node__settings {
    padding: 0.15rem 0.75rem 0.55rem;
    font-size: var(--ctl-hint-fs-sm);
  }
  &.dt-ml-node__facts {
    font-size: var(--ctl-fs-sm);
  }
  &.dt-ml-node__facts dd {
    font-weight: 600;
  }
}
</style>
