<script setup lang="ts">
/**
 * @fileoverview 节点样式检查器，提供样式基础信息、尺寸与轮廓、默认状态、强调色、
 * 端口、槽位、图元树及变体插槽的配置入口。
 */
import { TWIN_2D_DEFAULT_STATUSES, TWIN_2D_OUTLINE_KINDS } from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dDefaultStatus,
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dOutlineKind,
  Twin2dPort,
  Twin2dSlot,
} from '@dt/twin2d'
import {
  DtHelpTip,
  DtButton,
  DtEmpty,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed } from 'vue'

import { enumOptions, fieldsChanged } from '../../scripts/inspectorFields'
import {
  restoreBuiltinNodeStyle,
  twin2dNodeStyleOrigin,
  twin2dNodeStyleUsage,
  updateNodeStyle,
} from '../../scripts/styleOps'
import ColorField from '../fields/ColorField.vue'
import PortList from '../fields/PortList.vue'
import SlotList from '../fields/SlotList.vue'
import PrimTree from './PrimTree.vue'

const props = withDefaults(
  defineProps<{
    /** 当前编辑的节点样式。 */
    nodeStyle: Twin2dNodeStyle
    /** 当前图纸配置。 */
    config: Twin2dConfig
    /** 图元树中选中的图元标识，未选中时为空串。 */
    selectedPrim?: string
  }>(),
  { selectedPrim: '' },
)

const emit = defineEmits<{
  /** 产出一次性更新后的配置。 */
  change: [config: Twin2dConfig]
  /** 产出连续输入中的配置更新与分段标识。 */
  merge: [config: Twin2dConfig, key: string]
  /** 通知结束当前连续输入分段。 */
  endMerge: []
  /** 通知图元树选中项变更。 */
  pickPrim: [primId: string]
  /** 转发图元复制请求。 */
  copyPrim: []
  /** 转发图元粘贴请求。 */
  pastePrim: []
}>()

// 样式默认尺寸输入范围
const SIZE_RANGE = { min: 1, step: 1, precision: 0 }

// 默认状态标签映射
const STATUS_LABELS: Readonly<Record<Twin2dDefaultStatus, string>> = {
  online: '在线',
  offline: '离线',
  warning: '告警',
  alarm: '报警',
  hidden: '隐藏状态点',
}

// 默认状态下拉选项
const STATUS_OPTIONS = TWIN_2D_DEFAULT_STATUSES.map((value) => ({
  value,
  label: STATUS_LABELS[value],
}))

const selectedPrim = computed(() => props.selectedPrim ?? '')

const origin = computed(() =>
  twin2dNodeStyleOrigin(props.config, props.nodeStyle.id),
)

const usedBy = computed(
  () => twin2dNodeStyleUsage(props.config, props.nodeStyle.id).length,
)

/** 各端口当前在引用该样式的节点上的连线数量。 */
const portUsage = computed<Readonly<Record<string, number>>>(() => {
  const users = new Set(twin2dNodeStyleUsage(props.config, props.nodeStyle.id))
  const counts = new Map(props.nodeStyle.ports.map((port) => [port.id, 0]))
  for (const edge of props.config.edges) {
    for (const end of [edge.from, edge.to]) {
      const seen = counts.get(end.portId)
      if (seen !== undefined && users.has(end.nodeId)) {
        counts.set(end.portId, seen + 1)
      }
    }
  }
  return Object.fromEntries(counts)
})

/**
 * 将样式字段补丁应用到配置。
 * @param patch 要更新的样式字段
 */
function patched(patch: Partial<Omit<Twin2dNodeStyle, 'id'>>): Twin2dConfig {
  return updateNodeStyle(props.config, props.nodeStyle, patch)
}

/**
 * 判断样式补丁是否包含实际变更。
 * @param patch 要校验的样式字段
 */
function changed(patch: Partial<Omit<Twin2dNodeStyle, 'id'>>): boolean {
  return fieldsChanged({ ...props.nodeStyle }, { ...patch })
}

/**
 * 向外发送连续输入分段内的样式更新。
 * @param patch 要更新的样式字段
 * @param field 参与分段标识的字段名
 */
function mergeOut(
  patch: Partial<Omit<Twin2dNodeStyle, 'id'>>,
  field: string,
): void {
  emit('merge', patched(patch), `style:${props.nodeStyle.id}:${field}`)
}

/**
 * 提交一次性样式修改。
 * @param patch 要更新的样式字段
 */
function write(patch: Partial<Omit<Twin2dNodeStyle, 'id'>>): void {
  if (changed(patch)) emit('change', patched(patch))
}

/**
 * 在存在变更时发送连续输入样式更新。
 * @param patch 要更新的样式字段
 * @param field 参与分段标识的字段名
 */
function writeMerged(
  patch: Partial<Omit<Twin2dNodeStyle, 'id'>>,
  field: string,
): void {
  if (changed(patch)) mergeOut(patch, field)
}

/** 结束当前连续输入分段。 */
function endMerge(): void {
  emit('endMerge')
}

// 连接轮廓类型标签映射
const OUTLINE_LABELS: Readonly<Record<Twin2dOutlineKind, string>> = {
  rect: '矩形',
  round: '圆角矩形',
  ellipse: '椭圆',
  capsule: '胶囊',
}

// 连接轮廓类型下拉选项
const OUTLINE_OPTIONS = enumOptions(TWIN_2D_OUTLINE_KINDS, OUTLINE_LABELS)

// 连接轮廓圆角输入范围
const OUTLINE_R_RANGE = { min: 0, step: 1, precision: 0 }

/**
 * 切换样式连接轮廓类型。
 * @param next 目标轮廓类型
 */
function setOutlineKind(next: string): void {
  const found = TWIN_2D_OUTLINE_KINDS.find((item) => item === next)
  if (found === undefined || found === props.nodeStyle.outline.kind) return
  writeMerged(
    { outline: { ...props.nodeStyle.outline, kind: found } },
    'outline',
  )
}

/**
 * 更新连接轮廓圆角半径。
 * @param next 圆角半径数值
 */
function writeOutlineR(next: number): void {
  if (next === props.nodeStyle.outline.r) return
  writeMerged({ outline: { ...props.nodeStyle.outline, r: next } }, 'outline-r')
}

/**
 * 更新样式默认尺寸的单轴数值。
 * @param axis 要更新的尺寸轴
 * @param value 新的尺寸数值
 */
function writeSize(axis: 'w' | 'h', value: number): void {
  const current = props.nodeStyle.size
  const size: Twin2dNodeSize =
    axis === 'w' ? { ...current, w: value } : { ...current, h: value }
  if (size.w === current.w && size.h === current.h) return
  mergeOut({ size }, 'size')
}

/**
 * 切换样式默认状态。
 * @param value 目标状态取值
 */
function setStatus(value: string): void {
  const found = TWIN_2D_DEFAULT_STATUSES.find((item) => item === value)
  if (found !== undefined) write({ defaultStatus: found })
}

/** 移除当前图的自定义覆盖并恢复内置样式。 */
function restore(): void {
  const next = restoreBuiltinNodeStyle(props.config, props.nodeStyle.id)
  if (next !== props.config) emit('change', next)
}

/**
 * 更新样式端口列表。
 * @param ports 新的端口列表
 */
function onPorts(ports: readonly Twin2dPort[]): void {
  mergeOut({ ports }, 'ports')
}

/**
 * 更新样式槽位列表。
 * @param slots 新的槽位列表
 */
function onSlots(slots: readonly Twin2dSlot[]): void {
  mergeOut({ slots }, 'slots')
}

/**
 * 转发图元树产生的配置更新。
 * @param next 更新后的完整配置
 */
function onPrims(next: Twin2dConfig): void {
  emit('change', next)
}

/**
 * 转发图元树选中的图元标识。
 * @param primId 选中的图元标识
 */
function onPickPrim(primId: string): void {
  emit('pickPrim', primId)
}
</script>

<template>
  <div
    class="flex flex-col gap-3"
    data-test="style-inspector"
    @focusout="endMerge"
  >
    <p class="text-2xs text-text-disabled" data-test="style-id">
      样式 {{ nodeStyle.id }} · {{ usedBy }} 个节点引用
    </p>

    <DtNotice
      v-if="origin === 'builtin'"
      intent="info"
      icon="alert-circle"
      data-test="style-builtin"
    >
      修改内置样式会在当前图中创建相同 ID 的自定义样式，内置样式库保持不变。
    </DtNotice>

    <div
      v-else-if="origin === 'override'"
      class="flex flex-col gap-1.5"
      data-test="style-override"
    >
      <DtNotice intent="warning" icon="alert-triangle">
        当前图使用自定义样式覆盖相同 ID 的内置样式。修改仅对当前图生效。
      </DtNotice>
      <DtButton
        size="sm"
        variant="soft"
        intent="neutral"
        icon="refresh-cw"
        title="移除当前图的自定义设置，恢复内置样式"
        data-test="style-restore"
        @click="restore"
      >
        恢复内置
      </DtButton>
    </div>

    <p v-else class="text-2xs text-text-disabled" data-test="style-custom">
      当前样式为自定义样式。内置库中没有相同 ID
      的样式，删除后无法恢复为内置样式。
    </p>

    <DtInput
      :model-value="nodeStyle.name"
      label="样式名"
      placeholder="板式换热器"
      size="sm"
      data-test="style-name"
      @update:model-value="writeMerged({ name: $event }, 'name')"
    />

    <DtInput
      :model-value="nodeStyle.category"
      label="调色板分栏"
      placeholder="exchanger"
      hint="仅用于调色板分组，不影响节点显示。"
      size="sm"
      data-test="style-category"
      @update:model-value="writeMerged({ category: $event }, 'category')"
    />

    <div class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        :model-value="nodeStyle.size.w"
        :range="SIZE_RANGE"
        label="默认宽度"
        unit="px"
        hint="从调色板添加节点时使用。"
        size="sm"
        :steppers="false"
        data-test="style-w"
        @update:model-value="writeSize('w', $event ?? nodeStyle.size.w)"
      />
      <DtNumberInput
        :model-value="nodeStyle.size.h"
        :range="SIZE_RANGE"
        label="默认高度"
        unit="px"
        hint="节点尺寸为 0 时使用默认尺寸。"
        size="sm"
        :steppers="false"
        data-test="style-h"
        @update:model-value="writeSize('h', $event ?? nodeStyle.size.h)"
      />
    </div>

    <div class="grid grid-cols-2 gap-1.5">
      <DtSelect
        :model-value="nodeStyle.outline.kind"
        :options="OUTLINE_OPTIONS"
        label="连接轮廓"
        size="sm"
        data-test="style-outline"
        @update:model-value="setOutlineKind"
      >
        <template #label-extra
          ><DtHelpTip
            label="连接轮廓说明"
            text="用于确定连线和端口在节点边缘的位置。调整连接轮廓不会改变图元外观。"
        /></template>
      </DtSelect>
      <DtNumberInput
        v-if="nodeStyle.outline.kind === 'round'"
        :model-value="nodeStyle.outline.r"
        :range="OUTLINE_R_RANGE"
        label="圆角"
        unit="px"
        hint="最大为短边长度的一半。"
        size="sm"
        :steppers="false"
        data-test="style-outline-r"
        @update:model-value="writeOutlineR($event ?? nodeStyle.outline.r)"
      />
    </div>

    <DtSelect
      :model-value="nodeStyle.defaultStatus"
      :options="STATUS_OPTIONS"
      label="默认状态"
      hint="节点的静态状态与实时状态优先。"
      size="sm"
      data-test="style-status"
      @update:model-value="setStatus"
    />

    <ColorField
      :model-value="nodeStyle.accent"
      fallback=""
      label="强调色"
      hint="留空时跟随主题，节点设置的强调色优先。"
      data-test="style-accent"
      @update:model-value="writeMerged({ accent: $event }, 'accent')"
      @blur="endMerge"
    />

    <section aria-label="端口" data-test="style-ports">
      <p class="mb-1 text-xs text-text-secondary">端口</p>
      <PortList
        :model-value="nodeStyle.ports"
        :usage="portUsage"
        @update:model-value="onPorts"
        @blur="endMerge"
      />
    </section>

    <section aria-label="槽位" data-test="style-slots">
      <p class="mb-1 text-xs text-text-secondary">槽位</p>
      <SlotList
        :model-value="nodeStyle.slots"
        @update:model-value="onSlots"
        @blur="endMerge"
      />
    </section>

    <section aria-label="图元树" data-test="style-prims">
      <p class="mb-1 text-xs text-text-secondary">图元树</p>
      <PrimTree
        :config="config"
        :node-style="nodeStyle"
        :selected="selectedPrim"
        @change="onPrims"
        @pick="onPickPrim"
        @copy="emit('copyPrim')"
        @paste="emit('pastePrim')"
      />
      <slot name="prim" />
    </section>

    <section aria-label="变体" data-test="style-variants">
      <p class="mb-1 text-xs text-text-secondary">
        变体 · {{ nodeStyle.variants.length }} 条
      </p>
      <slot name="variants">
        <DtEmpty
          size="inline"
          title="变体配置暂不可用"
          hint="按配置顺序判定，后匹配的变体覆盖先前设置。"
          data-test="style-variants-empty"
        />
      </slot>
    </section>
  </div>
</template>
