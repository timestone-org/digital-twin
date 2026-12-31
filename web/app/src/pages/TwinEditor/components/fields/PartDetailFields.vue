<script setup lang="ts">
/**
 * @fileoverview 部件详情弹窗配置组件，支持标题、外观样式、模型预览视角、弹窗尺寸与详情字段编辑。
 */
import type { TwinPanel, TwinPanelField, TwinPartDetail } from '@dt/twin-config'
import {
  TWIN_PANEL_VARIANTS,
  detailPanelOf,
  type TwinPart,
} from '@dt/twin-config'
import {
  DtButton,
  DtColorInput,
  DtField,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { computed, inject } from 'vue'
import { TWIN_PREVIEW_INTENT } from '../../scripts/previewIntent'
const previewIntent = inject(TWIN_PREVIEW_INTENT, undefined)

import { PANEL_VARIANT_OPTIONS } from '../../scripts/panelVariants'
import PanelFieldList from './PanelFieldList.vue'

const props = defineProps<{
  /** 可选的外观来源信息牌列表。 */
  panels?: readonly TwinPanel[] | undefined
  /** 当前编辑的部件。 */
  part: TwinPart
  /** 本部件之前已有的详情字段行数。 */
  rowOffset: number
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinPartDetail]
  editView: []
}>()

const COLUMN_RANGE = { min: 1, max: 4, step: 1 } // 详情字段列数范围
const HEIGHT_RANGE = { min: 120, max: 1080, step: 10 } // 模型区高度范围
const WIDTH_RANGE = { min: 320, max: 2400, step: 20 } // 弹窗宽度范围

// 常用语义色板
const SWATCHES = [
  '--accent-primary',
  '--state-success',
  '--state-warning',
  '--state-danger',
] as const

const detail = computed(() => props.part.detail)

/** 用于字段列表编辑与预览的详情面板结构。 */
const preview = computed(() => detailPanelOf(props.part, props.panels))

/**
 * 更新部件详情配置的局部字段。
 * @param patch 需要合并的详情配置字段
 */
function write(patch: Partial<TwinPartDetail>): void {
  emit('update:modelValue', { ...detail.value, ...patch })
}

/**
 * 更新详情面板外观风格。
 * @param next 选中的风格标识
 */
function writeVariant(next: string): void {
  const found = TWIN_PANEL_VARIANTS.find((item) => item === next)
  if (found !== undefined) write({ variant: found })
}

/**
 * 更新详情字段列表。
 * @param fields 新的字段列表
 */
function writeFields(fields: TwinPanelField[]): void {
  write({ fields })
}
</script>

<template>
  <div class="flex flex-col gap-3" @focusin="previewIntent?.('detail')">
    <DtInput
      :model-value="detail.title"
      label="标题"
      :hint="`留空时使用部件名称「${part.name}」`"
      size="sm"
      @update:model-value="write({ title: $event })"
    />
    <DtInput
      :model-value="detail.subtitle"
      label="副标题"
      hint="显示于标题下方，留空时隐藏"
      size="sm"
      @update:model-value="write({ subtitle: $event })"
    />
    <DtSwitch
      label="沿用大屏汇总弹窗样式"
      size="sm"
      :model-value="detail.tableLayout === true"
      hint="使用大屏的标题带、表头、行分隔线和对齐方式。字段、状态与单位在本部件下配置。"
      @update:model-value="write({ tableLayout: $event })"
    />
    <template v-if="!detail.tableLayout">
      <DtSelect
        v-if="panels?.length || detail.stylePanelId"
        label="详情外观来源"
        size="sm"
        :model-value="detail.stylePanelId ?? ''"
        :options="[
          { value: '', label: '部件独立配置' },
          ...(panels ?? []).map((p) => ({
            value: p.id,
            label: p.name || p.id,
          })),
        ]"
        hint="选择信息牌后，配色、风格、字号、密度和列数同步更新。详情字段与取数绑定仍在本部件配置。"
        @update:model-value="write({ stylePanelId: $event })"
      />
      <template v-if="!panels?.some((p) => p.id === detail.stylePanelId)">
        <DtField label="风格" size="sm">
          <DtSelect
            :model-value="detail.variant"
            :options="PANEL_VARIANT_OPTIONS"
            aria-label="风格"
            size="sm"
            @update:model-value="writeVariant"
          />
        </DtField>
        <DtColorInput
          :model-value="detail.accent"
          :swatches="SWATCHES"
          label="主题色"
          hint="留空时跟随大屏主题色"
          size="sm"
          @update:model-value="write({ accent: $event })"
        />
        <DtNumberInput
          :model-value="detail.columns"
          :range="COLUMN_RANGE"
          label="字段列数"
          size="sm"
          @update:model-value="write({ columns: $event ?? 1 })"
        />
      </template>
    </template>
    <DtSwitch
      :model-value="detail.scaleWithViewport === true"
      label="随视口调整弹窗尺寸"
      size="sm"
      hint="宽度与模型高度以 1920 × 1080 为设计基准，预览和运行页均随当前视口换算。"
      @update:model-value="write({ scaleWithViewport: $event })"
    />
    <DtSwitch
      :model-value="detail.showModel"
      label="显示部件模型"
      size="sm"
      @update:model-value="write({ showModel: $event })"
    />
    <p class="text-xs text-text-disabled">
      在详情弹窗中独立预览当前部件及其下级部件，支持旋转和缩放。
    </p>
    <div v-if="detail.showModel" class="flex flex-col gap-2">
      <DtField label="弹窗初始视角" size="sm">
        <p class="text-xs text-text-secondary" role="status">
          {{ detail.view === null ? '默认视角' : '已配置独立视角' }}
        </p>
      </DtField>
      <p class="text-xs text-text-disabled">
        在独立窗口中调整视角，点击「使用当前视角」后保存场景。
      </p>
      <DtButton
        variant="soft"
        size="sm"
        icon="eye"
        block
        data-test="part-detail-edit-view"
        @click="emit('editView')"
      >
        编辑弹窗视角
      </DtButton>
      <DtButton
        v-if="detail.view !== null"
        variant="ghost"
        size="sm"
        block
        data-test="part-detail-clear-view"
        @click="write({ view: null })"
      >
        恢复默认视角
      </DtButton>
    </div>
    <DtSwitch
      v-if="detail.showModel"
      :model-value="detail.autoRotate"
      label="模型自转"
      size="sm"
      @update:model-value="write({ autoRotate: $event })"
    />
    <DtNumberInput
      v-if="detail.showModel"
      :model-value="detail.modelHeight"
      :range="HEIGHT_RANGE"
      label="模型区高度"
      unit="px"
      size="sm"
      @update:model-value="write({ modelHeight: $event ?? HEIGHT_RANGE.min })"
    />
    <DtNumberInput
      :model-value="detail.width"
      :range="WIDTH_RANGE"
      label="弹窗宽度"
      unit="px"
      size="sm"
      @update:model-value="write({ width: $event ?? WIDTH_RANGE.min })"
    />
    <p v-if="part.parentId !== ''" class="text-xs text-text-disabled">
      从上级部件详情中切换至当前部件时，沿用上级弹窗的尺寸。此处尺寸仅在单独打开当前部件时生效。
    </p>

    <PanelFieldList
      :panel="preview"
      :row-offset="rowOffset"
      owner="部件"
      @update:fields="writeFields"
    />
  </div>
</template>
