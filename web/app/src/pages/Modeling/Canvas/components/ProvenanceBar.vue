<script setup lang="ts">
/**
 * @fileoverview 数据来源与时间范围栏，并提供全量结果下载入口。
 */
import { computed } from 'vue'

import type { ModelingFrameTarget } from '@/api/modeling'
import { formatDateTime } from '@/utils/datetime'

import FrameDownloadButton from './FrameDownloadButton.vue'

const props = defineProps<{
  tableCodes: readonly string[]
  since: string | null
  until: string | null
  actualSince: string | null
  actualUntil: string | null
  downloadTarget: ModelingFrameTarget | null
}>()

const source = computed(() =>
  props.tableCodes.length === 0 ? '' : `台账 ${props.tableCodes.join('、')}`,
)

/**
 * 将起止时间格式化为统一的区间文本。
 * @param since 起始时间
 * @param until 结束时间
 */
function span(since: string | null, until: string | null): string {
  return `${formatDateTime(since, '最早')} ~ ${formatDateTime(until, '此刻')}`
}

const requested = computed(() => span(props.since, props.until))

const actual = computed(() =>
  props.actualSince === null && props.actualUntil === null
    ? ''
    : span(props.actualSince, props.actualUntil),
)
</script>

<template>
  <div class="dt-ml-prov">
    <p v-if="actual" class="dt-ml-prov__line">
      <span v-if="source">{{ source }}</span>
      <span>请求 {{ requested }}</span>
      <span class="dt-ml-prov__actual">实际取到 {{ actual }}</span>
    </p>
    <p v-else-if="source || since || until" class="dt-ml-prov__line">
      <span v-if="source">{{ source }}</span>
      <span>{{ requested }}</span>
    </p>
    <FrameDownloadButton :target="props.downloadTarget" />
  </div>
</template>

<style scoped lang="scss">
.dt-ml-prov {
  display: flex;
  gap: 0.75rem;
  align-items: baseline;
  justify-content: space-between;
  padding-top: 0.5rem;
  border-top: 1px solid var(--border-subtle);

  &__line {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }

  &__actual {
    color: var(--text-primary);
  }
}
</style>
