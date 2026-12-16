<script setup lang="ts">
/**
 * @fileoverview 助手的执行计划清单：逐项打勾直到全部完成（ADR-0024）。
 *
 * ⚠ 快照整份来、整份换，这里**不做增量合并**——合并要 id 对齐，而计划事件
 * 的契约就是「来一份盖一份」。
 *
 * ⚠ 完结的计划仍然摆着（收进折叠头），不闪退：用户要能回头看这次做了哪几步。
 */
import { computed, ref } from 'vue'
import type { AssistantPlan, AssistantPlanStatus } from '@dt/contracts'
import { DtIcon, DtSpinner, keyedList } from '@dt/ui'
import type { IconName } from '@dt/ui'

const props = defineProps<{ plan: AssistantPlan }>()

const collapsed = ref(false)
const rows = computed(() => keyedList(props.plan.items, (item) => item.title))

const doneCount = computed(
  () =>
    props.plan.items.filter(
      (item) => item.status !== 'pending' && item.status !== 'in_progress',
    ).length,
)

const progressPercent = computed(() => {
  const total = props.plan.items.length
  if (total === 0) return 0
  return Math.round((doneCount.value / total) * 100)
})

const hasFailed = computed(() =>
  props.plan.items.some((item) => item.status === 'failed'),
)

const isComplete = computed(
  () =>
    props.plan.items.length > 0 && doneCount.value === props.plan.items.length,
)

const title = computed(() =>
  props.plan.title === '' ? '执行计划' : props.plan.title,
)

/** 终态项的收尾图标；进行中与待办不走图标（各自是转圈与空环）。 */
function iconOf(status: AssistantPlanStatus): IconName | null {
  if (status === 'done') return 'check'
  if (status === 'skipped') return 'minus'
  if (status === 'failed') return 'alert-circle'
  return null
}
</script>

<template>
  <section
    class="ai-plan"
    :class="{
      'ai-plan--complete': isComplete && !hasFailed,
      'ai-plan--failed': hasFailed,
    }"
    aria-label="执行计划"
  >
    <button
      type="button"
      class="ai-plan__head"
      :aria-expanded="!collapsed"
      @click="collapsed = !collapsed"
    >
      <DtIcon name="list-checks" :size="14" class="ai-plan__badge" />
      <span class="ai-plan__title">{{ title }}</span>
      <span class="ai-plan__count">
        {{ doneCount }}/{{ plan.items.length }}
      </span>
      <DtIcon
        :name="collapsed ? 'chevron-down' : 'chevron-up'"
        :size="14"
        class="ai-plan__fold"
      />
      <span class="ai-plan__track" aria-hidden="true">
        <span class="ai-plan__fill" :style="{ width: `${progressPercent}%` }" />
      </span>
    </button>
    <ul v-if="!collapsed" class="ai-plan__items">
      <li
        v-for="{ item, key } in rows"
        :key="key"
        class="ai-plan__item"
        :class="`ai-plan__item--${item.status}`"
      >
        <span class="ai-plan__mark">
          <DtSpinner
            v-if="item.status === 'in_progress'"
            :size="12"
            label="正在执行当前步骤"
          />
          <DtIcon
            v-else-if="iconOf(item.status) !== null"
            :name="iconOf(item.status) ?? 'check'"
            :size="11"
          />
          <span v-else class="ai-plan__ring" aria-hidden="true" />
        </span>
        <span class="ai-plan__text">{{ item.title }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped lang="scss">
.ai-plan {
  margin: 0.625rem 0.75rem 0;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--surface-panel);
  box-shadow: inset 0 1px 0 var(--fx-sheen);
}

.ai-plan__head {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5rem 0.6875rem;
  border: none;
  background: transparent;
  color: var(--text-title);
  font-size: var(--font-size-compact);
  font-weight: 600;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s ease;
}

.ai-plan__head:hover {
  background: var(--surface-raised);
}

.ai-plan__head:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: -2px;
}

.ai-plan__badge {
  flex: none;
  color: var(--accent-on-surface);
}

.ai-plan--complete .ai-plan__badge {
  color: var(--state-success-on-surface);
}

.ai-plan--failed .ai-plan__badge {
  color: var(--state-danger-on-surface);
}

.ai-plan__title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-plan__count {
  flex: none;
  padding: 0.0625rem 0.4375rem;
  border-radius: var(--radius-pill);
  background: rgba(var(--accent-primary-rgb), 0.12);
  color: var(--accent-on-surface);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.ai-plan--complete .ai-plan__count {
  background: rgba(var(--state-success-rgb), 0.14);
  color: var(--state-success-on-surface);
}

.ai-plan--failed .ai-plan__count {
  background: rgba(var(--state-danger-rgb), 0.14);
  color: var(--state-danger-on-surface);
}

.ai-plan__fold {
  flex: none;
  color: var(--text-secondary);
}

.ai-plan__track {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 2px;
  background: var(--border-subtle);
}

.ai-plan__fill {
  display: block;
  height: 100%;
  background: linear-gradient(
    90deg,
    var(--accent-primary),
    var(--accent-secondary)
  );
  transition: width 0.28s var(--motion-ease-enter);
}

.ai-plan--complete .ai-plan__fill {
  background: var(--state-success);
}

.ai-plan--failed .ai-plan__fill {
  background: var(--state-danger);
}

.ai-plan__items {
  display: flex;
  flex-direction: column;
  gap: 0.1875rem;
  margin: 0;
  padding: 0.4375rem 0.5625rem 0.5625rem;
  list-style: none;
}

.ai-plan__item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.25rem 0.375rem;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
  line-height: 1.45;
}

.ai-plan__mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 50%;
}

.ai-plan__ring {
  width: 0.625rem;
  height: 0.625rem;
  border: 1.5px solid var(--border-strong);
  border-radius: 50%;
}

.ai-plan__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ai-plan__item--done .ai-plan__mark {
  background: rgba(var(--state-success-rgb), 0.14);
  color: var(--state-success-on-surface);
}

.ai-plan__item--done .ai-plan__text {
  text-decoration: line-through;
  opacity: 0.72;
}

.ai-plan__item--in_progress {
  background: rgba(var(--accent-primary-rgb), 0.08);
}

.ai-plan__item--in_progress .ai-plan__text {
  color: var(--text-title);
  font-weight: 500;
}

.ai-plan__item--failed .ai-plan__mark {
  background: rgba(var(--state-danger-rgb), 0.14);
  color: var(--state-danger-on-surface);
}

.ai-plan__item--failed .ai-plan__text {
  color: var(--state-danger-on-surface);
}

.ai-plan__item--skipped .ai-plan__text {
  text-decoration: line-through;
  opacity: 0.55;
}

@media (prefers-reduced-motion: reduce) {
  .ai-plan__head,
  .ai-plan__fill {
    transition: none;
  }
}
</style>
