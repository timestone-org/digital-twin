<script setup lang="ts">
/** @fileoverview 未知摘要格式的兜底视图，展示说明文本与原始摘要。 */
import { computed } from 'vue'
import { DtDisclosure } from '@dt/ui'

const props = defineProps<{
  /** 后端给的说明；空串时给一句照实的兜底。 */
  note: string
  /** 这一路摘要的原文。 */
  raw: Record<string, unknown>
}>()

const DEFAULT_NOTE = '无法识别该输出的格式，以下为原始结果。' // 缺少说明时的默认提示

const text = computed(() => props.note || DEFAULT_NOTE)
const raw = computed(() => JSON.stringify(props.raw, null, 2))
</script>

<template>
  <div class="dt-ml-rawview">
    <p class="dt-ml-rawview__note">{{ text }}</p>
    <DtDisclosure title="原始摘要" :default-open="false">
      <pre class="dt-ml-rawview__raw">{{ raw }}</pre>
    </DtDisclosure>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-rawview {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;

  &__note {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-lg);
  }

  &__raw {
    max-height: 18rem;
    margin: 0.5rem 0 0;
    overflow: auto;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    white-space: pre-wrap;
    word-break: break-all;
  }
}
</style>
