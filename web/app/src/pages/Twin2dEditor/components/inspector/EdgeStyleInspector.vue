<script setup lang="ts">
/** @fileoverview 连线样式检查器，用于配置连线样式的名称、配色、描边、走线、端点标记、流动动画、非活跃状态及标签样式。 */
import {
  TWIN_2D_EDGE_ROUTES,
  normalizeBorder,
  normalizePad,
  normalizeRadius,
} from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dEdgeFlow,
  Twin2dEdgeInactive,
  Twin2dEdgeLabel,
  Twin2dEdgeLabelBox,
  Twin2dEdgeMarker,
  Twin2dEdgeRoute,
  Twin2dEdgeStyle,
  Twin2dStrokePass,
} from '@dt/twin2d'
import type { FontValue } from '@dt/contracts'
import {
  DtHelpTip,
  DtButton,
  DtCheckbox,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  TWIN_2D_UNIT_RANGE,
  fieldsChanged,
  twin2dFontWith,
  twin2dRouteOptions,
} from '../../scripts/inspectorFields'
import {
  restoreBuiltinEdgeStyle,
  twin2dEdgeStyleOrigin,
  twin2dEdgeStyleUsage,
  updateEdgeStyle,
} from '../../scripts/styleOps'
import ColorField from '../fields/ColorField.vue'
import EdgeMarkerField from '../fields/EdgeMarkerField.vue'
import StrokePassList from '../fields/StrokePassList.vue'

const props = defineProps<{
  /** 当前编辑的连线样式。 */
  edgeStyle: Twin2dEdgeStyle
  /** 连线样式所属的完整配置。 */
  config: Twin2dConfig
}>()

const emit = defineEmits<{
  change: [config: Twin2dConfig]
  merge: [config: Twin2dConfig, key: string]
  endMerge: []
}>()

const RADIUS_RANGE = { min: 0, step: 1 } // 拐角半径取值范围

const DURATION_RANGE = { min: 100, step: 100 } // 流动动画周期取值范围

const FONT_RANGE = { min: 4, step: 1 } // 标签字号取值范围

const DASH_SEP = /[\s,]+/ // 虚线间隔分隔符

// 走线方式显示文案
const ROUTE_LABELS: Readonly<Record<Twin2dEdgeRoute, string>> = {
  auto: '跟随几何层缺省',
  orthogonal: '正交折线',
  step: '阶梯折线',
  bezier: '贝塞尔曲线',
  straight: '直连',
}

// 启用标签底板时的默认样式
const NEW_LABEL_BOX: Twin2dEdgeLabelBox = Object.freeze({
  fill: '',
  border: normalizeBorder(undefined),
  radius: normalizeRadius(undefined),
  pad: normalizePad(undefined),
})

const origin = computed(() =>
  twin2dEdgeStyleOrigin(props.config, props.edgeStyle.id),
)

const usedBy = computed(
  () => twin2dEdgeStyleUsage(props.config, props.edgeStyle.id).length,
)

const dashDraft = ref('')
const dashFocused = ref(false)

watch(
  () => [props.edgeStyle.id, props.edgeStyle.flow.dash] as const,
  () => {
    if (!dashFocused.value) {
      dashDraft.value = props.edgeStyle.flow.dash.join(' ')
    }
  },
  { immediate: true },
)

/** 标记虚线输入框进入聚焦编辑状态。 */
function onDashFocusIn(): void {
  dashFocused.value = true
}

/** 结束虚线输入框聚焦编辑状态并同步显示文本。 */
function onDashFocusOut(): void {
  dashFocused.value = false
  dashDraft.value = props.edgeStyle.flow.dash.join(' ')
}

/**
 * 生成应用连线样式补丁后的完整配置。
 * @param patch 待更新的样式字段
 */
function patched(patch: Partial<Omit<Twin2dEdgeStyle, 'id'>>): Twin2dConfig {
  return updateEdgeStyle(props.config, props.edgeStyle, patch)
}

/**
 * 提交一次性连线样式变更。
 * @param patch 待更新的样式字段
 */
function write(patch: Partial<Omit<Twin2dEdgeStyle, 'id'>>): void {
  if (fieldsChanged({ ...props.edgeStyle }, { ...patch })) {
    emit('change', patched(patch))
  }
}

/**
 * 提交可合并的连续连线样式变更。
 * @param patch 待更新的样式字段
 * @param field 变更字段标识
 */
function mergeOut(
  patch: Partial<Omit<Twin2dEdgeStyle, 'id'>>,
  field: string,
): void {
  emit('merge', patched(patch), `edge-style:${props.edgeStyle.id}:${field}`)
}

/**
 * 切换走线方式。
 * @param value 目标走线方式
 */
function setRoute(value: string): void {
  const found = TWIN_2D_EDGE_ROUTES.find((item) => item === value)
  if (found !== undefined) write({ route: found })
}

/**
 * 更新描边层列表。
 * @param strokes 新描边层列表
 */
function onStrokes(strokes: readonly Twin2dStrokePass[]): void {
  mergeOut({ strokes }, 'strokes')
}

/**
 * 更新流动动画配置。
 * @param patch 待更新的流动动画字段
 */
function writeFlow(patch: Partial<Twin2dEdgeFlow>): void {
  mergeOut({ flow: { ...props.edgeStyle.flow, ...patch } }, 'flow')
}

/**
 * 更新非活跃状态样式配置。
 * @param patch 待更新的非活跃样式字段
 */
function writeInactive(patch: Partial<Twin2dEdgeInactive>): void {
  mergeOut({ inactive: { ...props.edgeStyle.inactive, ...patch } }, 'inactive')
}

/**
 * 更新标签样式配置。
 * @param patch 待更新的标签字段
 */
function writeLabel(patch: Partial<Twin2dEdgeLabel>): void {
  mergeOut({ label: { ...props.edgeStyle.label, ...patch } }, 'label')
}

/**
 * 更新标签字体中的单个属性。
 * @param key 字体属性键名
 * @param value 新属性取值
 */
function writeFont<K extends keyof FontValue>(
  key: K,
  value: FontValue[K],
): void {
  writeLabel({ font: twin2dFontWith(props.edgeStyle.label.font, key, value) })
}

/**
 * 解析并更新流动动画虚线间隔配置。
 * @param raw 原始虚线间隔文本
 */
function setDash(raw: string): void {
  dashDraft.value = raw
  const dash = raw
    .trim()
    .split(DASH_SEP)
    .map((piece) => Number(piece))
    .filter((value) => Number.isFinite(value) && value > 0)
  writeFlow({ dash })
}

/**
 * 开关标签背景底板。
 * @param on 是否显示底板
 */
function setLabelBox(on: boolean): void {
  writeLabel({ box: on ? NEW_LABEL_BOX : null })
}

/**
 * 更新指定端点的标记样式。
 * @param which 起点或终点标记键名
 * @param marker 新端点标记配置
 */
function setMarker(
  which: 'startMarker' | 'endMarker',
  marker: Twin2dEdgeMarker,
): void {
  write(
    which === 'startMarker' ? { startMarker: marker } : { endMarker: marker },
  )
}

/** 恢复当前样式为内置预设。 */
function restore(): void {
  const next = restoreBuiltinEdgeStyle(props.config, props.edgeStyle.id)
  if (next !== props.config) emit('change', next)
}

/** 结束当前连续输入合并段。 */
function endMerge(): void {
  emit('endMerge')
}
</script>

<template>
  <div
    class="flex flex-col gap-3"
    data-test="edge-style-inspector"
    @focusout="endMerge"
  >
    <p class="text-2xs text-text-disabled" data-test="edge-style-id">
      连线样式 {{ edgeStyle.id }} · {{ usedBy }} 条线在用
    </p>

    <DtNotice
      v-if="origin === 'builtin'"
      intent="info"
      icon="alert-circle"
      data-test="edge-style-builtin"
    >
      这是预置样式。在这里改任何一项，都会在本图里落一份同 id
      的覆盖，预置库本身不动。
    </DtNotice>
    <DtButton
      v-else-if="origin === 'override'"
      size="sm"
      variant="soft"
      intent="neutral"
      icon="refresh-cw"
      title="移除当前图的自定义设置，恢复内置样式"
      data-test="edge-style-restore"
      @click="restore"
    >
      恢复内置
    </DtButton>

    <DtInput
      :model-value="edgeStyle.name"
      label="样式名"
      placeholder="热水管"
      size="sm"
      data-test="edge-style-name"
      @update:model-value="mergeOut({ name: $event }, 'name')"
    />

    <ColorField
      :model-value="edgeStyle.accent"
      fallback=""
      label="强调色"
      hint="留空时跟随主题，单条连线设置的强调色优先。"
      data-test="edge-style-accent"
      @update:model-value="mergeOut({ accent: $event }, 'accent')"
      @blur="endMerge"
    />

    <div class="grid grid-cols-2 gap-1.5">
      <DtSelect
        :model-value="edgeStyle.route"
        :options="twin2dRouteOptions(edgeStyle.route, ROUTE_LABELS)"
        label="走线"
        size="sm"
        data-test="edge-style-route"
        @update:model-value="setRoute"
      />
      <DtNumberInput
        :model-value="edgeStyle.cornerRadius"
        :range="RADIUS_RANGE"
        label="拐角半径"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="edge-style-corner"
        @update:model-value="
          write({ cornerRadius: $event ?? edgeStyle.cornerRadius })
        "
      />
    </div>

    <section aria-label="描边" data-test="edge-style-strokes">
      <p class="mb-1 text-xs text-text-secondary">描边</p>
      <StrokePassList
        :model-value="edgeStyle.strokes"
        hint="可叠加不同宽度的描边生成双线，或使用单层宽描边绘制母线。"
        @update:model-value="onStrokes"
        @blur="endMerge"
      />
    </section>

    <section
      class="grid grid-cols-2 gap-1.5"
      aria-label="端点标记"
      data-test="edge-style-markers"
    >
      <EdgeMarkerField
        :model-value="edgeStyle.startMarker"
        label="起点标记"
        @update:model-value="setMarker('startMarker', $event)"
        @blur="endMerge"
      />
      <EdgeMarkerField
        :model-value="edgeStyle.endMarker"
        label="终点标记"
        @update:model-value="setMarker('endMarker', $event)"
        @blur="endMerge"
      />
    </section>

    <section
      class="flex flex-col gap-1.5"
      aria-label="流动"
      data-test="edge-style-flow"
    >
      <DtCheckbox
        :model-value="edgeStyle.flow.enabled"
        label="启用流动动画"
        size="sm"
        data-test="edge-style-flow-on"
        @update:model-value="writeFlow({ enabled: $event })"
      />
      <div @focusin="onDashFocusIn" @focusout="onDashFocusOut">
        <DtInput
          :model-value="dashDraft"
          label="虚线间隔模式"
          help="按顺序填写线段长度与空白长度。例如 6 6 表示交替显示等长的线段和空白。"
          placeholder="6 6"
          hint="以空格或逗号分隔，无效项将被忽略。"
          size="sm"
          data-test="edge-style-flow-dash"
          @update:model-value="setDash"
        />
      </div>
      <DtNumberInput
        :model-value="edgeStyle.flow.durationMs"
        :range="DURATION_RANGE"
        label="动画周期"
        unit="ms"
        size="sm"
        :steppers="false"
        data-test="edge-style-flow-ms"
        @update:model-value="
          writeFlow({ durationMs: $event ?? edgeStyle.flow.durationMs })
        "
      >
        <template #label-extra
          ><DtHelpTip
            label="动画周期说明"
            text="虚线流动效果完成一个循环所需的时间。数值越小，动画播放越快。"
        /></template>
      </DtNumberInput>
    </section>

    <section
      class="flex flex-col gap-1.5"
      aria-label="非活跃"
      data-test="edge-style-inactive"
    >
      <DtNumberInput
        :model-value="edgeStyle.inactive.opacity"
        :range="TWIN_2D_UNIT_RANGE"
        label="非活跃状态不透明度"
        size="sm"
        :steppers="false"
        data-test="edge-style-inactive-opacity"
        @update:model-value="
          writeInactive({ opacity: $event ?? edgeStyle.inactive.opacity })
        "
      />
      <DtCheckbox
        :model-value="edgeStyle.inactive.dashOff"
        label="非活跃时显示实线"
        size="sm"
        data-test="edge-style-inactive-dash"
        @update:model-value="writeInactive({ dashOff: $event })"
      />
      <ColorField
        :model-value="edgeStyle.inactive.color"
        fallback=""
        label="非活跃色"
        hint="留空时使用连线颜色。"
        data-test="edge-style-inactive-color"
        @update:model-value="writeInactive({ color: $event })"
        @blur="endMerge"
      />
    </section>

    <section
      class="flex flex-col gap-1.5"
      aria-label="标签"
      data-test="edge-style-label"
    >
      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="edgeStyle.label.font.size"
          :range="FONT_RANGE"
          label="标签字号"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="edge-style-font-size"
          @update:model-value="writeFont('size', $event)"
        />
        <DtInput
          :model-value="edgeStyle.label.font.family ?? ''"
          label="标签字体"
          placeholder="跟随主题"
          size="sm"
          data-test="edge-style-font-family"
          @update:model-value="writeFont('family', $event)"
        />
      </div>
      <ColorField
        :model-value="edgeStyle.label.font.color ?? ''"
        fallback=""
        label="标签色"
        data-test="edge-style-font-color"
        @update:model-value="writeFont('color', $event)"
        @blur="endMerge"
      />
      <DtCheckbox
        :model-value="edgeStyle.label.box !== null"
        label="显示标签背景"
        size="sm"
        data-test="edge-style-label-box"
        @update:model-value="setLabelBox($event)"
      />
    </section>
  </div>
</template>
