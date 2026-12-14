<script setup lang="ts">
/**
 * @fileoverview 四档「没有」，一档都不许合并（结果展示规格 §2-P5）。
 *
 * ⚠ 合成一句「数据不全」之后，用户分不出该去调取数范围、还是这一屏本来就
 * 少画了一块，也分不出这次运行到底该不该重跑。
 */
import type { DtIntent } from '@dt/contracts'
import { DtNotice } from '@dt/ui'
import { computed } from 'vue'

import type { TruncationKind } from '../scripts/reportBlocks'

const props = defineProps<{
  kind: TruncationKind
  /** 被降档丢掉的那些块的标题。只有 `budget` 那一档摆它。 */
  dropped?: readonly string[] | undefined
  scope?: 'preview' | 'report'
}>()

interface Wording {
  intent: DtIntent
  icon: string
  text: string
}

// ⚠ 取数是反扫取最新的 limit 行（`dataset/services/record_read.py::scan_window`），
// 触顶时丢的是**更早**那批。方向指反了，用户会往错的一头缩时间范围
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

/** 丢掉的块照它们的标题明示，不写「若干块」。 */
const droppedText = computed(() => {
  const names = props.dropped ?? []
  return names.length === 0 ? '' : `未保存的内容包括${names.join('、')}`
})
</script>

<template>
  <!-- ⚠ 铺一层底色与边：DtNotice 本身只是一行彩色文字，在一屏数字里会被略过,
       而这四句正是「不许被略过」的那几句 -->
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

  // 老运行没记这一项不是警示：它不用改什么，只是重跑一次才有
  &--missing {
    border-color: rgba(var(--neutral-fg-rgb), 0.25);
    background: rgba(var(--neutral-fg-rgb), 0.06);
  }
}
</style>
