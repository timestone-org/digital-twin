<script setup lang="ts">
/** @fileoverview 图校验问题列表，逐条展示并支持点击定位到对应节点。 */
import { DtNotice } from '@dt/ui'

import type { IssueView } from '../scripts/graphIssues'

const props = defineProps<{ issues: readonly IssueView[] }>()

const emit = defineEmits<{ pick: [nodeId: string] }>()
</script>

<template>
  <DtNotice intent="warning" icon="alert-triangle">
    <ul class="dt-ml-issues">
      <li v-for="issue in props.issues" :key="issue.key">
        <button
          v-if="issue.nodeId !== ''"
          type="button"
          class="dt-ml-issues__where"
          @click="emit('pick', issue.nodeId)"
        >
          {{ issue.where }}
        </button>
        <span>{{ issue.message }}</span>
      </li>
    </ul>
  </DtNotice>
</template>

<style scoped lang="scss">
.dt-ml-issues {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  margin: 0;
  padding: 0;
  list-style: none;

  &__where {
    margin-right: 0.375rem;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    font: inherit;
    font-weight: 600;
    cursor: pointer;

    &:hover {
      text-decoration: underline;
    }
  }
}
</style>
