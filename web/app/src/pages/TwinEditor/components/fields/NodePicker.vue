<script setup lang="ts">
/**
 * @fileoverview 名字清单编辑：选择节点、也允许手填，逐条可删。
 * 部件的模型节点与模型动画的 clip 共用这一件——两者都是「本包看不见的外部名字」。
 *
 * ⚠ 候选里没有的名字必须标出来：模型换了或节点改了名，配置里那一条就静默地
 * 什么都不再命中，界面上不说的话，用户看到的只是「配了但没反应」。
 * ⚠ 候选为空不等于「都不存在」，那是「还不知道」（模型没加载），此时不判定缺失。
 */
import type { DtSelectOption } from '@dt/contracts'
import {
  DtButton,
  DtEmpty,
  DtIcon,
  DtInput,
  DtSelect,
  DtIconButton,
} from '@dt/ui'
import { computed, ref } from 'vue'

const props = defineProps<{
  modelValue: readonly string[]
  /** 候选名单；空数组 = 拿不到候选，只能手填。 */
  candidates: readonly string[]
  itemName?: string
  /** 手填输入框的占位。 */
  placeholder?: string
  /** 候选为空时的说明。 */
  emptyHint?: string
}>()

const emit = defineEmits<{ 'update:modelValue': [string[]] }>()

const draft = ref('')

// ⚠ 缺省值走 computed 不走 withDefaults：exactOptionalPropertyTypes 下
//   withDefaults 出来的仍是 `string | undefined`，往下传会在每个调用点报错
const noun = computed(() => props.itemName ?? '节点')
const inputPlaceholder = computed(
  () => props.placeholder ?? `输入${noun.value}名称`,
)
const emptyText = computed(() => props.emptyHint ?? '')

const candidateSet = computed(() => new Set(props.candidates))
const chosenSet = computed(() => new Set(props.modelValue))

/** 候选里还没被挑走的，供下拉选。 */
const options = computed(() =>
  props.candidates
    .filter((name) => !chosenSet.value.has(name))
    .map((name) => ({ value: name, label: name })),
)

/** 这个名字在候选里找不到。 */
function isMissing(name: string): boolean {
  return props.candidates.length > 0 && !candidateSet.value.has(name)
}

const hasMissing = computed(() => props.modelValue.some(isMissing))

/** 追加一个名字；空串与重复都不追加。 */
function add(name: string): void {
  const trimmed = name.trim()
  if (trimmed === '' || chosenSet.value.has(trimmed)) return
  emit('update:modelValue', [...props.modelValue, trimmed])
}

function addAll(options: readonly DtSelectOption[]): void {
  const names = options
    .filter((option) => option.disabled !== true)
    .map((option) => option.value)
  const next = [...new Set([...props.modelValue, ...names])]
  if (next.length !== props.modelValue.length) emit('update:modelValue', next)
}

function addDraft(): void {
  add(draft.value)
  draft.value = ''
}

function remove(name: string): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((item) => item !== name),
  )
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs text-text-secondary" aria-live="polite"
        >已选 {{ modelValue.length }} 项</span
      >
      <DtIconButton
        size="sm"
        variant="ghost"
        :disabled="modelValue.length === 0"
        intent="neutral"
        icon="close"
        label="清空已选"
        @click="emit('update:modelValue', [])"
      />
    </div>
    <ul
      v-if="modelValue.length > 0"
      :aria-label="`已选${noun}名称`"
      class="flex max-h-56 flex-col gap-1 overflow-y-auto overscroll-contain pr-1"
    >
      <li
        v-for="name in modelValue"
        :key="name"
        class="flex min-w-0 items-center gap-1.5 rounded-sm border border-border-subtle px-2 py-1"
      >
        <DtIcon
          v-if="isMissing(name)"
          name="alert-triangle"
          :size="13"
          class="shrink-0 text-state-warning"
        />
        <span
          class="min-w-0 flex-1 truncate text-xs"
          :class="isMissing(name) ? 'text-state-warning' : 'text-text-primary'"
          :title="name"
        >
          {{ name }}
        </span>
        <DtButton
          variant="ghost"
          size="sm"
          icon="close"
          :aria-label="`移除 ${name}`"
          @click="remove(name)"
        />
      </li>
    </ul>
    <DtEmpty v-else size="inline" :title="`尚未选择${noun}`" />

    <p v-if="hasMissing" class="text-xs text-state-warning">
      黄色标记表示当前模型中不存在的{{ noun }}，请核对名称。
    </p>

    <DtSelect
      v-if="options.length > 0"
      model-value=""
      :options="options"
      :display="{
        placeholder: `选择${noun}（支持多选）…`,
        searchable: true,
        closeOnSelect: false,
      }"
      :aria-label="`选择${noun}`"
      size="sm"
      @update:model-value="add"
    >
      <template #menu-actions="{ options: matchedOptions, query }">
        <DtButton
          size="sm"
          variant="soft"
          block
          :disabled="matchedOptions.length === 0"
          @click="addAll(matchedOptions)"
        >
          {{ query.trim() ? '全选搜索结果' : '全选全部候选' }}（{{
            matchedOptions.length
          }}）
        </DtButton>
      </template>
    </DtSelect>
    <p
      v-else-if="candidates.length === 0 && emptyText !== ''"
      class="text-xs text-text-disabled"
    >
      {{ emptyText }}
    </p>

    <div class="flex min-w-0 items-center gap-1.5">
      <DtInput
        v-model="draft"
        :placeholder="inputPlaceholder"
        :aria-label="`输入${noun}名称`"
        size="sm"
        class="min-w-0 flex-1"
        @enter="addDraft"
      />
      <DtButton
        variant="soft"
        size="sm"
        icon="plus"
        :aria-label="`添加${noun}名称`"
        @click="addDraft"
      />
    </div>

    <slot name="actions" />
  </div>
</template>
