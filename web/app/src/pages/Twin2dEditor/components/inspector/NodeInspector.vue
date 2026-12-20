<script setup lang="ts">
/**
 * @fileoverview 节点检查器，提供当前选中节点的样式、身份、位姿、外观、
 * 标签、引脚、传感器及节点级图元覆盖配置能力。
 */
import type { DtSelectOption } from '@dt/contracts'
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_LABEL_POSITIONS,
  TWIN_2D_NODE_ROTATIONS,
  TWIN_2D_STATUSES,
  twin2dStyleResolver,
  uniqueBy,
} from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dLabelPos,
  Twin2dNode,
  Twin2dNodeRotation,
  Twin2dNodeStyle,
  Twin2dPort,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dSlot,
  Twin2dStatus,
} from '@dt/twin2d'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed } from 'vue'

import { TWIN_2D_PX_RANGE } from '../../scripts/inspectorFields'
import { updateNode } from '../../scripts/nodeOps'
import { twin2dCategoryLabel } from '../../scripts/styleCategories'
import ColorField from '../fields/ColorField.vue'
import NodeBadgeFields from './NodeBadgeFields.vue'
import NodeLayerList from './NodeLayerList.vue'
import NodePortList from './NodePortList.vue'
import NodeSensorList from './NodeSensorList.vue'
import NodeTagList from './NodeTagList.vue'

const props = defineProps<{
  /** 当前选中的节点。 */
  node: Twin2dNode
  /** 当前图纸配置。 */
  config: Twin2dConfig
}>()

const emit = defineEmits<{
  /** 产出一次性更新后的配置。 */
  change: [config: Twin2dConfig]
  /** 产出连续输入中的配置更新与分段标识。 */
  merge: [config: Twin2dConfig, key: string]
  /** 通知结束当前连续输入分段。 */
  endMerge: []
  /** 通知进入指定样式的编辑工作台。 */
  editStyle: [styleId: string]
}>()

// 样式下拉分组标题的取值前缀
const GROUP_PREFIX = '\u0000group:'

// 节点宽高输入范围
const SIZE_RANGE = { min: 0, step: 1 }

// 样式缺失时的默认空端口列表
const NO_PORTS: readonly Twin2dPort[] = Object.freeze([])
// 样式缺失时的默认空图元列表
const NO_PRIMS: readonly Twin2dPrim[] = Object.freeze([])

// 显示名位置标签映射
const LABEL_POS_LABELS: Readonly<Record<Twin2dLabelPos, string>> = {
  bottom: '下方',
  top: '上方',
  left: '左侧',
  right: '右侧',
  inside: '居中覆盖',
  hidden: '不显示',
}

// 静态状态标签映射
const STATUS_LABELS: Readonly<Record<Twin2dStatus, string>> = {
  online: '在线',
  offline: '离线',
  warning: '告警',
  alarm: '报警',
}

// 显示名位置下拉选项
const LABEL_POS_OPTIONS = TWIN_2D_LABEL_POSITIONS.map((value) => ({
  value,
  label: LABEL_POS_LABELS[value],
}))

// 静态状态下拉选项
const STATUS_OPTIONS = [
  { value: '', label: '默认（按样式）' },
  ...TWIN_2D_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] })),
]

/** 可选节点样式列表。 */
const allStyles = computed<readonly Twin2dNodeStyle[]>(() =>
  uniqueBy(
    [...props.config.styles, ...TWIN_2D_BUILTIN_NODE_STYLES],
    (item) => item.id,
  ),
)

/** 按分类分组的样式下拉选项。 */
const styleOptions = computed<readonly DtSelectOption[]>(() => {
  const groups = new Map<string, Twin2dNodeStyle[]>()
  for (const item of allStyles.value) {
    const kept = groups.get(item.category)
    if (kept === undefined) groups.set(item.category, [item])
    else kept.push(item)
  }
  const options: DtSelectOption[] = []
  for (const [category, items] of groups) {
    options.push({
      value: `${GROUP_PREFIX}${category}`,
      label: twin2dCategoryLabel(category),
      disabled: true,
    })
    for (const item of items) {
      options.push({ value: item.id, label: item.name })
    }
  }
  return options
})

const nodeStyle = computed<Twin2dNodeStyle | null>(() =>
  twin2dStyleResolver(props.config)(props.node.styleId),
)

const stylePorts = computed<readonly Twin2dPort[]>(
  () => nodeStyle.value?.ports ?? NO_PORTS,
)

const stylePrims = computed<readonly Twin2dPrim[]>(
  () => nodeStyle.value?.prims ?? NO_PRIMS,
)

/**
 * 更新当前节点字段并向外发送配置变更。
 * @param patch 要更新的节点字段
 * @param mergeKey 连续输入分段标识，一次性修改为 null
 */
function write(
  patch: Partial<Omit<Twin2dNode, 'id'>>,
  mergeKey: string | null,
): void {
  const next = updateNode(props.config, props.node.id, patch)
  if (next === props.config) return
  if (mergeKey === null) emit('change', next)
  else emit('merge', next, `node:${props.node.id}:${mergeKey}`)
}

/** 结束当前连续输入分段。 */
function endMerge(): void {
  emit('endMerge')
}

/**
 * 切换节点引用的样式。
 * @param styleId 目标样式标识
 */
function setStyle(styleId: string): void {
  if (styleId === props.node.styleId) return
  if (!allStyles.value.some((item) => item.id === styleId)) return
  write({ styleId }, null)
}

/**
 * 切换显示名位置。
 * @param value 目标位置取值
 */
function setLabelPos(value: string): void {
  const labelPos = TWIN_2D_LABEL_POSITIONS.find((item) => item === value)
  if (labelPos === undefined || labelPos === props.node.labelPos) return
  write({ labelPos }, null)
}

/**
 * 切换节点静态状态。
 * @param value 目标状态取值
 */
function setStatus(value: string): void {
  const status: Twin2dStatus | '' =
    TWIN_2D_STATUSES.find((item) => item === value) ?? ''
  if (status === props.node.status) return
  write({ status }, null)
}

/**
 * 切换节点旋转角度。
 * @param rotate 目标旋转角度
 */
function setRotate(rotate: Twin2dNodeRotation): void {
  if (rotate === props.node.rotate) return
  write({ rotate }, null)
}

/**
 * 更新节点标签集合。
 * @param tags 新的标签集合
 * @param mergeKey 连续输入分段标识
 */
function onTags(
  tags: Readonly<Record<string, string>>,
  mergeKey: string | null,
): void {
  write({ tags }, mergeKey)
}

/**
 * 更新节点端口列表。
 * @param ports 新的端口列表
 * @param mergeKey 连续输入分段标识
 */
function onPorts(ports: readonly Twin2dPort[], mergeKey: string | null): void {
  write({ ports }, mergeKey)
}

/**
 * 更新节点传感器图层与槽位。
 * @param layers 新的追加图元列表
 * @param slots 新的追加槽位列表
 * @param mergeKey 连续输入分段标识
 */
function onSensors(
  layers: readonly Twin2dPrim[],
  slots: readonly Twin2dSlot[],
  mergeKey: string | null,
): void {
  write({ layers, slots }, mergeKey)
}

/**
 * 更新节点级追加图元与覆盖补丁。
 * @param layers 新的追加图元列表
 * @param patch 新的图元覆盖补丁
 * @param mergeKey 连续输入分段标识
 */
function onLayers(
  layers: readonly Twin2dPrim[],
  patch: Readonly<Record<string, Twin2dPrimPatch>>,
  mergeKey: string | null,
): void {
  write({ layers, patch }, mergeKey)
}
</script>

<template>
  <div
    class="flex flex-col gap-3"
    data-test="node-inspector"
    @focusout="endMerge"
  >
    <p class="text-2xs text-text-disabled" data-test="node-id">
      节点 {{ node.id }}
    </p>

    <DtNotice v-if="nodeStyle === null" intent="warning" icon="alert-triangle">
      节点引用的样式 {{ node.styleId }} 不存在，无法显示该节点。
    </DtNotice>

    <DtSelect
      :model-value="node.styleId"
      :options="styleOptions"
      label="样式"
      size="sm"
      data-test="node-style"
      @update:model-value="setStyle"
    >
      <template #actions>
        <DtButton
          size="xs"
          variant="outline"
          intent="primary"
          icon="pencil"
          :disabled="nodeStyle === null"
          aria-label="编辑当前样式"
          title="在样式工作台中可视化编辑当前节点样式"
          data-test="node-edit-style"
          @click="emit('editStyle', node.styleId)"
        >
          编辑样式
        </DtButton>
      </template>
    </DtSelect>

    <DtInput
      :model-value="node.label"
      label="显示名"
      size="sm"
      data-test="node-label"
      @update:model-value="write({ label: $event }, 'label')"
    />

    <DtSelect
      :model-value="node.labelPos"
      :options="LABEL_POS_OPTIONS"
      label="显示名位置"
      size="sm"
      data-test="node-label-pos"
      @update:model-value="setLabelPos"
    />

    <div class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        :model-value="node.x"
        :range="TWIN_2D_PX_RANGE"
        label="横坐标"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="node-x"
        @update:model-value="write({ x: $event ?? 0 }, 'geometry')"
      />
      <DtNumberInput
        :model-value="node.y"
        :range="TWIN_2D_PX_RANGE"
        label="纵坐标"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="node-y"
        @update:model-value="write({ y: $event ?? 0 }, 'geometry')"
      />
      <DtNumberInput
        :model-value="node.w"
        :range="SIZE_RANGE"
        label="宽"
        unit="px"
        hint="0 = 跟样式走"
        size="sm"
        :steppers="false"
        data-test="node-w"
        @update:model-value="write({ w: $event ?? 0 }, 'geometry')"
      />
      <DtNumberInput
        :model-value="node.h"
        :range="SIZE_RANGE"
        label="高"
        unit="px"
        hint="0 = 跟样式走"
        size="sm"
        :steppers="false"
        data-test="node-h"
        @update:model-value="write({ h: $event ?? 0 }, 'geometry')"
      />
    </div>

    <div class="grid grid-cols-4 gap-1" role="group" aria-label="旋转">
      <DtButton
        v-for="deg in TWIN_2D_NODE_ROTATIONS"
        :key="deg"
        size="sm"
        :pressed="node.rotate === deg"
        :data-test="`node-rotate-${deg}`"
        @click="setRotate(deg)"
      >
        {{ deg }}°
      </DtButton>
    </div>

    <div class="grid grid-cols-2 gap-1.5">
      <DtCheckbox
        :model-value="node.flipX"
        label="左右镜像"
        data-test="node-flip-x"
        @update:model-value="write({ flipX: $event }, null)"
      />
      <DtCheckbox
        :model-value="node.flipY"
        label="上下镜像"
        data-test="node-flip-y"
        @update:model-value="write({ flipY: $event }, null)"
      />
    </div>

    <DtSelect
      :model-value="node.status"
      :options="STATUS_OPTIONS"
      label="静态状态"
      hint="实时状态优先于此设置。"
      size="sm"
      data-test="node-status"
      @update:model-value="setStatus"
    />

    <ColorField
      :model-value="node.accent"
      fallback=""
      label="强调色"
      hint="留空 = 用样式的强调色"
      @update:model-value="write({ accent: $event }, 'accent')"
      @blur="endMerge"
    />

    <NodeBadgeFields
      :badge="node.badge"
      :badge-color="node.badgeColor"
      :badge-shape="node.badgeShape"
      @update="write"
      @blur="endMerge"
    />

    <section aria-label="标签">
      <p class="mb-1 text-xs text-text-secondary">标签</p>
      <NodeTagList :model-value="node.tags" @update="onTags" @blur="endMerge" />
    </section>

    <section aria-label="传感器">
      <p class="mb-1 text-xs text-text-secondary">传感器</p>
      <NodeSensorList
        :layers="node.layers"
        :slots="node.slots"
        @update="onSensors"
        @blur="endMerge"
      />
    </section>

    <section aria-label="引脚">
      <p class="mb-1 text-xs text-text-secondary">引脚</p>
      <NodePortList
        :model-value="node.ports"
        :style-ports="stylePorts"
        @update="onPorts"
        @blur="endMerge"
      />
    </section>

    <section aria-label="图元覆盖">
      <p class="mb-1 text-xs text-text-secondary">图元覆盖</p>
      <NodeLayerList
        :layers="node.layers"
        :patch="node.patch"
        :style-prims="stylePrims"
        @update="onLayers"
        @blur="endMerge"
      />
    </section>
  </div>
</template>
