<script setup lang="ts">
/** @fileoverview 项目自定义主题的新建、编辑与删除界面。 */

import { computed, ref } from 'vue'
import { DtButton, DtColorInput, DtInput, DtSelect, DtIconButton } from '@dt/ui'
import type { DtSelectOption, ProjectThemePayload } from '@dt/contracts'

import type {
  ProjectThemeCreateInput,
  ProjectThemePatchInput,
} from '@/api/projectThemes'
import type { ThemeWriteDone } from '../scripts/useProjectThemes'
import {
  MODE_OPTIONS,
  THEME_COLOR_FIELDS,
  buildTokens,
  readColors,
  themeAccent,
} from '../scripts/themeFields'

const props = withDefaults(
  defineProps<{
    themes: readonly ProjectThemePayload[]
    busy?: boolean
  }>(),
  { busy: false },
)

const emit = defineEmits<{
  create: [input: ProjectThemeCreateInput, done: ThemeWriteDone]
  update: [themeId: string, patch: ProjectThemePatchInput, done: ThemeWriteDone]
  delete: [theme: ProjectThemePayload]
}>()

const editingId = ref<string | null>(null)
const draftName = ref('')
const draftMode = ref('dark')
const draftColors = ref<Record<string, string>>({})

const modeOptions = computed<readonly DtSelectOption[]>(() => MODE_OPTIONS)

/** 打开新建主题表单。 */
function startCreate(): void {
  editingId.value = ''
  draftName.value = ''
  draftMode.value = 'dark'
  draftColors.value = readColors(undefined)
}

/**
 * 打开指定主题的编辑表单。
 * @param theme 待编辑的主题
 */
function startEdit(theme: ProjectThemePayload): void {
  editingId.value = theme.id
  draftName.value = theme.name
  draftMode.value = theme.mode
  draftColors.value = readColors(theme.tokens)
}

/**
 * 更新草稿中指定颜色项的值。
 * @param path 颜色项路径
 * @param value 目标颜色值
 */
function onColor(path: string, value: string): void {
  draftColors.value = { ...draftColors.value, [path]: value }
}

/** 提交新建或编辑后的主题配置。 */
function submit(): void {
  const name = draftName.value.trim()
  const editing = editingId.value
  if (name === '' || editing === null) return
  const mode = draftMode.value === 'light' ? 'light' : 'dark'
  const tokens = buildTokens(draftColors.value)
  /**
   * 处理主题保存结果并在成功时收起表单。
   * @param ok 是否保存成功
   */
  const done: ThemeWriteDone = (ok) => {
    if (ok && editingId.value === editing) editingId.value = null
  }
  if (editing === '') emit('create', { name, mode, tokens }, done)
  else emit('update', editing, { name, mode, tokens }, done)
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-center justify-between">
      <p class="text-xs text-text-secondary">
        自定义主题 {{ props.themes.length }}
      </p>
      <DtIconButton
        variant="ghost"
        size="sm"
        :disabled="busy"
        intent="primary"
        icon="plus"
        label="新建主题"
        @click="startCreate"
      />
    </div>

    <div v-if="editingId !== null" class="dt-theme-edit">
      <div class="flex gap-2">
        <DtInput
          v-model="draftName"
          class="flex-1"
          aria-label="主题名称"
          placeholder="主题名称"
        />
        <DtSelect
          v-model="draftMode"
          class="w-28"
          aria-label="明暗档"
          :options="modeOptions"
        />
      </div>
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <DtColorInput
          v-for="field in THEME_COLOR_FIELDS"
          :key="field.path"
          :model-value="draftColors[field.path] ?? field.fallback"
          :label="field.label"
          :allow-text="false"
          size="sm"
          @update:model-value="onColor(field.path, $event)"
        />
      </div>
      <div class="flex justify-end gap-2">
        <DtButton variant="ghost" size="sm" @click="editingId = null">
          取消
        </DtButton>
        <DtButton
          size="sm"
          icon="save"
          :loading="busy ?? false"
          :disabled="draftName.trim() === ''"
          @click="submit"
        >
          {{ editingId === '' ? '创建' : '保存' }}
        </DtButton>
      </div>
    </div>

    <p v-if="themes.length === 0" class="text-2xs text-text-disabled">
      暂无自定义主题。创建后可在项目内的大屏中使用。
    </p>

    <div v-for="theme in themes" :key="theme.id" class="dt-theme-row">
      <span
        class="dt-theme-row__dot"
        :style="{ background: themeAccent(theme.tokens) }"
      />
      <span class="dt-theme-row__name">{{ theme.name }}</span>
      <span class="text-2xs text-text-disabled">{{ theme.mode }}</span>
      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="pencil"
        aria-label="编辑主题"
        :disabled="busy"
        @click="startEdit(theme)"
      />
      <DtButton
        variant="ghost"
        intent="danger"
        size="sm"
        icon="trash"
        aria-label="删除主题"
        :disabled="busy"
        @click="emit('delete', theme)"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-theme-edit {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}

.dt-theme-row {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 8px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);

  &__dot {
    width: 20px;
    height: 20px;
    border: 1px solid var(--border-default);
    border-radius: 50%;
  }

  &__name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    font-size: 13px;
    color: var(--text-primary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
