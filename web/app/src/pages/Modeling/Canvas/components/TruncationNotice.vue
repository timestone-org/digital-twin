<script setup lang="ts">
/** @fileoverview 结果截断与信息缺失提示组件，按取数上限、容量上限、上游截断及历史缺失四类场景展示说明。 */
import type { DtIntent } from '@dt/contracts'
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import type { TruncationKind } from '../scripts/reportBlocks'

const props = defineProps<{
  kind: TruncationKind
  /** 被容量上限省略的内容标题列表。 */
  dropped?: readonly string[] | undefined
  scope?: 'preview' | 'report'
}>()

/** 截断提示展示配置。 */
interface Wording {
  intent: DtIntent
  icon: string
  text: string
}

// 不同截断或缺失类型对应的提示文案与语义配置
const WORDINGS: Record<TruncationKind, Wording> = {
  source: {
    intent: 'warning',
    icon: 'alert-triangle',
    text:
      '取数已达行数上限，仅保留最新记录。更早的数据未参与本次计算。' +
      '请提高「行数上限」或缩短查询时段。',
  },
  budget: {
    intent: 'warning',
    icon: 'alert-triangle',
    text: '结果摘要达到容量上限，部分说明未保存。本次计算结果不受影响。',
  },
  upstream: {
    intent: 'warning',
    icon: 'alert-triangle',
    text: '上游步骤的摘要已截断，前后对比信息不完整。请查看上游结果，或启用「保留完整结果」后重新训练工作流。',
  },
  missing: {
    intent: 'neutral',
    icon: 'circle-question',
    text: '此历史记录缺少该项信息。如需查看，请重新运行工作流。',
  },
}

const wording = computed(() => {
  const base = WORDINGS[props.kind]
  if (props.kind !== 'budget' || props.scope !== 'preview') return base
  return {
    ...base,
    text: '结果摘要达到保存上限，部分预览行、绘图点或参数没有随摘要保存；本次计算结果不受影响。',
  }
})

/** 被省略内容标题组成的提示文案。 */
const droppedText = computed(() => {
  const names = props.dropped ?? []
  return names.length === 0 ? '' : `未保存的内容包括${names.join('、')}`
})
</script>

<template>
  <div class="dt-ml-trunc" :class="`dt-ml-trunc--${props.kind}`">
    <DtNotice :intent="wording.intent" :icon="wording.icon">
      {{ wording.text }}
      <span v-if="droppedText">{{ droppedText }}</span>
    </DtNotice>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-trunc {
  padding: 0.5rem 0.75rem;
  border: 1px solid rgba(var(--state-warning-rgb), 0.35);
  border-radius: var(--radius-md);
  background: rgba(var(--state-warning-rgb), 0.08);

  &--missing {
    border-color: rgba(var(--neutral-fg-rgb), 0.25);
    background: rgba(var(--neutral-fg-rgb), 0.06);
  }
}
</style>
