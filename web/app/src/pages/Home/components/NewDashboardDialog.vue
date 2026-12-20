<script setup lang="ts">
/** @fileoverview 新建大屏弹窗，支持空白画布、三列驾驶舱、复制大屏与模板创建。 */

import { computed, ref, watch } from 'vue'
import {
  DtHelpTip,
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtNumberInput,
  DtSegmented,
  DtSelect,
} from '@dt/ui'
import { useFormDirty } from '@/composables/useFormDirty'
import type {
  DashboardTemplateSummary,
  DtSegmentedOption,
  DtSelectOption,
} from '@dt/contracts'

import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import InteractionNodeMapping from './InteractionNodeMapping.vue'
import { useInteractionMapping } from '../scripts/useInteractionMapping'
import { useTemplatePackage } from '../scripts/useTemplatePackage'
import TemplateGallery from './TemplateGallery.vue'
import {
  CUSTOM_PRESET_ID,
  DEFAULT_DESIGN_HEIGHT,
  DEFAULT_DESIGN_WIDTH,
  DESIGN_SIZE_RANGE,
  RATIO_PRESET_OPTIONS,
  clampDesignSize,
  findPreset,
  presetIdFor,
} from '../scripts/ratioPresets'
import type { NewDashboardPayload } from '../scripts/payloads'

const props = withDefaults(
  defineProps<{
    open: boolean
    projects: readonly ProjectSummary[]
    currentProjectId: string | null
    dashboardsByProject: Record<string, DashboardSummary[]>
    /** 预选的起始模板。 */
    presetTemplate?: { id: string; name: string } | null
    loading?: boolean
  }>(),
  { presetTemplate: null, loading: false },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  submit: [payload: NewDashboardPayload]
}>()

// 创建方式选项
const MODES: readonly DtSegmentedOption[] = [
  { value: 'blank', label: '空白画布', icon: 'plus' },
  { value: 'cockpit', label: '三列驾驶舱', icon: 'layout-grid' },
  { value: 'copy', label: '复制大屏', icon: 'copy' },
  { value: 'template', label: '使用模板', icon: 'layers' },
]

// 各创建方式的说明文案
const MODE_HINTS: Record<string, string> = {
  blank: '按指定设计尺寸创建空白大屏。',
  cockpit: '1920 × 1080，含侧章叠页页头、时钟和三个可拖入模块的容器。',
  copy: '复制已有大屏的布局与配置，可选择是否保留点位绑定。',
  template: '使用所选模板的布局和设计尺寸创建大屏。',
}

const startMode = ref<NewDashboardPayload['startMode']>('blank')
const projectId = ref('')
const name = ref('')
const width = ref(DEFAULT_DESIGN_WIDTH)
const height = ref(DEFAULT_DESIGN_HEIGHT)
const sourceDashboardId = ref('')
const templateId = ref('')
const includePointBindings = ref(true)
const preview = useTemplatePackage(() =>
  props.open && startMode.value === 'template' ? templateId.value : '',
)
const mapping = useInteractionMapping(() => preview.payload.value)

const { isDirty } = useFormDirty(
  [
    startMode,
    projectId,
    name,
    width,
    height,
    sourceDashboardId,
    templateId,
    computed(() => Object.fromEntries(mapping.choices.value)),
    includePointBindings,
  ],
  () => props.open,
)

const projectOptions = computed<DtSelectOption[]>(() =>
  props.projects.map((project) => ({ value: project.id, label: project.name })),
)

const copyOptions = computed<DtSelectOption[]>(() =>
  props.projects.flatMap((project) =>
    (props.dashboardsByProject[project.id] ?? []).map((dashboard) => ({
      value: dashboard.id,
      label: `${project.name} / ${dashboard.name}`,
    })),
  ),
)

const hasDuplicateName = computed(() => {
  const trimmed = name.value.trim()
  if (projectId.value === '' || trimmed === '') return false
  const siblings = props.dashboardsByProject[projectId.value] ?? []
  return siblings.some((dashboard) => dashboard.name.trim() === trimmed)
})

const presetId = computed(() => presetIdFor(width.value, height.value))

const canSubmit = computed(() => {
  if (props.loading || projectId.value === '') return false
  if (startMode.value === 'template') return mapping.ready.value
  if (name.value.trim() === '') return false
  return startMode.value !== 'copy' || sourceDashboardId.value !== ''
})

/** 根据预选模板重置创建方式、模板与名称。 */
function resetStart(): void {
  const preset = props.presetTemplate
  startMode.value = preset === null ? 'blank' : 'template'
  templateId.value = preset?.id ?? ''
  name.value = preset?.name ?? ''
}

/** 重置画布尺寸与复制来源等默认选项。 */
function resetSizing(): void {
  width.value = DEFAULT_DESIGN_WIDTH
  height.value = DEFAULT_DESIGN_HEIGHT
  sourceDashboardId.value = copyOptions.value[0]?.value ?? ''
  includePointBindings.value = true
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    projectId.value = props.currentProjectId ?? props.projects[0]?.id ?? ''
    resetSizing()
    resetStart()
  },
  { immediate: true },
)

/**
 * 切换创建方式。
 * @param value 选中的模式标识
 */
function onMode(value: string): void {
  if (
    value === 'blank' ||
    value === 'cockpit' ||
    value === 'copy' ||
    value === 'template'
  ) {
    startMode.value = value
  }
}

/**
 * 应用指定的画布尺寸预设。
 * @param id 预设标识
 */
function applyPreset(id: string): void {
  const preset = findPreset(id)
  if (preset === undefined) return
  width.value = preset.width
  height.value = preset.height
}

/**
 * 更新画布设计宽度。
 * @param value 输入的宽度值
 */
function onWidth(value: number | undefined): void {
  width.value = clampDesignSize(value ?? Number.NaN)
}

/**
 * 更新画布设计高度。
 * @param value 输入的高度值
 */
function onHeight(value: number | undefined): void {
  height.value = clampDesignSize(value ?? Number.NaN)
}

/**
 * 选中大屏模板并在名称为空时沿用模板名。
 * @param template 选中的模板摘要
 */
function onTemplateSelect(template: DashboardTemplateSummary): void {
  templateId.value = template.id
  if (name.value.trim() === '') name.value = template.name
}

/** 提交新建大屏参数。 */
function submit(): void {
  if (!canSubmit.value) return
  const payload: NewDashboardPayload = {
    startMode: startMode.value,
    projectId: projectId.value,
    name: name.value.trim(),
    designWidth:
      startMode.value === 'cockpit'
        ? DEFAULT_DESIGN_WIDTH
        : clampDesignSize(width.value),
    designHeight:
      startMode.value === 'cockpit'
        ? DEFAULT_DESIGN_HEIGHT
        : clampDesignSize(height.value),
  }
  if (startMode.value === 'copy') {
    payload.sourceDashboardId = sourceDashboardId.value
    payload.includePointBindings = includePointBindings.value
  }
  if (startMode.value === 'template') {
    payload.templateId = templateId.value
    if (mapping.map.value !== undefined)
      payload.interactionNodeMap = mapping.map.value
  }
  emit('submit', payload)
}
</script>

<template>
  <DtModal
    :model-value="open"
    :dirty="isDirty"
    title="新建大屏"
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
        :model-value="startMode"
        :options="MODES"
        aria-label="创建方式"
        @update:model-value="onMode"
      />
      <p class="text-2xs text-text-disabled">{{ MODE_HINTS[startMode] }}</p>

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <DtSelect
          v-model="projectId"
          label="所属项目"
          :options="projectOptions"
          required
        />
        <DtInput
          v-model="name"
          label="大屏名称"
          :required="startMode !== 'template'"
          :placeholder="
            startMode === 'template' ? '留空则沿用模板名' : '未命名大屏'
          "
          @enter="submit"
        />
      </div>

      <DtNotice v-if="hasDuplicateName" intent="warning" icon="alert-triangle">
        当前项目已有同名大屏。继续创建将生成独立的大屏 ID。
      </DtNotice>

      <template v-if="startMode === 'copy'">
        <DtSelect
          v-if="copyOptions.length > 0"
          v-model="sourceDashboardId"
          label="复制来源"
          :options="copyOptions"
          required
        />
        <DtNotice v-else intent="warning" icon="alert-triangle">
          暂无可复制的大屏，请选择「空白画布」或「使用模板」。
        </DtNotice>
        <DtCheckbox
          v-model="includePointBindings"
          label="保留点位绑定"
          :disabled="loading"
        />
        <p class="text-2xs text-text-disabled">
          {{
            includePointBindings
              ? '副本继续使用原来的实时、历史点位绑定及相关计算。'
              : '忽略实时、历史点位绑定及依赖它们的计算，可在副本中重新绑定。'
          }}
          静态值和台账绑定保留，不会复制点位本身。
        </p>
      </template>

      <div v-if="startMode === 'template'" class="flex flex-col gap-2">
        <p class="text-xs text-text-secondary">选择模板</p>
        <TemplateGallery
          :active="open"
          :selected-id="templateId"
          @select="onTemplateSelect"
        />
        <p
          v-if="preview.loading.value"
          class="text-xs text-text-secondary"
          role="status"
        >
          正在读取模板联动…
        </p>
        <DtNotice
          v-else-if="preview.error.value"
          icon="alert-triangle"
          intent="warning"
        >
          {{ preview.error.value }}
          <DtButton size="sm" variant="ghost" @click="preview.load"
            >重试</DtButton
          >
        </DtNotice>
        <InteractionNodeMapping
          :review="mapping.review.value"
          :choices="mapping.choices.value"
          :disabled="loading ?? false"
          @choose="mapping.choose"
        />
      </div>

      <div
        v-else-if="startMode !== 'cockpit'"
        class="grid grid-cols-1 gap-3 sm:grid-cols-3"
      >
        <DtSelect
          label="设计尺寸"
          :model-value="presetId"
          :options="RATIO_PRESET_OPTIONS"
          @update:model-value="applyPreset"
        >
          <template #label-extra
            ><DtHelpTip
              label="设计尺寸说明"
              text="画布的基准宽度和高度，单位为像素。建议选择与目标显示屏相同的宽高比。"
          /></template>
        </DtSelect>
        <DtNumberInput
          label="宽度（px）"
          :model-value="width"
          :range="DESIGN_SIZE_RANGE"
          @update:model-value="onWidth"
        />
        <DtNumberInput
          label="高度（px）"
          :model-value="height"
          :range="DESIGN_SIZE_RANGE"
          @update:model-value="onHeight"
        />
      </div>

      <p
        v-if="startMode !== 'cockpit' && presetId === CUSTOM_PRESET_ID"
        class="text-2xs text-text-disabled"
      >
        自定义尺寸为 {{ width }} × {{ height }}。
      </p>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="loading"
        @click="
          () => {
            if (!loading) emit('update:open', false)
          }
        "
      >
        取消
      </DtButton>
      <DtButton
        icon="plus"
        :loading="loading ?? false"
        :disabled="!canSubmit"
        @click="submit"
      >
        创建大屏
      </DtButton>
    </template>
  </DtModal>
</template>
