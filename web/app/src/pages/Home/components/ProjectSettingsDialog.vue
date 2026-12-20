<script setup lang="ts">
/** @fileoverview 项目设置弹窗，管理常规信息、品牌配置、主题及删除入口。 */

import { computed, ref, watch } from 'vue'
import {
  DtButton,
  DtInput,
  DtModal,
  DtNotice,
  DtSegmented,
  DtSelect,
  DtTextarea,
} from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'
import { listThemes } from '@dt/tokens'
import type {
  DtSegmentedOption,
  DtSelectOption,
  ProjectThemePayload,
} from '@dt/contracts'

import type { ProjectSummary } from '@/api/dashboardWire'
import type {
  ProjectThemeCreateInput,
  ProjectThemePatchInput,
} from '@/api/projectThemes'
import CustomThemeManager from './CustomThemeManager.vue'
import type { ThemeWriteDone } from '../scripts/useProjectThemes'
import { readText } from '../scripts/themeFields'
import type { ProjectSettingsPayload } from '../scripts/payloads'

const props = withDefaults(
  defineProps<{
    open: boolean
    project: ProjectSummary | null
    canUpdate: boolean
    canDelete: boolean
    canManageTheme: boolean
    customThemes: readonly ProjectThemePayload[]
    loading?: boolean
    themeBusy?: boolean
  }>(),
  { loading: false, themeBusy: false },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  save: [payload: ProjectSettingsPayload]
  'request-delete': []
  'create-theme': [input: ProjectThemeCreateInput, done: ThemeWriteDone]
  'update-theme': [
    themeId: string,
    patch: ProjectThemePatchInput,
    done: ThemeWriteDone,
  ]
  'delete-theme': [theme: ProjectThemePayload]
}>()

// 设置分组页签
const TABS: readonly DtSegmentedOption[] = [
  { value: 'general', label: '常规', icon: 'settings' },
  { value: 'brand', label: '品牌', icon: 'sparkles' },
  { value: 'theme', label: '主题', icon: 'palette' },
]

const BASE_KEY = '__base' // 默认主题字段键名

const tab = ref('general')
const name = ref('')
const description = ref('')
const productName = ref('')
const logoUrl = ref('')
const footerNote = ref('')
const themeBase = ref('')

const { isDirty } = useFormDirty(
  [name, description, productName, logoUrl, footerNote, themeBase],
  () => props.open,
)

const themeOptions = computed<DtSelectOption[]>(() => [
  { value: '', label: '内置默认' },
  ...listThemes().map((theme) => ({ value: theme.id, label: theme.name })),
  ...props.customThemes.map((theme) => ({
    value: theme.id,
    label: `${theme.name}（${theme.mode}）`,
  })),
])

const canSubmit = computed(
  () => props.canUpdate && !props.loading && name.value.trim() !== '',
)

watch(
  () => [props.open, props.project?.id] as const,
  ([open]) => {
    const project = props.project
    if (!open || project === null) return
    tab.value = 'general'
    name.value = project.name
    description.value = project.description ?? ''
    productName.value = readText(project.brandJson, 'productName')
    logoUrl.value = readText(project.brandJson, 'logoUrl')
    footerNote.value = readText(project.brandJson, 'footerNote')
    themeBase.value = readText(project.themeJson, BASE_KEY)
  },
  { immediate: true },
)

/**
 * 转发创建自定义主题请求。
 * @param input 主题创建参数
 * @param done 保存结果回调
 */
function onThemeCreate(
  input: ProjectThemeCreateInput,
  done: ThemeWriteDone,
): void {
  emit('create-theme', input, done)
}

/**
 * 转发更新自定义主题请求。
 * @param themeId 目标主题标识
 * @param patch 主题更新字段
 * @param done 保存结果回调
 */
function onThemeUpdate(
  themeId: string,
  patch: ProjectThemePatchInput,
  done: ThemeWriteDone,
): void {
  emit('update-theme', themeId, patch, done)
}

/** 提交项目常规、品牌与默认主题设置。 */
function save(): void {
  if (!canSubmit.value) return
  const brandJson: Record<string, unknown> = {}
  if (productName.value.trim() !== '') {
    brandJson.productName = productName.value.trim()
  }
  if (logoUrl.value.trim() !== '') brandJson.logoUrl = logoUrl.value.trim()
  if (footerNote.value.trim() !== '') {
    brandJson.footerNote = footerNote.value.trim()
  }
  emit('save', {
    name: name.value.trim(),
    description: description.value.trim(),
    themeJson: themeBase.value === '' ? {} : { [BASE_KEY]: themeBase.value },
    brandJson,
  })
}
</script>

<template>
  <DtModal
    :model-value="open"
    :dirty="isDirty"
    title="项目设置"
    :description="project?.name"
    width="46rem"
    :close-on-backdrop="!loading"
    @update:model-value="
      (nextOpen) => {
        if (!loading) emit('update:open', nextOpen)
      }
    "
  >
    <div class="flex flex-col gap-4">
      <DtSegmented
        :model-value="tab"
        :options="TABS"
        variant="tabs"
        aria-label="设置分组"
        @update:model-value="tab = $event"
      />

      <div v-show="tab === 'general'" class="flex flex-col gap-4">
        <DtInput
          v-model="name"
          label="项目名称"
          required
          :disabled="!canUpdate"
        />
        <DtTextarea
          v-model="description"
          label="描述"
          rows="3"
          :disabled="!canUpdate"
        />
        <div v-if="canDelete" class="dt-danger">
          <div class="dt-danger__text">
            <p class="dt-danger__title">删除项目</p>
            <p class="text-2xs text-text-disabled">
              删除项目将同时删除项目内的全部大屏，此操作不可撤销。
            </p>
          </div>
          <DtButton
            variant="outline"
            intent="danger"
            size="sm"
            icon="trash"
            @click="emit('request-delete')"
          >
            删除项目
          </DtButton>
        </div>
      </div>

      <div v-show="tab === 'brand'" class="flex flex-col gap-4">
        <DtNotice icon="circle-question">
          留空的项继承平台默认品牌，不会被改成空。
        </DtNotice>
        <DtInput
          v-model="productName"
          label="产品名称"
          placeholder="显示在大屏标题上"
          :disabled="!canUpdate"
        />
        <DtInput
          v-model="logoUrl"
          label="Logo 地址"
          placeholder="图片 URL"
          :disabled="!canUpdate"
        />
        <DtInput
          v-model="footerNote"
          label="底部署名"
          placeholder="如：数字孪生中心"
          :disabled="!canUpdate"
        />
      </div>

      <div v-show="tab === 'theme'" class="flex flex-col gap-4">
        <DtSelect
          v-model="themeBase"
          label="项目默认主题"
          hint="单张大屏默认跟随系统，也可在大屏编辑器中单独设置。"
          :options="themeOptions"
          :disabled="!canUpdate"
        />
        <CustomThemeManager
          v-if="canManageTheme"
          :themes="customThemes"
          :busy="themeBusy ?? false"
          @create="onThemeCreate"
          @update="onThemeUpdate"
          @delete="emit('delete-theme', $event)"
        />
      </div>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        :disabled="loading"
        @click="
          () => {
            if (!loading) emit('update:open', false)
          }
        "
      >
        关闭
      </DtButton>
      <DtButton
        v-if="canUpdate"
        icon="save"
        :loading="loading ?? false"
        :disabled="!canSubmit"
        @click="save"
      >
        保存设置
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-danger {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 12px;
  border: 1px solid var(--state-danger);
  border-radius: var(--radius-md);

  &__text {
    min-width: 0;
  }

  &__title {
    margin: 0;
    font-size: 13px;
    color: var(--state-danger-on-surface);
  }
}
</style>
