<script setup lang="ts">
/**
 * @fileoverview 未选中节点时的页面级设置面板，提供基本信息、画布、对齐吸附、卡片缺省外观与联动配置。
 */
import type {
  CardChrome,
  DashboardNodePayload,
  InteractionRule,
} from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'
import { listThemes } from '@dt/tokens'
import { computed, ref } from 'vue'
import {
  DtHelpTip,
  DtInput,
  DtNumberInput,
  DtSegmented,
  DtSelect,
  DtSwitch,
  DtTextarea,
} from '@dt/ui'

import {
  GRID_COLS_MAX,
  GRID_COLS_MIN,
  GRID_MARGIN_MAX,
  GRID_MARGIN_MIN,
  GRID_ROWS_MAX,
  GRID_ROWS_MIN,
  SNAP_STEP_PRESETS,
  type EditorGridConfig,
  type SnapConfig,
} from '@/features/dashboard/canvasSnap'
import { DESIGN_EXTENT_RANGE } from '@/features/dashboard/designExtent'
import { parseInteractionRules } from '@/features/dashboard/interactionRules'
import {
  BACKGROUND_OPTIONS,
  dashboardBackground,
  dashboardThemeId,
} from '@/features/dashboard/useDashboardTheme'
import type { EditorMetaDraft } from '../scripts/useEditorMeta'
import CardStyleFields from '@/components/chrome/CardStyleFields.vue'
import InteractionEditor from './InteractionEditor.vue'

const props = defineProps<{
  draft: EditorMetaDraft | null
  snap: SnapConfig
  grid: EditorGridConfig
  nodes: readonly DashboardNodePayload[]
  getManifest: GetModuleManifest
}>()

const emit = defineEmits<{
  'set-field': [
    key: 'name' | 'description' | 'designWidth' | 'designHeight',
    value: string | number | null,
  ]
  'set-snap': [patch: Partial<SnapConfig>]
  'set-grid': [patch: Partial<EditorGridConfig>]
  'set-card': [card: CardChrome]
  'set-theme': [id: string | null]
  'set-theme-json': [theme: Record<string, unknown>]
  'set-interactions': [rules: InteractionRule[]]
}>()

// 页面设置面板分页选项
const PANEL_TABS = [
  { value: 'page', label: '页面' },
  { value: 'interaction', label: '联动' },
]
const panelTab = ref('page')
// 可选大屏主题列表
const THEME_OPTIONS = [
  { value: '', label: '跟随系统' },
  ...listThemes().map((theme) => ({ value: theme.id, label: theme.name })),
]
const themeId = computed(() => dashboardThemeId(props.draft?.themeJson) ?? '')

const rules = computed(() =>
  props.draft === null ? [] : parseInteractionRules(props.draft.chromeJson),
)

// 对齐吸附模式选项
const SNAP_MODES = [
  { value: 'grid', label: '栅格线' },
  { value: 'px', label: '像素步进' },
]

// 像素吸附步进下拉选项
const STEP_OPTIONS = SNAP_STEP_PRESETS.map((step) => ({
  value: String(step),
  label: `${step}px`,
}))

/**
 * 更新设计画布宽度。
 * @param value 新的设计宽度
 */
function onDesignWidth(value: number | undefined): void {
  if (typeof value === 'number') emit('set-field', 'designWidth', value)
}

/**
 * 更新设计画布高度。
 * @param value 新的设计高度
 */
function onDesignHeight(value: number | undefined): void {
  if (typeof value === 'number') emit('set-field', 'designHeight', value)
}

/**
 * 更新虚拟栅格列数。
 * @param value 新的列数
 */
function onCols(value: number | undefined): void {
  if (typeof value === 'number') emit('set-grid', { cols: value })
}

/**
 * 更新虚拟栅格行数。
 * @param value 新的行数
 */
function onRows(value: number | undefined): void {
  if (typeof value === 'number') emit('set-grid', { rows: value })
}

/**
 * 更新虚拟栅格边距。
 * @param value 新的边距值
 */
function onMargin(value: number | undefined): void {
  if (typeof value === 'number') {
    emit('set-grid', { marginX: value, marginY: value })
  }
}

/**
 * 更新像素吸附步进值。
 * @param value 选中的步进字符串
 */
function onStep(value: string): void {
  emit('set-snap', { step: Number(value) })
}

/**
 * 更新页面描述文本。
 * @param value 新的描述内容
 */
function onDescription(value: string): void {
  emit('set-field', 'description', value === '' ? null : value)
}

/**
 * 切换对齐吸附方式。
 * @param value 吸附模式标识
 */
function onMode(value: string): void {
  emit('set-snap', { mode: value === 'px' ? 'px' : 'grid' })
}

/**
 * 更新画布背景设置。
 * @param value 背景预设标识
 */
function onBackground(value: string): void {
  const theme = { ...props.draft?.themeJson }
  const background = dashboardBackground(value)
  if (background) theme.__background = background
  else delete theme.__background
  emit('set-theme-json', theme)
}

/**
 * 更新大屏主题标识。
 * @param value 主题标识，空字符串表示跟随系统
 */
function onTheme(value: string): void {
  emit('set-theme', value === '' ? null : value)
}

/**
 * 从页面草稿中提取卡片外观缺省配置。
 * @param draft 当前页面元数据草稿
 */
function cardOf(draft: EditorMetaDraft | null): CardChrome {
  const raw = draft?.chromeJson.card
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? raw
    : {}
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3">
    <DtSegmented
      v-model="panelTab"
      :options="PANEL_TABS"
      size="sm"
      block
      variant="tabs"
      aria-label="页面设置分页"
    />
    <InteractionEditor
      v-if="panelTab === 'interaction'"
      class="min-h-0 flex-1 overflow-y-auto pr-1"
      :rules="rules"
      :nodes="nodes"
      :get-manifest="getManifest"
      @update:rules="emit('set-interactions', $event)"
    />
    <div v-else class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
      <section v-if="draft" class="flex flex-col gap-2">
        <h3 class="dt-chrome__heading">基本信息</h3>
        <DtInput
          size="sm"
          label="名称"
          :model-value="draft.name"
          data-test="chrome-name"
          @update:model-value="emit('set-field', 'name', $event)"
        />
        <DtTextarea
          size="sm"
          label="描述"
          :model-value="draft.description ?? ''"
          :rows="2"
          data-test="chrome-description"
          @update:model-value="onDescription"
        />
      </section>

      <section v-if="draft" class="dt-config-grid">
        <h3 class="dt-chrome__heading dt-config-grid__wide">画布</h3>
        <DtSelect
          size="sm"
          label="大屏主题"
          :model-value="themeId"
          :options="THEME_OPTIONS"
          data-test="chrome-theme"
          @update:model-value="onTheme"
        >
          <template #label-extra
            ><DtHelpTip
              label="大屏主题说明"
              text="控制当前大屏的配色。选择「跟随系统」会随系统主题切换。"
          /></template>
        </DtSelect>
        <DtSelect
          size="sm"
          label="画布背景"
          :model-value="dashboardBackground(draft.themeJson.__background)"
          :options="BACKGROUND_OPTIONS"
          data-test="chrome-background"
          @update:model-value="onBackground"
        >
          <template #label-extra
            ><DtHelpTip
              label="画布背景说明"
              text="选择「跟随主题」时使用主题底纹，也可为当前画布指定纯色、渐变或点阵背景。"
          /></template>
        </DtSelect>
        <DtNumberInput
          size="sm"
          label="设计宽度"
          :model-value="draft.designWidth"
          :range="DESIGN_EXTENT_RANGE"
          data-test="chrome-design-width"
          @update:model-value="onDesignWidth"
        />
        <DtNumberInput
          size="sm"
          label="设计高度"
          :model-value="draft.designHeight"
          :range="DESIGN_EXTENT_RANGE"
          data-test="chrome-design-height"
          @update:model-value="onDesignHeight"
        />
      </section>

      <section class="dt-config-grid">
        <h3 class="dt-chrome__heading dt-config-grid__wide">
          对齐吸附
          <DtHelpTip
            label="对齐吸附说明"
            text="拖动或缩放节点时，可以吸附到栅格线或固定像素步进。参考线用于对齐其他节点。"
          />
        </h3>
        <div class="dt-config-toggle">
          <span class="text-xs text-text-secondary">启用吸附</span>
          <DtSwitch
            size="sm"
            aria-label="启用吸附"
            :model-value="snap.enabled"
            data-test="chrome-snap-enabled"
            @update:model-value="emit('set-snap', { enabled: $event })"
          />
        </div>
        <div class="dt-config-toggle">
          <span class="text-xs text-text-secondary">智能参考线</span>
          <DtSwitch
            size="sm"
            aria-label="智能参考线"
            :model-value="snap.guides"
            data-test="chrome-snap-guides"
            @update:model-value="emit('set-snap', { guides: $event })"
          />
        </div>
        <fieldset class="dt-config-grid__wide m-0 min-w-0 border-0 p-0">
          <legend class="mb-1.5 text-xs text-text-secondary">吸附方式</legend>
          <DtSegmented
            size="sm"
            block
            aria-label="吸附方式"
            :model-value="snap.mode"
            :options="SNAP_MODES"
            data-test="chrome-snap-mode"
            @update:model-value="onMode"
          />
        </fieldset>
        <DtSelect
          v-if="snap.mode === 'px'"
          size="sm"
          label="步进"
          :model-value="String(snap.step)"
          :options="STEP_OPTIONS"
          data-test="chrome-snap-step"
          @update:model-value="onStep"
        />
        <div
          v-if="snap.mode === 'grid'"
          class="dt-config-grid__wide grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,8rem),1fr))]"
          data-test="chrome-grid-fields"
        >
          <DtNumberInput
            size="sm"
            label="列数"
            :model-value="grid.cols"
            :min="GRID_COLS_MIN"
            :max="GRID_COLS_MAX"
            data-test="chrome-grid-cols"
            @update:model-value="onCols"
          />
          <DtNumberInput
            size="sm"
            label="行数"
            :model-value="grid.rows"
            :min="GRID_ROWS_MIN"
            :max="GRID_ROWS_MAX"
            data-test="chrome-grid-rows"
            @update:model-value="onRows"
          />
          <DtNumberInput
            size="sm"
            label="边距"
            :model-value="grid.marginX"
            :min="GRID_MARGIN_MIN"
            :max="GRID_MARGIN_MAX"
            data-test="chrome-grid-margin"
            @update:model-value="onMargin"
          />
        </div>
      </section>

      <section class="flex flex-col gap-2">
        <h3 class="dt-chrome__heading">
          卡片外观缺省
          <DtHelpTip
            label="卡片外观缺省说明"
            text="以下设置适用于当前页面的所有卡片。可在单个模块的「通用」面板中单独调整外观。"
          />
        </h3>
        <CardStyleFields
          :model-value="cardOf(draft)"
          @update:model-value="emit('set-card', $event)"
        />
      </section>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-chrome__heading {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  font-size: var(--font-size-caption);
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--text-secondary);
  text-transform: uppercase;
}
</style>
