<script setup lang="ts">
/**
 * @fileoverview 上传队列面板：逐个文件的传输进度、确认和入库结果。
 */
import { DtButton, DtProgress } from '@dt/ui'
import { computed } from 'vue'

import { isRunningUpload, type UploadJob } from '@/features/assets/assetUploads'
import { formatSize } from '@/utils/filesize'

const PERCENT = 100

const props = defineProps<{
  jobs: readonly UploadJob[]
  /** 已结束（成功或失败）的条数。 */
  finished: number
}>()

const emit = defineEmits<{ cancel: []; clear: [] }>()

const isBusy = computed(() => props.jobs.some(isRunningUpload))
const confirming = computed(() =>
  props.jobs.find((job) => job.status === 'confirming'),
)

/**
 * 一项传到哪儿了，0～100。
 * ⚠ 分母用文件自身大小而不是浏览器报的总数：后者含表单字段，用它算出来的
 * 百分比永远差一点点、到不了 100。
 * @param job 队列里的一项
 */
function percentOf(job: UploadJob): number {
  if (job.sizeBytes <= 0) return 0
  return Math.min(PERCENT, (job.loaded / job.sizeBytes) * PERCENT)
}

/**
 * 这一项右侧那句话。
 * @param job 队列里的一项
 */
function statusOf(job: UploadJob): string {
  switch (job.status) {
    case 'waiting':
      return '排队中'
    case 'uploading':
      return `正在上传 · ${formatSize(Math.min(job.loaded, job.sizeBytes))} / ${formatSize(job.sizeBytes)}`
    case 'confirming':
      return '校验并入库'
    case 'done':
      return job.pendingVariants === true ? '已入库 · 等待后台压缩' : '已入库'
    case 'failed':
      return job.error
    case 'cancelled':
      return '已取消'
  }
}
</script>

<template>
  <section v-if="jobs.length > 0" class="dt-upload-panel" aria-label="上传队列">
    <header class="dt-upload-panel__head">
      <span role="status" aria-atomic="true">
        上传队列 · {{ finished }} / {{ jobs.length }} 已处理
        <template v-if="confirming"> · 正在校验 {{ confirming.name }}</template>
      </span>
      <DtButton
        v-if="isBusy"
        size="sm"
        variant="ghost"
        intent="neutral"
        :disabled="confirming !== undefined"
        @click="emit('cancel')"
      >
        取消未完成
      </DtButton>
      <DtButton
        v-else-if="finished > 0"
        size="sm"
        variant="ghost"
        intent="neutral"
        @click="emit('clear')"
      >
        清空记录
      </DtButton>
    </header>

    <ul class="dt-upload-panel__list">
      <li v-for="job in jobs" :key="job.id" :class="`is-${job.status}`">
        <span class="dt-upload-panel__name">{{ job.name }}</span>
        <DtProgress
          v-if="job.status === 'uploading' || job.status === 'confirming'"
          class="dt-upload-panel__bar"
          size="sm"
          :value="percentOf(job)"
          :indeterminate="job.status === 'confirming'"
          :aria-label="`${job.name} 进度`"
        />
        <span class="dt-upload-panel__state">{{ statusOf(job) }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped lang="scss">
.dt-upload-panel {
  flex: none;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
    gap: 8px;
  }

  &__list {
    display: flex;
    max-height: 12rem;
    flex-direction: column;
    padding: 0;
    margin: 4px 0 0;
    gap: 8px;
    list-style: none;
    overflow-y: auto;

    li {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      gap: 5px 12px;
    }

    .is-failed .dt-upload-panel__state {
      color: var(--state-danger-on-surface);
    }
  }

  &__name {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  &__bar {
    order: 1;
  }

  &__state {
    overflow-wrap: anywhere;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
    text-align: right;
  }
}
</style>
