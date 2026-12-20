<script setup lang="ts">
/** @fileoverview 分段条件公式编辑器，支持分支增删、排序、文本编辑与片段插入。 */
import { computed, nextTick, ref, watch } from 'vue'
import { DtButton, DtTextarea } from '@dt/ui'

import { toCards, type FieldId } from '../scripts/branchCards'
import {
  spliceText,
  type BranchArm,
  type BranchDraft,
} from '../scripts/formulaText'

const props = defineProps<{ draft: BranchDraft }>()

const emit = defineEmits<{ change: [next: BranchDraft] }>()

/** 文本框宿主组件实例接口。 */
interface TextareaHost {
  textareaEl?: HTMLTextAreaElement | null
}

const hosts = new Map<FieldId, TextareaHost>()
const active = ref<{ id: FieldId; start: number; end: number } | null>(null)

const cards = computed(() => toCards(props.draft))

/**
 * 注册或移除指定输入框对应的组件实例。
 * @param id 输入格标识
 * @param instance 组件实例引用
 */
function bind(id: FieldId, instance: unknown): void {
  if (instance !== null && typeof instance === 'object') {
    hosts.set(id, instance)
    return
  }
  hosts.delete(id)
}

/**
 * 获取指定输入格对应的原生文本框元素。
 * @param id 输入格标识
 */
function elementOf(id: FieldId): HTMLTextAreaElement | null {
  return hosts.get(id)?.textareaEl ?? null
}

/**
 * 记录指定输入格当前的光标选区。
 * @param id 输入格标识
 */
function syncSelection(id: FieldId): void {
  const element = elementOf(id)
  if (element === null) return
  active.value = {
    id,
    start: element.selectionStart,
    end: element.selectionEnd,
  }
}

/**
 * 读取指定输入格的当前文本。
 * @param id 输入格标识
 */
function fieldOf(id: FieldId): string {
  if (id === 'else') return props.draft.otherwise
  const [index, which] = id.split('.')
  const arm = props.draft.arms[Number(index)]
  if (arm === undefined) return ''
  return which === 'cond' ? arm.cond : arm.value
}

const selection = computed(() => {
  const at = active.value
  if (at === null || at.start === at.end) return ''
  return fieldOf(at.id).slice(at.start, at.end)
})

/**
 * 向父组件派发更新后的分支草稿。
 * @param arms 分支列表
 * @param otherwise 兜底分支表达式
 */
function emitDraft(arms: BranchArm[], otherwise: string): void {
  emit('change', { arms, otherwise, form: props.draft.form })
}

/**
 * 更新指定输入格的文本并派发草稿变更。
 * @param id 输入格标识
 * @param text 新文本内容
 */
function writeField(id: FieldId, text: string): void {
  if (id === 'else') {
    emitDraft(props.draft.arms, text)
    return
  }
  const [index, which] = id.split('.')
  const at = Number(index)
  if (props.draft.arms[at] === undefined) return
  const next = props.draft.arms.map((arm, one) =>
    one === at
      ? { ...arm, ...(which === 'cond' ? { cond: text } : { value: text }) }
      : arm,
  )
  emitDraft(next, props.draft.otherwise)
}

/**
 * 判断指定输入格在当前草稿中是否有效。
 * @param id 输入格标识
 */
function exists(id: FieldId): boolean {
  return (
    id === 'else' || props.draft.arms[Number(id.split('.')[0])] !== undefined
  )
}

/**
 * 将片段插入当前聚焦或默认的输入格并恢复选区。
 * @param snippet 要插入的片段文本
 * @param caret 光标相对片段起点的偏移
 */
async function insert(snippet: string, caret: number): Promise<void> {
  const fallback = {
    id: props.draft.arms.length > 0 ? '0.cond' : 'else',
    start: 0,
    end: 0,
  }
  const current = active.value
  const at = current !== null && exists(current.id) ? current : fallback
  const next = spliceText(fieldOf(at.id), at.start, at.end, snippet, caret)
  writeField(at.id, next.text)
  active.value = { id: at.id, start: next.start, end: next.end }
  await nextTick()
  const element = elementOf(at.id)
  if (element === null) return
  element.focus()
  element.setSelectionRange(next.start, next.end)
}

defineExpose({ insert, selection })

/**
 * 按分支索引映射更新当前聚焦格标识。
 * @param moved 旧索引到新索引的映射函数
 */
function remap(moved: (at: number) => number | null): void {
  const current = active.value
  if (current === null || current.id === 'else') return
  const [index, which] = current.id.split('.')
  const to = moved(Number(index))
  active.value = to === null ? null : { ...current, id: `${to}.${which}` }
}

let refocusPending = false

watch(
  () => props.draft,
  () => {
    if (!refocusPending) return
    refocusPending = false
    const current = active.value
    const element = current === null ? null : elementOf(current.id)
    if (current === null || element === null) return
    element.focus()
    element.setSelectionRange(current.start, current.end)
  },
  { flush: 'post' },
)

/** 在分支末尾新增一个空白条件分支。 */
function addArm(): void {
  emitDraft(
    [...props.draft.arms, { cond: '', value: '' }],
    props.draft.otherwise,
  )
}

/**
 * 删除指定序号的分支并保持焦点同步。
 * @param at 待删除分支索引
 */
function removeArm(at: number): void {
  remap((one) => (one === at ? null : one > at ? one - 1 : one))
  refocusPending = true
  emitDraft(
    props.draft.arms.filter((_, one) => one !== at),
    props.draft.otherwise,
  )
}

/**
 * 上移或下移指定分支并保持焦点同步。
 * @param at 待移动分支索引
 * @param delta 移动方向（-1 上移，1 下移）
 */
function moveArm(at: number, delta: -1 | 1): void {
  const to = at + delta
  const moving = props.draft.arms[at]
  if (moving === undefined || to < 0 || to >= props.draft.arms.length) return
  remap((one) => (one === at ? to : one === to ? at : one))
  refocusPending = true
  const next = [...props.draft.arms]
  next.splice(at, 1)
  next.splice(to, 0, moving)
  emitDraft(next, props.draft.otherwise)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <template v-for="card in cards" :key="card.key">
      <DtButton
        v-if="card.isElse"
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="plus"
        class="self-start"
        @click="addArm"
      >
        加一个分支
      </DtButton>

      <div
        class="fb-arm flex flex-col gap-1 p-2"
        :class="{ 'fb-arm--else': card.isElse }"
      >
        <div class="flex items-center gap-1">
          <span class="fb-head">
            {{ card.isElse ? '否则' : `分支 ${card.at + 1}` }}
          </span>
          <span class="flex-1"></span>
          <DtButton
            v-if="!card.isElse"
            variant="ghost"
            intent="neutral"
            size="sm"
            icon="chevron-up"
            :disabled="card.at === 0"
            :aria-label="`第 ${card.at + 1} 档上移`"
            @click="moveArm(card.at, -1)"
          />
          <DtButton
            v-if="!card.isElse"
            variant="ghost"
            intent="neutral"
            size="sm"
            icon="chevron-down"
            :disabled="card.at === cards.length - 2"
            :aria-label="`第 ${card.at + 1} 档下移`"
            @click="moveArm(card.at, 1)"
          />
          <DtButton
            v-if="!card.isElse"
            variant="ghost"
            intent="danger"
            size="sm"
            icon="trash"
            :aria-label="`删除第 ${card.at + 1} 档`"
            @click="removeArm(card.at)"
          />
        </div>

        <div
          v-for="field in card.fields"
          :key="field.id"
          class="fb-field flex items-start gap-2"
        >
          <span class="fb-tag">{{ field.tag }}</span>
          <DtTextarea
            :ref="(instance) => bind(field.id, instance)"
            :model-value="field.text"
            :rows="1"
            size="sm"
            mono
            autosize
            spellcheck="false"
            :aria-label="field.label"
            :placeholder="field.placeholder"
            @update:model-value="writeField(field.id, $event)"
            @click="syncSelection(field.id)"
            @keyup="syncSelection(field.id)"
            @select="syncSelection(field.id)"
            @focus="syncSelection(field.id)"
          />
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss">
.fb-head {
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

.fb-tag {
  padding-top: 6px;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  white-space: nowrap;
}

.fb-arm {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
}

.fb-arm--else {
  background: var(--surface-sunken);
}

.fb-field > :last-child {
  min-width: 0;
  flex: 1;
}
</style>
