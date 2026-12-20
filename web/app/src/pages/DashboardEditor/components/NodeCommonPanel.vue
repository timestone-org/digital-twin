<script setup lang="ts">
/**
 * @fileoverview 节点通用配置面板，管理名称、几何布局、层序、初始可见性与模块级卡片外观覆盖。
 */
import type {
  CardChrome,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { mergeCardChrome } from '@dt/runtime'
import {
  DtIconButton,
  DtField,
  DtHelpTip,
  DtInput,
  DtNumberInput,
  DtSwitch,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'
import type { IconName } from '@dt/ui'

import type { ConfigPath } from '@/features/dashboard/configPath'
import { useCanvasCardDefault } from '@/features/dashboard/editorContext'
import type {
  LayerPosition,
  NodeGeometry,
} from '@/features/dashboard/editorDoc'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import {
  chromeEntries,
  type CardFieldContext,
} from '@/features/dashboard/cardStyleFields'
import type { OrderKind } from '../scripts/useEditorInspector'
import CardStyleFields from '@/components/chrome/CardStyleFields.vue'

const props = defineProps<{
  node: DashboardNodePayload
  manifest: ModuleManifest | undefined
  /** 节点在同层兄弟中的层序位置。 */
  layer: LayerPosition | null
}>()

const emit = defineEmits<{
  config: [path: ConfigPath, value: unknown, isContinuous: boolean]
  geometry: [geometry: NodeGeometry, isContinuous: boolean]
  visible: [isVisible: boolean]
  rename: [name: string]
  order: [kind: OrderKind]
}>()

// 几何属性输入项配置
const GEOMETRY_FIELDS: readonly { key: keyof NodeGeometry; label: string }[] = [
  { key: 'x', label: 'X (px)' },
  { key: 'y', label: 'Y (px)' },
  { key: 'w', label: '宽 (px)' },
  { key: 'h', label: '高 (px)' },
]

/** 层序与定位操作项定义。 */
type OrderAction = {
  key: OrderKind
  label: string
  icon: IconName
  hint?: string
}

// 层序与定位操作按钮配置
const ORDER_ACTIONS: readonly OrderAction[] = [
  { key: 'front', label: '置顶', icon: 'arrow-up-to-line' },
  { key: 'forward', label: '上移一层', icon: 'arrow-up' },
  { key: 'backward', label: '下移一层', icon: 'arrow-down' },
  { key: 'back', label: '置底', icon: 'arrow-down-to-line' },
  { key: 'center', label: '定位', icon: 'focus', hint: '定位到此节点' },
]

/** 固定区域节点所属方位。 */
const region = computed(() => props.manifest?.region)

/** 当前节点的层序文本说明。 */
const layerText = computed(() =>
  props.layer === null || props.layer.index < 0
    ? ''
    : `第 ${props.layer.index + 1} / ${props.layer.total} 层`,
)

/**
 * 判断指定层序或定位操作是否禁用。
 * @param kind 操作类型
 */
function isOrderDisabled(kind: OrderKind): boolean {
  if (kind === 'center') return region.value !== undefined
  const layer = props.layer
  if (layer === null || layer.index < 0) return false
  if (kind === 'front' || kind === 'forward') {
    return layer.index === layer.total - 1
  }
  return layer.index === 0
}

/** 当前模块是否支持卡片外观配置。 */
const isChromeConfigurable = computed(
  () => props.manifest?.chromeConfigurable !== false,
)

const label = computed(() => nodeLabelOf(props.node, () => props.manifest))

const nameDraft = ref(label.value)
watch(
  () => [props.node.id, label.value] as const,
  () => {
    nameDraft.value = label.value
  },
)

/** 提交节点名称变更。 */
function commitRename(): void {
  emit('rename', nameDraft.value)
  nameDraft.value = label.value
}

const geometry = computed<NodeGeometry>(() => ({
  x: props.node.x,
  y: props.node.y,
  w: props.node.w,
  h: props.node.h,
}))

/**
 * 判断指定几何字段是否锁定。
 * @param key 几何字段名
 */
function isGeometryLocked(key: keyof NodeGeometry): boolean {
  return region.value !== undefined && key !== 'h'
}

/**
 * 更新指定几何字段值。
 * @param key 几何字段名
 * @param next 新数值
 */
function writeGeometry(
  key: keyof NodeGeometry,
  next: number | undefined,
): void {
  if (next === undefined) return
  emit('geometry', { ...geometry.value, [key]: next }, true)
}

/** 模块级卡片外观覆盖配置。 */
const cardStyle = computed<CardChrome>(() => {
  const raw = props.node.configJson.__cardStyle
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? raw
    : {}
})

const canvasCard = useCanvasCardDefault()

/** 卡片外观编辑表单的上下文信息。 */
const cardFieldContext = computed<CardFieldContext>(() => ({
  chrome: props.manifest?.chrome ?? 'card',
  unsupportedKeys: new Set(props.manifest?.unsupportedChromeKeys ?? []),
  effective: mergeCardChrome(
    canvasCard === null ? null : canvasCard.value,
    cardStyle.value,
  ),
}))

/**
 * 提交模块级卡片外观配置。
 * @param next 新的卡片外观配置
 */
function writeCardStyle(next: CardChrome): void {
  const cleaned: CardChrome = {}
  for (const [key, value] of chromeEntries(next)) {
    if (value === undefined || value === null || value === '') continue
    cleaned[key] = value
  }
  const hasAny = Object.keys(cleaned).length > 0
  emit('config', ['__cardStyle'], hasAny ? cleaned : undefined, false)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-4 overflow-y-auto pr-1">
    <section class="flex flex-col gap-2">
      <DtInput
        size="sm"
        label="节点名称"
        :model-value="nameDraft"
        :placeholder="manifest?.displayName ?? node.moduleType"
        data-test="node-name"
        @update:model-value="nameDraft = $event"
        @enter="commitRename"
        @blur="commitRename"
      />
      <p class="dt-common__meta">模块类型 {{ node.moduleType }}</p>
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="dt-common__heading">
        布局
        <DtHelpTip
          label="布局说明"
          text="位置相对所在画布或父容器的内容区，宽高使用大屏的设计像素。"
        />
      </h3>
      <div class="dt-config-grid" data-test="geometry">
        <DtNumberInput
          v-for="item in GEOMETRY_FIELDS"
          :key="item.key"
          :label="item.label"
          :model-value="geometry[item.key]"
          :disabled="isGeometryLocked(item.key)"
          size="sm"
          @update:model-value="writeGeometry(item.key, $event)"
        />
      </div>
      <p v-if="region" class="dt-common__meta">
        {{ region === 'header' ? '页头' : '页脚' }}钉在{{
          region === 'header' ? '顶部' : '底部'
        }}、始终整宽，只有高度可改——改高就是拖{{
          region === 'header' ? '下' : '上'
        }}沿。
      </p>
      <div class="flex items-center gap-1">
        <span class="dt-common__meta">层序</span>
        <DtHelpTip
          text="在同一父节点内，上移将提高节点的显示层级。点击定位按钮可将视图移至所选节点。"
          label="层序"
        />
        <span v-if="layerText" class="dt-common__meta ml-auto">
          {{ layerText }}
        </span>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <DtIconButton
          v-for="action in ORDER_ACTIONS"
          :key="action.key"
          size="sm"
          variant="outline"
          intent="neutral"
          :tooltip="action.hint ?? action.label"
          :label="action.hint ?? action.label"
          :icon="action.icon"
          :data-test="`order-${action.key}`"
          :disabled="isOrderDisabled(action.key)"
          @click="emit('order', action.key)"
        />
      </div>
    </section>

    <section class="flex flex-col gap-2">
      <DtField
        v-slot="{ id }"
        class="dt-config-toggle"
        inline
        label="初始可见"
        help="控制节点在大屏打开时是否显示。要在编辑画布上临时隐藏节点，可使用图层的眼睛按钮。"
        size="sm"
      >
        <DtSwitch
          :id="id"
          :model-value="node.isVisible"
          size="sm"
          aria-label="初始可见"
          @update:model-value="emit('visible', $event)"
        />
      </DtField>
    </section>

    <section v-if="isChromeConfigurable" class="flex flex-col gap-2">
      <h3 class="dt-common__heading">
        卡片外观
        <DtHelpTip
          text="未填写的属性沿用画布的「卡片外观缺省」设置。单独填写的属性仅对当前模块生效。"
          label="卡片外观"
        />
      </h3>
      <CardStyleFields
        :model-value="cardStyle"
        :context="cardFieldContext"
        @update:model-value="writeCardStyle"
      />
    </section>
  </div>
</template>

<style scoped lang="scss">
.dt-common__heading {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 600;
  letter-spacing: 0.08em;
}

.dt-common__meta {
  margin: 0;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}
</style>
