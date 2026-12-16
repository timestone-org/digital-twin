<script setup lang="ts">
/**
 * @fileoverview 模型想的过程：默认摊开着让人看见它在动，想完自动折起来。
 *
 * ⚠ 想完**自动折起**是刻意的：思考动辄比结论长几倍，一直摊着的话用户每次
 * 都要往下翻很久才找得到那句结论。但**用户手动动过之后就不再自动折**——
 * 他既然点开了，就是要读它。
 *
 * ⚠ 这一段**不落库**。重开会话时它不在，所以它只是「此刻看得见」的东西，
 * 不是对话记录的一部分。
 */
import { ref, watch } from 'vue'
import { DtIcon, DtMarkdown, DtSpinner } from '@dt/ui'

const props = defineProps<{ text: string; streaming?: boolean }>()

// ⚠ 初值走 watch 的 immediate 而不是在这里读 props：根作用域里读一次
// 就把响应性丢了，而这一格是父组件流式期间一直在改的
const isOpen = ref(false)
const touched = ref(false)

watch(
  () => props.streaming,
  (streaming) => {
    if (streaming === true) isOpen.value = true
    else if (!touched.value) isOpen.value = false
  },
  { immediate: true },
)

function toggle(): void {
  touched.value = true
  isOpen.value = !isOpen.value
}
</script>

<template>
  <li class="ai-think" :class="{ 'ai-think--live': streaming }">
    <button
      type="button"
      class="ai-think__head"
      :aria-expanded="isOpen"
      @click="toggle"
    >
      <DtSpinner v-if="streaming" :size="11" label="正在思考" />
      <DtIcon v-else name="sparkles" :size="12" class="ai-think__glyph" />
      <span>{{ streaming ? '正在思考…' : '思考过程' }}</span>
      <DtIcon
        :name="isOpen ? 'chevron-down' : 'chevron-right'"
        :size="13"
        class="ai-think__fold"
      />
    </button>
    <div v-if="isOpen" class="ai-think__body">
      <DtMarkdown :text="text" />
    </div>
  </li>
</template>

<style scoped lang="scss">
.ai-think {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.375rem;
}

.ai-think__head {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.625rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--surface-sunken);
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-caption);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    color 0.15s ease,
    background 0.15s ease;
}

.ai-think__head:hover {
  border-color: var(--border-hover);
  background: var(--surface-raised);
  color: var(--text-primary);
}

.ai-think__head:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}

.ai-think--live .ai-think__head {
  border-color: rgba(var(--accent-primary-rgb), 0.42);
  background: rgba(var(--accent-primary-rgb), 0.08);
  color: var(--accent-on-surface);
}

.ai-think__glyph {
  color: var(--accent-on-surface);
}

.ai-think__fold {
  color: var(--text-disabled);
}

.ai-think__body {
  width: 100%;
  max-height: 16rem;
  overflow-y: auto;
  padding: 0.5625rem 0.75rem;
  border: 1px solid var(--border-subtle);
  border-left: 2px solid rgba(var(--accent-primary-rgb), 0.45);
  border-radius: 0 var(--radius-md) var(--radius-md) 0;
  background: var(--surface-sunken);
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
  line-height: 1.6;
}

@media (prefers-reduced-motion: reduce) {
  .ai-think__head {
    transition: none;
  }
}
</style>
