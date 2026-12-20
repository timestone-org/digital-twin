<script setup lang="ts">
/** @fileoverview 未支持可视化类型的报告块兜底展示，呈现说明与原始数据。 */
import { computed } from 'vue'
import { DtDisclosure } from '@dt/ui'

import type { ReportBlock } from '../scripts/reportBlocks'
import { isBlockKind } from '../scripts/reportBlocks'

const props = defineProps<{ block: ReportBlock }>()

const NOT_DRAWN = '暂不支持此类结果的可视化展示，以下为原始内容。' // 已知类型但未提供可视化时的提示
const UNKNOWN_KIND = '无法识别结果类型，以下为原始内容。' // 未知报告块类型时的提示

const note = computed(() =>
  isBlockKind(props.block.kind) ? NOT_DRAWN : UNKNOWN_KIND,
)

const raw = computed(() => JSON.stringify(props.block.payload, null, 2))
</script>

<template>
  <div class="dt-ml-rawblock">
    <p class="dt-ml-rawblock__title">{{ props.block.title }}</p>
    <p class="dt-ml-rawblock__note">{{ note }}</p>
    <DtDisclosure title="原始内容" :default-open="false">
      <pre class="dt-ml-rawblock__raw">{{ raw }}</pre>
    </DtDisclosure>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-rawblock {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);

  &__title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
  }

  &__note {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__raw {
    max-height: 14rem;
    margin: 0.5rem 0 0;
    overflow: auto;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    white-space: pre-wrap;
    word-break: break-all;
  }
}
</style>
