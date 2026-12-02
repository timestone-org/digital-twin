<script setup lang="ts">
/**
 * @fileoverview 部件详情弹窗：标题、弹窗里那块 3D、数据卡片的风格，以及卡片上的
 * 读数字段。
 *
 * ⚠ 弹窗里那块 3D **只装这一个部件**：它自己起一套场景，把部件克隆一份摆进去，
 * 与画布上那棵模型树互不干扰，关掉弹窗也没有任何要还原的东西。
 * ⚠ 字段用的是信息牌那一套画法，但走的是**另一个绑定槽**（`partFieldValues`）：
 * 行号与信息牌各数各的，两边互不影响。
 * ⚠ 字段一律占绑定行，与「近距点击弹不弹窗」无关：按动作过滤会让用户在下拉里
 * 翻一下就把这个部件已经绑好的点位整片丢掉。配了字段却不弹窗由诊断报出来。
 * ⚠ 弹窗宽度与模型区高度是**框级**的：这个部件被上级带出来看时用上级的那一份。
 * 不禁用这两项——它可能同时还能在主场景里被单独点开。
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
  /** 整个部件；标题留空时退回它的名字，字段列表也按它派行号。 */
  panels?: readonly TwinPanel[] | undefined
  part: TwinPart
  /** 本部件之前已有多少行摊平的详情字段。 */
  rowOffset: number
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinPartDetail]
  editView: []
}>()

const COLUMN_RANGE = { min: 1, max: 4, step: 1 }
// ⚠ 两条区间必须与 `normalizePartDetail` 的夹取区间一致：给得出、收得回，
// 用户会看到自己刚填的值被弹回去，而没有任何提示说明为什么
const HEIGHT_RANGE = { min: 120, max: 1080, step: 10 }
const WIDTH_RANGE = { min: 320, max: 2400, step: 20 }

/** 常用的几个语义色，省得每次去翻 token 名。 */
const SWATCHES = [
  '--accent-primary',
  '--state-success',
  '--state-warning',
  '--state-danger',
] as const

const detail = computed(() => props.part.detail)

/** 卡片长什么样在这里现算一份，与运行态卡片同一支换形函数。 */
const preview = computed(() => detailPanelOf(props.part, props.panels))

function write(patch: Partial<TwinPartDetail>): void {
  emit('update:modelValue', { ...detail.value, ...patch })
}

function writeVariant(next: string): void {
  const found = TWIN_PANEL_VARIANTS.find((item) => item === next)
  if (found !== undefined) write({ variant: found })
}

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
