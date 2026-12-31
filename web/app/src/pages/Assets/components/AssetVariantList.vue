<script setup lang="ts">
/** @fileoverview 模型压缩档列表，展示各档体积、相对原件比例、状态与重压操作。 */
import { DtButton, DtNotice, DtTag } from '@dt/ui'
import { computed } from 'vue'

import type { AssetVariant } from '@/api/assets'
import { formatSize } from '@/utils/filesize'

const PERCENT = 100 // 百分比换算基数

const props = defineProps<{
  variants: readonly AssetVariant[]
  /** 原件体积字节数。 */
  originalBytes: number
  /** 是否允许触发重新压缩。 */
  canManage: boolean
  /** 是否正在执行重压请求。 */
  isBusy: boolean
}>()

const emit = defineEmits<{ recompress: [] }>()

/** 是否存在压缩失败的档位。 */
const hasFailure = computed(() =>
  props.variants.some((item) => item.status === 'failed'),
)
const isCompressing = computed(() =>
  props.variants.some((item) => item.status === 'pending'),
)

const CONTROL_LIMIT = 0x20 // ASCII 控制字符上界（不含）
const DEL = 0x7f // DEL 控制字符编码
const REPLACEMENT = 0xfffd // Unicode 替换字符编码

/**
 * 移除文本中的不可见控制字符与替换字符。
 * @param text 待清理的文本
 */
function printable(text: string): string {
  return Array.from(text)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0
      return code >= CONTROL_LIMIT && code !== DEL && code !== REPLACEMENT
    })
    .join('')
}

/** 按失败原因归并各档位的错误信息。 */
const failures = computed(() => {
  const grouped = new Map<string, string[]>()
  for (const item of props.variants) {
    if (item.error === '') continue
    const reason = printable(item.error).trim()
    grouped.set(reason, [...(grouped.get(reason) ?? []), item.label])
  }
  return [...grouped.entries()].map(([reason, labels]) => ({
    reason,
    labels: labels.join('、'),
  }))
})

/**
 * 计算压缩档相对原件体积的百分比文案。
 * @param item 压缩档信息
 */
function ratioOf(item: AssetVariant): string {
  if (item.sizeBytes === null || props.originalBytes <= 0) return ''
  return `${Math.round((item.sizeBytes / props.originalBytes) * PERCENT)}%`
}

/**
 * 生成压缩档的状态或体积文案。
 * @param item 压缩档信息
 */
function stateOf(item: AssetVariant): string {
  if (item.status === 'ready') return formatSize(item.sizeBytes ?? 0)
  return item.status === 'pending' ? '压缩中…' : '失败'
}
</script>

<template>
  <section class="dt-variants">
    <header class="dt-variants__head">
      <span>压缩档</span>
      <DtButton
        v-if="canManage"
        size="sm"
        variant="ghost"
        icon="undo"
        :loading="isBusy"
        @click="emit('recompress')"
      >
        {{ hasFailure ? '重试压缩' : '重新压缩' }}
      </DtButton>
    </header>

    <p class="dt-variants__lead">
      原件永远保留且不改写；下面几档由后台压出来，配大屏时按「要多清楚」选。
    </p>

    <ul class="dt-variants__list">
      <li v-for="item in variants" :key="item.variant">
        <span class="dt-variants__name">
          {{ item.label }}
          <DtTag
            v-if="item.status === 'ready' && ratioOf(item) !== ''"
            size="sm"
          >
            {{ ratioOf(item) }}
          </DtTag>
        </span>
        <span class="dt-variants__hint">{{ item.hint }}</span>
        <span class="dt-variants__state" :class="`is-${item.status}`">
          {{ stateOf(item) }}
        </span>
      </li>
    </ul>

    <DtNotice v-for="one in failures" :key="one.reason" intent="danger">
      {{ one.labels }}：{{ one.reason }}
    </DtNotice>

    <DtNotice v-if="isCompressing" intent="info">
      正在后台压缩。这期间素材照常可用——大屏会走原件。
    </DtNotice>
  </section>
</template>

<style scoped lang="scss">
.dt-variants {
  display: flex;
  flex-direction: column;
  gap: 8px;

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--text-primary);
    gap: 8px;
  }

  &__lead {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-label-fs-md);
  }

  &__list {
    display: flex;
    flex-direction: column;
    padding: 0;
    margin: 0;
    gap: 6px;
    list-style: none;

    li {
      display: grid;
      align-items: center;
      padding: 6px 10px;
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-sm);
      background: var(--surface-sunken);
      gap: 12px;
      grid-template-columns: minmax(7rem, auto) 1fr minmax(5rem, auto);
    }
  }

  &__name {
    display: flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
  }

  &__hint {
    overflow: hidden;
    color: var(--text-disabled);
    font-size: var(--ctl-label-fs-md);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__state {
    color: var(--text-secondary);
    text-align: right;

    &.is-failed {
      color: var(--state-danger-on-surface);
    }

    &.is-ready {
      color: var(--state-success-on-surface);
    }
  }
}
</style>
