<script setup lang="ts">
/**
 * @fileoverview 列选择器：从上游帧的列里勾几列。
 *
 * ⚠ 勾中的顺序**跟着台账的列序**，不按点击先后：按点击顺序存的话，同一份选择
 * 在两个人手里会存出两份不同的图，比对流水线时满屏都是无意义的差异。
 * ⚠ 列不出候选时要说清是**哪一种**空：还没选台账、台账真没有列、还是上游取数
 * 把列挑窄了。
 * ⚠ 勾着却已经不在候选里的列要**单独列出来**，不能直接不画：上游取数改窄之后
 * 那几列会从选择器里消失，而保存与运行仍被后端拦下——用户看得见的只有一句
 * 报错，界面上却找不到该动哪里。
 */
import { DtCheckbox, DtField, DtInput } from '@dt/ui'
import { computed, ref } from 'vue'

import ColumnPriorities from './ColumnPriorities.vue'

type LedgerColumn = { key: string; name: string }

const props = defineProps<{
  modelValue: readonly string[]
  columns: readonly LedgerColumn[]
  label: string
  hint: string
  /** 没有候选时要显示的那句人话。 */
  note: string
  isReadonly: boolean
  error?: string | undefined
  isRequired?: boolean | undefined
  isOrdered?: boolean | undefined
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()

/** 超过这么多列才给搜索框——三五列时它只是多占一行。 */
const SEARCH_FROM = 8

const keyword = ref('')
const draftColumn = ref('')

const picked = computed(() => new Set(props.modelValue))
const known = computed(() => new Set(props.columns.map((item) => item.key)))
/** 勾着、但上游已经不产出的那些列。 */
const strays = computed(() =>
  props.modelValue.filter((key) => !known.value.has(key)),
)
const matched = computed(() => {
  const needle = keyword.value.trim().toLowerCase()
  if (needle === '') return props.columns
  return props.columns.filter(
    (item) =>
      item.name.toLowerCase().includes(needle) ||
      item.key.toLowerCase().includes(needle),
  )
})
const priorities = computed(() =>
  props.modelValue.map((key) => ({
    key,
    name: props.columns.find((column) => column.key === key)?.name || key,
  })),
)

/** 按台账列序重排一份选择；候选之外的那几列排在最后，直到被显式取消。 */
function ordered(keys: ReadonlySet<string>): string[] {
  if (props.isOrdered) return [...keys]
  const inOrder = props.columns
    .filter((item) => keys.has(item.key))
    .map((item) => item.key)
  const extras = [...keys].filter((key) => !known.value.has(key))
  return [...inOrder, ...extras]
}

function addCustomColumn(): void {
  if (props.isReadonly) return
  const key = draftColumn.value.trim()
  if (key === '') return
  const next = new Set(picked.value)
  next.add(key)
  emit('update:modelValue', ordered(next))
  draftColumn.value = ''
}

function toggle(key: string, isOn: boolean): void {
  if (props.isReadonly) return
  const next = new Set(picked.value)
  if (isOn) next.add(key)
  else next.delete(key)
  emit('update:modelValue', ordered(next))
}

function pickAll(): void {
  if (props.isReadonly) return
  const selected = new Set([
    ...props.modelValue,
    ...matched.value.map((item) => item.key),
  ])
  emit('update:modelValue', ordered(selected))
}

/** 只丢掉上游没有的那几列，已勾的正常列原样留着。 */
function dropStrays(): void {
  if (props.isReadonly) return
  emit(
    'update:modelValue',
    props.modelValue.filter((key) => known.value.has(key)),
  )
}

function move(key: string, direction: number): void {
  if (props.isReadonly) return
  const order = [...props.modelValue]
  const index = order.indexOf(key)
  const other = order[index + direction]
  if (index < 0 || other === undefined) return
  order[index] = other
  order[index + direction] = key
  emit('update:modelValue', order)
}
</script>

<template>
  <DtField
    :label="props.label"
    :hint="props.hint"
    :error="props.error"
    :required="props.isRequired"
  >
    <p
      v-if="props.columns.length === 0 && strays.length === 0"
      class="dt-ml-cols__note"
    >
      {{ props.note }}
    </p>
    <template v-else>
      <div class="dt-ml-cols__bar">
        <DtInput
          v-if="props.columns.length >= SEARCH_FROM"
          v-model="keyword"
          type="search"
          size="sm"
          placeholder="搜列名"
          aria-label="搜列名"
        />
        <button
          type="button"
          class="dt-ml-cols__act"
          :disabled="props.isReadonly"
          @click="pickAll"
        >
          {{ keyword.trim() ? '全选筛选结果' : '全选' }}
        </button>
        <button
          type="button"
          class="dt-ml-cols__act"
          :disabled="props.isReadonly"
          @click="emit('update:modelValue', [])"
        >
          清空
        </button>
        <button
          v-if="strays.length > 0"
          type="button"
          class="dt-ml-cols__act dt-ml-cols__act--warn"
          :disabled="props.isReadonly"
          @click="dropStrays"
        >
          移除上游未提供的 {{ strays.length }} 列
        </button>
      </div>
      <div class="dt-ml-cols__list">
        <DtCheckbox
          v-for="column in matched"
          :key="column.key"
          :model-value="picked.has(column.key)"
          :label="column.name || column.key"
          :disabled="props.isReadonly"
          @update:model-value="toggle(column.key, $event)"
        />
        <DtCheckbox
          v-for="key in strays"
          :key="key"
          class="dt-ml-cols__stray"
          :model-value="true"
          :label="`${key}（上游未提供此列）`"
          :disabled="props.isReadonly"
          @update:model-value="toggle(key, $event)"
        />
      </div>
      <ColumnPriorities
        v-if="props.isOrdered && priorities.length"
        :items="priorities"
        :is-readonly="props.isReadonly"
        @move="move"
      />
      <p class="dt-ml-cols__note">已选 {{ props.modelValue.length }} 列</p>
    </template>
    <div v-if="!props.isReadonly" class="dt-ml-cols__custom">
      <DtInput
        v-model="draftColumn"
        size="sm"
        placeholder="手动添加派生列名"
        aria-label="手动添加列名"
        @keydown.enter.prevent="addCustomColumn"
      />
      <button
        type="button"
        class="dt-ml-cols__act"
        aria-label="添加列名"
        :disabled="draftColumn.trim() === ''"
        @click="addCustomColumn"
      >
        添加
      </button>
    </div>
  </DtField>
</template>

<style scoped lang="scss">
.dt-ml-cols {
  &__bar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    margin-bottom: 0.25rem;
  }

  &__act {
    height: var(--ctl-h-sm);
    padding: 0 0.5rem;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-base);
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    cursor: pointer;

    &:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    &--warn {
      border-color: var(--state-warning);
      color: var(--state-warning-on-surface);
    }
  }

  &__list {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    max-height: 12rem;
    overflow-y: auto;
  }

  &__stray {
    color: var(--state-warning-on-surface);
  }

  &__note {
    margin: 0.25rem 0 0;
    color: var(--text-disabled);
    font-size: var(--ctl-hint-fs-sm);
  }

  &__custom {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    margin-top: 0.375rem;

    > :first-child {
      flex: 1;
      min-width: 0;
    }
  }
}
</style>
