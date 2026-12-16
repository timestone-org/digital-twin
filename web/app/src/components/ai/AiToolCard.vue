<script setup lang="ts">
/**
 * @fileoverview 助手做的一步 —— 界面上「AI 做了什么」逐条渲染的就是它。
 * 折叠时是一条带状态色轨的步骤卡，展开后是这一步的入参、产出与截图。
 *
 * ⚠ 失败的一步照样要摆出来，而且要与成功的一眼分得开。藏起来的话，用户看到
 * 的是「助手做了几件事然后给了个奇怪的答复」，而看不出中间哪一步没成。
 *
 * ⚠ 截图**画在这里**而不是只当成一段产出：`dashboard.capture` 截的就是用户
 * 此刻这一屏，看不见它的话，「它到底看到了什么」全靠猜——而模型看错屏是这类
 * 功能最常见的失败。
 */
import { computed, ref } from 'vue'
import { DtIcon, DtMarkdown, DtModal, DtSpinner, DtTag } from '@dt/ui'
import type { IconName } from '@dt/ui'

import type { RunnerStep } from '@/features/ai/turnRunner'
import { toolOutputPreview, toolOutputSummary } from '@/features/ai/stepPreview'

const props = defineProps<{ step: RunnerStep }>()

/** 步骤种类 → 图标。⚠ 未登记的图标名会静默不渲染，只能用注册表里有的。 */
const KIND_ICONS: Record<string, IconName> = {
  model: 'sparkles',
  server_tool: 'activity',
  client_tool: 'square-mouse-pointer',
}

const icon = computed<IconName>(() => KIND_ICONS[props.step.kind] ?? 'activity')

const isFailed = computed(() => props.step.state === 'failed')
const isWaiting = computed(() => props.step.state === 'awaiting_client')
const isStopped = computed(() =>
  ['aborted', 'cancelled'].includes(props.step.state),
)
const isSucceeded = computed(() => props.step.state === 'succeeded')
const isRunning = computed(() => props.step.state === 'running')

const args = computed(() => Object.entries(props.step.input ?? {}))
const output = computed(
  () => props.step.displayOutput ?? toolOutputPreview(props.step.output),
)
const summary = computed(
  () => props.step.displaySummary ?? toolOutputSummary(props.step.output),
)

/** 有没有东西可展开。没有的话整行禁用，免得点了什么都不发生。 */
const hasDetail = computed(
  () =>
    args.value.length > 0 ||
    output.value !== null ||
    props.step.image !== undefined ||
    props.step.isImageDropped === true,
)

const isOpen = ref(false)
const isZoomed = ref(false)

function toggle(): void {
  if (hasDetail.value) isOpen.value = !isOpen.value
}
</script>

<template>
  <li
    class="ai-step"
    :class="{
      'ai-step--failed': isFailed,
      'ai-step--stopped': isStopped,
      'ai-step--ok': isSucceeded,
      'ai-step--busy': isRunning || isWaiting,
    }"
  >
    <!-- ⚠ 没东西可展开时禁用而不是换成 div：换标签的话，同一行在两种状态下
         的可聚焦性不一样，键盘走位会时有时无 -->
    <button
      type="button"
      class="ai-step__head"
      :disabled="!hasDetail"
      :aria-expanded="isOpen"
      @click="toggle"
    >
      <span class="ai-step__badge" aria-hidden="true">
        <DtSpinner v-if="isRunning" :size="12" label="执行中" />
        <DtIcon v-else :name="icon" :size="13" class="ai-step__icon" />
      </span>
      <span class="ai-step__title">
        <span class="ai-step__name">{{ step.title }}</span>
        <span v-if="summary" class="ai-step__summary">{{ summary }}</span>
      </span>
      <DtIcon
        v-if="step.image !== undefined"
        name="image"
        :size="13"
        class="ai-step__shot"
      />
      <DtTag v-if="isWaiting" intent="info" size="sm">等页面执行</DtTag>
      <DtIcon
        v-else-if="isFailed"
        name="alert-circle"
        :size="14"
        class="ai-step__mark"
      />
      <DtTag v-else-if="isStopped" intent="neutral" size="sm">已停止</DtTag>
      <DtTag v-else-if="isRunning" intent="info" size="sm">执行中</DtTag>
      <DtIcon
        v-else-if="isSucceeded"
        name="check"
        :size="14"
        class="ai-step__mark"
      />
      <DtTag v-else intent="warning" size="sm">状态未确认</DtTag>
      <DtIcon
        v-if="hasDetail"
        :name="isOpen ? 'chevron-down' : 'chevron-right'"
        :size="13"
        class="ai-step__fold"
      />
    </button>

    <div v-if="isOpen" class="ai-step__detail">
      <dl v-if="args.length > 0" class="ai-step__args">
        <template v-for="[key, value] in args" :key="key">
          <dt>{{ key }}</dt>
          <dd>{{ value }}</dd>
        </template>
      </dl>

      <figure v-if="step.image !== undefined" class="ai-step__shot-box">
        <button
          type="button"
          class="ai-step__shot-btn"
          aria-label="放大查看画布截图"
          @click="isZoomed = true"
        >
          <img :src="step.image" alt="助手读取的画布截图" />
          <span class="ai-step__shot-cue" aria-hidden="true">
            <DtIcon name="zoom-in" :size="13" />
          </span>
        </button>
        <figcaption>助手读取的画布截图</figcaption>
      </figure>
      <p v-else-if="step.isImageDropped === true" class="ai-step__gone">
        截图已释放，只留最近几张。
      </p>

      <DtMarkdown v-if="output !== null" :text="output" class="ai-step__out" />
    </div>

    <p v-if="step.error" class="ai-step__reason">{{ step.error }}</p>

    <DtModal
      v-if="step.image !== undefined"
      v-model="isZoomed"
      title="助手读取的画布截图"
      width="min(72rem, 92vw)"
    >
      <div class="ai-step__zoom">
        <img :src="step.image" alt="助手读取的画布截图" />
      </div>
    </DtModal>
  </li>
</template>

<style scoped lang="scss">
.ai-step {
  --ai-step-rail: var(--state-warning);

  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-subtle);
  border-left: 3px solid var(--ai-step-rail);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--surface-panel);
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
  line-height: 1.5;
  transition: border-color 0.16s ease;
}

.ai-step--ok {
  --ai-step-rail: rgba(var(--state-success-rgb), 0.72);
}

.ai-step--busy {
  --ai-step-rail: var(--accent-primary);
  border-color: rgba(var(--accent-primary-rgb), 0.3);
}

.ai-step--failed {
  --ai-step-rail: var(--state-danger);
  border-color: rgba(var(--state-danger-rgb), 0.32);
  color: var(--state-danger-on-surface);
}

.ai-step--stopped {
  --ai-step-rail: var(--state-idle);
  color: var(--text-disabled);
}

.ai-step__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.4375rem 0.625rem;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease;
}

.ai-step__head:hover:not(:disabled) {
  background: var(--surface-raised);
}

.ai-step__head:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: -2px;
}

.ai-step__head:disabled {
  cursor: default;
}

.ai-step__badge {
  display: grid;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  flex: none;
  border-radius: var(--radius-sm);
  background: rgba(var(--accent-primary-rgb), 0.1);
}

.ai-step--failed .ai-step__badge {
  background: rgba(var(--state-danger-rgb), 0.14);
}

.ai-step--stopped .ai-step__badge {
  background: var(--surface-sunken);
}

.ai-step__icon {
  color: var(--accent-on-surface);
}

.ai-step--failed .ai-step__icon,
.ai-step--failed .ai-step__mark {
  color: var(--state-danger-on-surface);
}

.ai-step--stopped .ai-step__icon {
  color: var(--text-disabled);
}

.ai-step__title {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

.ai-step__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
  font-weight: 500;
}

.ai-step--failed .ai-step__name {
  color: var(--state-danger-on-surface);
}

.ai-step--stopped .ai-step__name {
  color: var(--text-disabled);
}

.ai-step__summary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.ai-step__shot,
.ai-step__fold {
  flex: none;
  color: var(--text-disabled);
}

.ai-step__mark {
  flex: none;
  color: var(--state-success-on-surface);
}

.ai-step__detail {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.5625rem 0.75rem;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-sunken);
}

/* 入参：左窄右宽两列。⚠ 这是键值对不是表格，故用 dl + grid；手写表格标签在
   本仓是被闸门拦下的 */
.ai-step__args {
  display: grid;
  grid-template-columns: minmax(4rem, auto) 1fr;
  gap: 0.25rem 0.75rem;
  margin: 0;
  font-size: var(--font-size-caption);
}

.ai-step__args dt {
  color: var(--accent-on-surface);
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

.ai-step__args dd {
  margin: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.ai-step__shot-box {
  margin: 0;
}

.ai-step__shot-btn {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: transparent;
  cursor: zoom-in;
}

.ai-step__shot-btn img {
  display: block;
  width: 100%;
  height: auto;
}

.ai-step__shot-cue {
  position: absolute;
  right: 0.5rem;
  bottom: 0.5rem;
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-pill);
  background: var(--surface-overlay);
  color: var(--text-title);
  opacity: 0.85;
  transition: opacity 0.15s ease;
}

.ai-step__shot-btn:hover .ai-step__shot-cue {
  opacity: 1;
}

.ai-step__shot-box figcaption {
  padding-top: 0.25rem;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.ai-step__gone,
.ai-step__out {
  margin: 0;
  color: var(--text-primary);
  font-size: var(--font-size-caption);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.ai-step__gone {
  color: var(--text-disabled);
}

.ai-step__reason {
  margin: 0;
  padding: 0.375rem 0.6875rem 0.5rem;
  border-top: 1px solid rgba(var(--state-danger-rgb), 0.2);
  background: rgba(var(--state-danger-rgb), 0.06);
  color: var(--state-danger-on-surface);
  font-size: var(--font-size-caption);
  line-height: 1.5;
}

.ai-step__zoom img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: var(--radius-sm);
}

@media (prefers-reduced-motion: reduce) {
  .ai-step,
  .ai-step__head,
  .ai-step__shot-cue {
    transition: none;
  }
}
</style>
