<script setup lang="ts">
/**
 * @fileoverview 集成输入框的壳：外框与焦点环、附件槽、工具行（键位提示 / 忙碌）、
 * 圆形发送与停止键。助手与知识库对话共用——同一形态各画一份必然漂。
 *
 * ⚠ 文本框由调用方放进默认槽，壳（边、底、焦点环）只在这一层画：里面的
 * DtTextarea 经 `:deep` 去壳，不然一个框里套两层边。
 */
import { computed } from 'vue'
import { DtButton, DtSpinner } from '@dt/ui'

const props = defineProps<{
  /** 正在跑回合：发送让位给停止。 */
  running: boolean
  canSend: boolean
  busyLabel?: string | undefined
  keysHint?: string | undefined
  sendLabel?: string | undefined
  stopLabel?: string | undefined
  sendTitle?: string | undefined
  stopTitle?: string | undefined
}>()

const emit = defineEmits<{
  send: []
  stop: []
}>()

// ⚠ 缺省值不走 withDefaults：开着 exactOptionalPropertyTypes 时它不收窄读取端，
// 往 DtSpinner 的 label 里传会整条 typecheck 红（同 DtButton 的 size）
const text = computed(() => ({
  busy: props.busyLabel ?? '正在处理…',
  keys: props.keysHint ?? '⏎ 发送 · ⇧⏎ 换行',
  send: props.sendLabel ?? '发送',
  stop: props.stopLabel ?? '停止本轮对话',
  sendTitle: props.sendTitle ?? '发送（Enter）',
  stopTitle: props.stopTitle ?? '停止（Esc）',
}))
</script>

<template>
  <div class="ai-inputbox" :class="{ 'ai-inputbox--running': running }">
    <!-- 附件条只在调用方给了槽时才有：空的 ul 也带内边距，会把框顶出一截 -->
    <ul v-if="$slots.files" class="ai-inputbox__files">
      <slot name="files" />
    </ul>

    <div class="ai-inputbox__text">
      <slot />
    </div>

    <div class="ai-inputbox__tools">
      <slot name="tools" />

      <span v-if="running" class="ai-inputbox__busy">
        <DtSpinner :size="12" :label="text.busy" />
        <span aria-hidden="true">{{ text.busy }}</span>
      </span>
      <span v-else class="ai-inputbox__keys" aria-hidden="true">
        <span class="ai-inputbox__keys-text">{{ text.keys }}</span>
      </span>

      <DtButton
        v-if="running"
        class="ai-inputbox__go ai-inputbox__go--stop"
        intent="danger"
        size="sm"
        icon="square"
        :aria-label="text.stop"
        :title="text.stopTitle"
        @click="emit('stop')"
      />
      <DtButton
        v-else
        class="ai-inputbox__go"
        :class="{ 'ai-inputbox__go--ready': canSend }"
        type="button"
        size="sm"
        icon="send"
        :aria-label="text.send"
        :title="text.sendTitle"
        :disabled="!canSend"
        @click="emit('send')"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
/* —— 悬浮质感指令输入盒：边、内高光与焦点晕都在这一层 —— */
.ai-inputbox {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-default);
  border-radius: 12px;
  background: var(--surface-panel);
  box-shadow:
    inset 0 1px 0 var(--fx-sheen),
    0 6px 20px -14px rgba(var(--accent-primary-rgb), 0.32);
  transition:
    border-color 0.18s ease,
    box-shadow 0.18s ease,
    background 0.18s ease;
}

.ai-inputbox:focus-within {
  border-color: var(--border-focus);
  box-shadow:
    0 0 0 3px rgba(var(--accent-primary-rgb), 0.18),
    0 10px 26px -14px rgba(var(--accent-primary-rgb), 0.4),
    inset 0 1px 0 var(--fx-sheen);
}

.ai-inputbox--running {
  border-color: rgba(var(--accent-primary-rgb), 0.35);
}

/* 里面的 DtTextarea 去壳：壳（边、底、焦点环）已经由外框统一画了 */
.ai-inputbox__text :deep(.dt-textarea) {
  padding: 0.625rem 0.875rem 0.3125rem;
  border: none;
  background: transparent;
}

.ai-inputbox__text :deep(.dt-textarea:focus-within) {
  box-shadow: none;
}

.ai-inputbox__files {
  display: flex;
  flex-direction: column;
  gap: 0.3125rem;
  margin: 0;
  padding: 0.5625rem 0.625rem 0;
  list-style: none;
}

/* —— 框内工具行：调用方的工具、状态、发送 —— */
.ai-inputbox__tools {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.5rem 0.4375rem;
}

/* 工具一齐摆上时空间紧，剩余槽宽不够放整句提示就整段隐去，不出现半个被截断的字 */
.ai-inputbox__keys {
  container-type: inline-size;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-align: right;
  white-space: nowrap;
}

.ai-inputbox__keys-text {
  display: inline-block;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

@container (max-width: 8.5rem) {
  .ai-inputbox__keys-text {
    visibility: hidden;
  }
}

.ai-inputbox__busy {
  display: inline-flex;
  flex: 1;
  align-items: center;
  justify-content: flex-end;
  gap: 0.375rem;
  color: var(--accent-on-surface);
  font-size: var(--font-size-caption);
  font-weight: 500;
  white-space: nowrap;
}

/* 发送/停止：圆形动作键 */
.ai-inputbox__go {
  border-radius: 50%;
  flex-shrink: 0;
}

.ai-inputbox__go--ready {
  box-shadow: 0 4px 14px -4px rgba(var(--accent-primary-rgb), 0.65);
}

.ai-inputbox__go--stop {
  box-shadow: 0 4px 14px -4px rgba(var(--state-danger-rgb), 0.6);
}

@media (prefers-reduced-motion: reduce) {
  .ai-inputbox {
    transition: none;
  }
}
</style>
