<script setup lang="ts">
/** @fileoverview 公式编辑器，提供文本与分段编辑、实时校验、读法展示、工具箱及试算。 */
import { computed, onMounted, ref, watch } from 'vue'
import { DtButton, DtNotice, DtSegmented, DtTextarea } from '@dt/ui'

import FormulaBranchEditor from './FormulaBranchEditor.vue'
import FormulaReadback from './FormulaReadback.vue'
import FormulaToolbox from './FormulaToolbox.vue'
import FormulaTrial from './FormulaTrial.vue'
import {
  composeBranches,
  referencedKeys,
  splitBranches,
  type BranchDraft,
  type InsertPayload,
} from '../scripts/formulaText'
import { useTextInsertion } from '@/features/dataset-formula/useTextInsertion'
import { useFormulaCatalog } from '../scripts/useFormulaCatalog'
import { useFormulaValidation } from '../scripts/useFormulaValidation'

// 编辑方式切换选项
const FACES = [
  { value: 'text', label: '文本' },
  { value: 'branch', label: '分段' },
]

const props = defineProps<{
  tableId: string
  columnKey: string
  unit: string
}>()

const emit = defineEmits<{ validity: [ok: boolean] }>()

const formula = defineModel<string>('formula', { required: true })

const {
  catalog,
  failure: catalogFailure,
  load,
} = useFormulaCatalog(() => props.tableId)
const {
  status,
  error: checkError,
  failure: checkFailure,
  notation,
  readback,
  deps,
  isFresh,
  retest,
} = useFormulaValidation({
  tableId: () => props.tableId,
  columnKey: () => props.columnKey,
})

const area = ref<{ textareaEl?: HTMLTextAreaElement | null } | null>(null)
const branchFace = ref<InstanceType<typeof FormulaBranchEditor> | null>(null)
const face = ref('text')
const draft = ref<BranchDraft>({ arms: [], otherwise: '', form: 'IF' })

const text = useTextInsertion(() => area.value?.textareaEl ?? null)

const used = computed(() => referencedKeys(formula.value))
const isOk = computed(() => status.value === 'ok' && isFresh(formula.value))
const activeSelection = computed(() =>
  face.value === 'branch'
    ? (branchFace.value?.selection ?? '')
    : text.selected(formula.value),
)
const sameRow = computed(() => deps.value?.same_row ?? [])

/**
 * 更新公式文本并同步选区状态。
 * @param next 新的公式文本
 */
function onInput(next: string): void {
  formula.value = next
  text.sync()
}

/**
 * 将工具箱提供的片段插入当前激活的编辑面。
 * @param payload 待插入片段与光标偏移
 */
async function onInsert(payload: InsertPayload): Promise<void> {
  if (face.value === 'branch') {
    await branchFace.value?.insert(payload.snippet, payload.caret)
    return
  }
  await text.insert(formula.value, payload, (next) => {
    formula.value = next
  })
}

/** 切换至分段编辑面并初始化分支草稿。 */
function toBranchFace(): void {
  const split = splitBranches(formula.value)
  draft.value = split ?? {
    arms: [{ cond: '', value: '' }],
    otherwise: formula.value.trim(),
    form: 'IF',
  }
  face.value = 'branch'
}

/** 切换回文本编辑面并将光标移至末尾。 */
function toTextFace(): void {
  text.moveToEnd(formula.value.length)
  face.value = 'text'
}

/**
 * 处理编辑方式切换。
 * @param next 目标编辑方式标识
 */
function onFace(next: string): void {
  if (next === 'branch') toBranchFace()
  else toTextFace()
}

/**
 * 根据分段草稿更新公式文本，无分支时退回文本编辑面。
 * @param next 更新后的分支草稿
 */
function onBranchChange(next: BranchDraft): void {
  draft.value = next
  if (next.arms.length === 0) {
    formula.value = next.otherwise
    text.moveToEnd(next.otherwise.length)
    face.value = 'text'
    return
  }
  formula.value = composeBranches(next)
}

/** 清空公式内容并恢复文本编辑面。 */
function clearAll(): void {
  formula.value = ''
  text.moveToEnd(0)
  face.value = 'text'
}

watch(formula, (next) => retest(next))

watch(
  () => [status.value, isFresh(formula.value)] as const,
  ([state, fresh]) =>
    emit('validity', state === 'unavailable' || (state === 'ok' && fresh)),
  { immediate: true },
)

onMounted(() => {
  void load()
  retest(formula.value)
})
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <div class="flex items-center gap-2">
      <span class="text-2xs text-text-disabled">公式</span>
      <span class="flex-1"></span>
      <DtSegmented
        :model-value="face"
        :options="FACES"
        size="sm"
        aria-label="编辑方式"
        @update:model-value="onFace"
      />
      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="trash"
        :disabled="formula === ''"
        aria-label="清空公式"
        @click="clearAll"
      />
    </div>

    <DtTextarea
      v-if="face === 'text'"
      ref="area"
      class="fe-source"
      :model-value="formula"
      :rows="3"
      size="sm"
      mono
      autosize
      spellcheck="false"
      aria-label="公式"
      placeholder="如：({进水量} - {出水量}) / 3600 —— 本表的列写 {列标识}，其他表写 {表标识.列标识}"
      @update:model-value="onInput"
      @click="text.sync()"
      @keyup="text.sync()"
      @select="text.sync()"
    />

    <template v-else>
      <FormulaBranchEditor
        ref="branchFace"
        :draft="draft"
        @change="onBranchChange"
      />
      <p class="fe-composed">{{ formula }}</p>
    </template>

    <FormulaReadback
      :source="formula"
      :status="status"
      :error="checkError"
      :failure="checkFailure"
      :notation="notation"
      :readback="readback"
      :is-fresh="isOk"
    />

    <DtNotice v-if="catalogFailure" intent="warning" icon="alert-triangle">
      函数目录加载失败（{{
        catalogFailure
      }}），快速插入暂不可用。仍可手动输入公式，保存时由服务端校验。
    </DtNotice>
    <FormulaToolbox
      v-else
      :catalog="catalog"
      :used="used"
      :selection="activeSelection"
      @insert="onInsert"
    />

    <FormulaTrial
      :table-id="props.tableId"
      :column-key="props.columnKey"
      :formula="formula"
      :same-row="sameRow"
      :columns="catalog?.columns ?? []"
      :ready="isOk"
      :unit="props.unit"
    />
  </div>
</template>

<style scoped lang="scss">
.fe-source :deep(textarea.dt-textarea__el) {
  max-height: min(12rem, 22vh);
  overflow-y: auto;
}

.fe-composed {
  overflow-x: auto;
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  padding: 4px 8px;
  color: var(--text-disabled);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  white-space: pre;
}
</style>
