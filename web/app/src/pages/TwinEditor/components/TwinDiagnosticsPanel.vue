<script setup lang="ts">
/**
 * @fileoverview 配置诊断问题清单面板，展示当前场景的配置问题并支持点击跳转至对应实体。
 */
import type { TwinConfigIssue } from '@dt/twin-config'
import { DtIcon } from '@dt/ui'

import { TWIN_ISSUE_LABELS, twinIssueSelection } from '../scripts/outlineNodes'
import type { TwinSelection } from '../scripts/types'

defineProps<{ issues: readonly TwinConfigIssue[] }>()

const emit = defineEmits<{ focus: [TwinSelection] }>()

/**
 * 判断指定配置问题是否可跳转至对应实体。
 * @param issue 待判断的配置问题
 */
function canFocus(issue: TwinConfigIssue): boolean {
  return twinIssueSelection(issue) !== null
}

/**
 * 触发跳转至指定配置问题所属实体。
 * @param issue 目标配置问题
 */
function focus(issue: TwinConfigIssue): void {
  const selection = twinIssueSelection(issue)
  if (selection !== null) emit('focus', selection)
}
</script>

<template>
  <div class="flex flex-col gap-1 p-2" data-test="twin-diagnostics">
    <p
      v-if="issues.length === 0"
      class="px-1 py-4 text-center text-xs text-text-disabled"
      data-test="diagnostics-empty"
    >
      没有发现配置问题
    </p>
    <button
      v-for="issue in issues"
      :key="`${issue.kind}:${issue.path}`"
      type="button"
      class="flex w-full flex-col gap-0.5 rounded-[var(--radius-sm)] border border-border-subtle px-2 py-1.5 text-left text-2xs text-text-secondary enabled:hover:border-accent-primary enabled:hover:text-text-primary disabled:cursor-default"
      data-test="diagnostics-row"
      :data-kind="issue.kind"
      :disabled="!canFocus(issue)"
      @click="focus(issue)"
    >
      <span class="flex items-center gap-1 text-state-danger">
        <DtIcon name="alert-triangle" :size="12" />
        <span class="font-medium">{{ TWIN_ISSUE_LABELS[issue.kind] }}</span>
        <span class="min-w-0 flex-1 truncate text-3xs text-text-disabled">
          {{ issue.path }}
        </span>
      </span>
      <span>{{ issue.detail }}</span>
    </button>
  </div>
</template>
