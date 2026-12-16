<script setup lang="ts">
/**
 * @fileoverview 助手向用户提问的那张卡片：一句问题 + 一排可点的选项。
 *
 * ⚠ 选项是主路、打字是逃生口。单选时点一下就答完——八成的情况到此为止；
 * 多选与自由输入才多一步「确定」（AI_ASSISTANT_ASK_DESIGN §2）。
 *
 * ⚠ 「我自己说」回的是 `is_cancelled: true`，那是一条**正常回执**：回合据它
 * 继续往下走，输入框随即解禁。做成「打字即取消」的话，用户的新消息会与正在
 * 跑的回合抢同一条时间线，谁后到谁覆盖。
 *
 * ⚠ 答完就地收起，只留一行「已选择 …」。回放出来的历史里没有这张卡片——
 * 那一轮早结束了，点了没有人在等这个答案（`features/ai/replayLog.ts`）。
 */
import { computed, ref } from 'vue'
import type { AssistantAskAnswer } from '@dt/contracts'
import { DtButton, DtIcon, DtInput, DtTag } from '@dt/ui'

import type { AskEntry } from '@/features/ai/conversationLog'

const props = defineProps<{ ask: AskEntry }>()

const emit = defineEmits<{ answer: [answer: AssistantAskAnswer] }>()

const request = computed(() => props.ask.request)
const isAnswered = computed(() => props.ask.answer !== null)

/** 多选时已经点亮的那几项。单选不用它——点一下就答完了。 */
const picked = ref<string[]>([])
const draft = ref('')

/** 多选与自由输入要一颗「确定」；单选点一下即是答案。 */
const needsConfirm = computed(
  () => request.value.allow_multiple || request.value.allow_free_text,
)

const canConfirm = computed(
  () => picked.value.length > 0 || draft.value.trim() !== '',
)

function isPicked(value: string): boolean {
  return picked.value.includes(value)
}

function onOption(value: string): void {
  if (!request.value.allow_multiple) {
    emit('answer', { picked: [value], free_text: null, is_cancelled: false })
    return
  }
  picked.value = isPicked(value)
    ? picked.value.filter((one) => one !== value)
    : [...picked.value, value]
}

function confirm(): void {
  if (!canConfirm.value) return
  const text = draft.value.trim()
  emit('answer', {
    picked: [...picked.value],
    free_text: text === '' ? null : text,
    is_cancelled: false,
  })
}

/** 「我自己说」：正常回执，不是失败。 */
function cancel(): void {
  emit('answer', { picked: [], free_text: null, is_cancelled: true })
}

function labelOf(value: string): string {
  const one = request.value.options.find((option) => option.value === value)
  return one?.label ?? value
}

/** 收起之后留下的那一行。 */
const answeredText = computed(() => {
  const answer = props.ask.answer
  if (answer === null) return ''
  if (answer.is_cancelled) return '已选择自定义回复'
  const parts = answer.picked.map(labelOf)
  if (answer.free_text !== null && answer.free_text !== '') {
    parts.push(answer.free_text)
  }
  return `已选择 ${parts.join('、')}`
})

const freeTextLabel = computed(
  () => request.value.free_text_label ?? '或者自己写一句',
)
</script>

<template>
  <li class="ai-ask" :class="{ 'ai-ask--done': isAnswered }">
    <div v-if="!isAnswered" class="ai-ask__eyebrow">
      <DtIcon name="circle-question" :size="13" />
      <span>需要你确认</span>
      <DtTag v-if="request.allow_multiple" intent="info" size="sm">
        可多选
      </DtTag>
    </div>

    <p class="ai-ask__question">{{ request.question }}</p>

    <div v-if="isAnswered" class="ai-ask__receipt">
      <DtIcon name="check" :size="13" class="ai-ask__done-icon" />
      <p class="ai-ask__answer">{{ answeredText }}</p>
    </div>

    <template v-else>
      <ul
        class="ai-ask__options"
        :class="{ 'ai-ask__options--single': !request.allow_multiple }"
      >
        <li v-for="one in request.options" :key="one.value">
          <button
            type="button"
            class="ai-ask__option"
            :class="{ 'ai-ask__option--on': isPicked(one.value) }"
            :aria-pressed="
              request.allow_multiple ? isPicked(one.value) : undefined
            "
            @click="onOption(one.value)"
          >
            <span
              v-if="request.allow_multiple"
              class="ai-ask__check"
              aria-hidden="true"
            >
              <DtIcon v-if="isPicked(one.value)" name="check" :size="11" />
            </span>
            <span class="ai-ask__body">
              <span class="ai-ask__label">{{ one.label }}</span>
              <span v-if="one.hint" class="ai-ask__hint">{{ one.hint }}</span>
            </span>
            <DtIcon
              v-if="!request.allow_multiple"
              name="arrow-right"
              :size="13"
              class="ai-ask__arrow"
            />
          </button>
        </li>
      </ul>

      <DtInput
        v-if="request.allow_free_text"
        v-model="draft"
        class="ai-ask__free"
        size="sm"
        :placeholder="freeTextLabel"
        :aria-label="freeTextLabel"
        @enter="confirm"
      />

      <div class="ai-ask__acts">
        <DtButton
          v-if="needsConfirm"
          size="sm"
          :disabled="!canConfirm"
          @click="confirm"
        >
          确定
        </DtButton>
        <DtButton
          class="ai-ask__mine"
          variant="ghost"
          intent="neutral"
          size="sm"
          title="使用自定义回复，在输入框中填写内容"
          @click="cancel"
        >
          我自己说
        </DtButton>
      </div>
    </template>
  </li>
</template>

<style scoped lang="scss">
/* 助手在等人，所以这张卡带顶部微光与强调描边：一眼看出「轮到我了」。
   答完就褪成一条平静回执。 */
.ai-ask {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
  gap: 0.5625rem;
  padding: 0.75rem 0.875rem;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.55);
  border-radius: var(--radius-lg);
  background:
    linear-gradient(
      180deg,
      rgba(var(--accent-primary-rgb), 0.08),
      transparent 44%
    ),
    var(--surface-panel);
  box-shadow:
    0 0 0 3px rgba(var(--accent-primary-rgb), 0.12),
    inset 0 1px 0 var(--fx-sheen);
}

.ai-ask--done {
  gap: 0.25rem;
  padding: 0.5rem 0.75rem;
  border-color: var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  box-shadow: none;
}

.ai-ask__eyebrow {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  color: var(--accent-on-surface);
  font-size: var(--font-size-caption);
  font-weight: 600;
}

.ai-ask__question {
  margin: 0;
  color: var(--text-title);
  font-size: var(--font-size-body);
  font-weight: 500;
  line-height: 1.55;
}

.ai-ask--done .ai-ask__question {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 400;
}

.ai-ask__receipt {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.ai-ask__done-icon {
  flex: none;
  color: var(--state-success-on-surface);
}

.ai-ask__answer {
  margin: 0;
  color: var(--text-primary);
  font-size: var(--font-size-compact);
  font-weight: 500;
}

.ai-ask__options {
  display: flex;
  flex-direction: column;
  gap: 0.4375rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ai-ask__options--single {
  counter-reset: ask-option;
}

.ai-ask__option {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  padding: 0.5rem 0.6875rem;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  color: var(--text-primary);
  font: inherit;
  font-size: var(--font-size-compact);
  line-height: 1.45;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.16s ease,
    background 0.16s ease,
    transform 0.16s ease;
}

/* 单选通过 CSS 计数器绘出编号键帽，不污染按钮文本内容 */
.ai-ask__options--single .ai-ask__option::before {
  counter-increment: ask-option;
  content: counter(ask-option);
  display: grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  flex: none;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  font-weight: 600;
}

.ai-ask__options--single .ai-ask__option:hover::before {
  border-color: var(--accent-primary);
  color: var(--accent-on-surface);
}

.ai-ask__check {
  display: grid;
  place-items: center;
  width: 1.125rem;
  height: 1.125rem;
  flex: none;
  border: 1.5px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
  color: var(--text-on-emphasis);
}

.ai-ask__option--on .ai-ask__check {
  border-color: var(--accent-primary);
  background: var(--accent-primary);
}

.ai-ask__body {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 0.125rem;
}

.ai-ask__label {
  font-weight: 500;
}

.ai-ask__arrow {
  flex: none;
  color: var(--text-disabled);
  transition:
    transform 0.16s ease,
    color 0.16s ease;
}

.ai-ask__option:hover {
  border-color: var(--accent-primary);
  background: var(--surface-raised);
}

.ai-ask__option:hover .ai-ask__arrow {
  color: var(--accent-on-surface);
  transform: translateX(2px);
}

/* 多选点亮的那几项：底色换掉而不是只描边——只描边的话，与 hover 分不开 */
.ai-ask__option--on {
  border-color: var(--accent-primary);
  background: rgba(var(--accent-primary-rgb), 0.14);
}

.ai-ask__option:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}

.ai-ask__hint {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.ai-ask__acts {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.ai-ask__mine {
  margin-left: auto;
}

@media (prefers-reduced-motion: reduce) {
  .ai-ask__option,
  .ai-ask__arrow {
    transition: none;
  }

  .ai-ask__option:hover .ai-ask__arrow {
    transform: none;
  }
}
</style>
