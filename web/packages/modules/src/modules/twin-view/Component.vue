<script setup lang="ts">
/** @fileoverview 3D 数字孪生模块渲染组件，组装场景配置、实时数据绑定、状态提示与交互事件。 */
import type {
  InteractionEvent,
  ModuleMeta,
  ModuleSlotMeta,
} from '@dt/contracts'
import {
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_ARROW_BINDING_KEY,
  TWIN_CONFIG_KEY,
  TWIN_FLOW_BINDING_KEY,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_NAVIGATION_MODES,
  TWIN_PANEL_BINDING_KEY,
  TWIN_PART_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
  animationRowFieldKey,
  modelEffectRowFieldKey,
  partEffectRowFieldKey,
  twinBindingRows,
  normalizeTwinConfig,
  twinSceneValues,
} from '@dt/twin-config'
import type { TwinBindingRow } from '@dt/twin-config'
import { DtHelpTip, DtNotice } from '@dt/ui'
import { computed, h, defineAsyncComponent, type CSSProperties } from 'vue'

import {
  readBoolean,
  readEnum,
  readNumber,
  readText,
} from '../../shared/config'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [InteractionEvent] }>()

/**
 * 处理部件点击并上抛联动事件。
 * @param part 被点击部件信息
 */
function onPartClick(part: { partId: string }): void {
  emit('interaction', { event: 'click', value: part.partId })
}

// 标题可定位的四角枚举
const CORNERS = [
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
] as const

// 标题四角定位偏移量
const CORNER_OFFSETS: Record<(typeof CORNERS)[number], CSSProperties> = {
  'top-left': { top: '12px', left: '16px' },
  'top-right': { top: '12px', right: '16px' },
  'bottom-left': { bottom: '12px', left: '16px' },
  'bottom-right': { bottom: '12px', right: '16px' },
}

const TITLE_LINE_HEIGHT = 1.25 // 标题行高倍数
const TITLE_INSET_AND_GAP = 20 // 标题边距与控件间距之和

/**
 * 将数值限制在指定闭区间内。
 * @param value 输入数值
 * @param low 最小值
 * @param high 最大值
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

const TwinScene = defineAsyncComponent({
  delay: 0,
  loadingComponent: () =>
    h('div', { role: 'status', class: 'dt-scene-progress' }, '正在准备场景…'),
  loader: async () => (await import('@dt/three-core')).TwinScene,
})

const scene = computed(() => normalizeTwinConfig(props.config[TWIN_CONFIG_KEY]))
const title = computed(() => readText(props.config.title))
const sceneTools = computed(() => {
  const bottom = readBoolean(props.config.controlsAtBottom)
  return {
    enabled: readBoolean(props.config.showSceneTools),
    bottom,
    collapsed: readBoolean(props.config.collapseSceneTools),
    ...(bottom && readBoolean(props.config.centerSceneControls)
      ? { centered: true }
      : {}),
  }
})
const showStructureTree = computed(() =>
  readBoolean(props.config.showStructureTree),
)
const showEffectControls = computed<boolean>(() =>
  typeof props.config.showEffectControls === 'boolean'
    ? props.config.showEffectControls
    : scene.value.model.effect.showControls,
)
const navigationMode = computed(() =>
  readEnum(props.config.navigationMode, TWIN_NAVIGATION_MODES, 'orbit'),
)

/**
 * 过滤不可用、过期或断线受影响的实时绑定行。
 * @param raw 原始绑定数组
 * @param rowKey 生成行字段键的函数
 */
function liveFilteredRows(
  raw: unknown,
  rowKey: (index: number) => string,
): unknown {
  if (!Array.isArray(raw)) return undefined
  const source: unknown[] = raw
  const disconnected =
    props.meta?.connectionState !== undefined &&
    props.meta.connectionState !== 'open'
  return source.map((row, index) => {
    const slot = props.meta?.slots?.[rowKey(index)]
    if (slot?.isStale === true || (slot !== undefined && slot.state !== 'ok'))
      return undefined
    if (disconnected && dependsOnConnection(slot)) return undefined
    return row
  })
}

/**
 * 判断槽位读数是否依赖实时连接。
 * @param slot 槽位元信息
 */
function dependsOnConnection(slot: ModuleSlotMeta | undefined): boolean {
  return (
    slot === undefined ||
    (slot.timestampMs !== undefined && slot.dependsOnRealtime !== false)
  )
}

const rows = computed(() => ({
  [TWIN_ANIMATION_BINDING_KEY]: liveFilteredRows(
    props.values[TWIN_ANIMATION_BINDING_KEY],
    animationRowFieldKey,
  ),
  [TWIN_MODEL_EFFECT_BINDING_KEY]: liveFilteredRows(
    props.values[TWIN_MODEL_EFFECT_BINDING_KEY],
    modelEffectRowFieldKey,
  ),
  [TWIN_PART_BINDING_KEY]: props.values[TWIN_PART_BINDING_KEY],
  [TWIN_PART_EFFECT_BINDING_KEY]: liveFilteredRows(
    props.values[TWIN_PART_EFFECT_BINDING_KEY],
    partEffectRowFieldKey,
  ),
  [TWIN_ANCHOR_BINDING_KEY]: props.values[TWIN_ANCHOR_BINDING_KEY],
  [TWIN_PANEL_BINDING_KEY]: props.values[TWIN_PANEL_BINDING_KEY],
  [TWIN_ARROW_BINDING_KEY]: props.values[TWIN_ARROW_BINDING_KEY],
  [TWIN_FLOW_BINDING_KEY]: props.values[TWIN_FLOW_BINDING_KEY],
  [TWIN_PART_FIELD_BINDING_KEY]: props.values[TWIN_PART_FIELD_BINDING_KEY],
}))

const live = computed(() =>
  twinSceneValues(scene.value, rows.value, props.meta),
)

/** 场景角标汇总状态展示数据。 */
interface TwinStatusReadout {
  tone: 'error' | 'pending' | 'empty'
  intent: 'danger' | 'warning' | 'neutral'
  text: string
  detail: string
}

/** 槽位字段键与元信息键值对。 */
type SlotEntry = [string, ModuleSlotMeta]

const bindingRows = computed(() => twinBindingRows(scene.value))

/**
 * 查找绑定字段键所属的实体绑定行。
 * @param fieldKey 绑定字段键
 */
function rowOf(fieldKey: string): TwinBindingRow | undefined {
  return bindingRows.value.find(
    (row) =>
      row.fieldKey === fieldKey ||
      fieldKey.startsWith(`${row.slotKey}[${row.index}].`),
  )
}

/**
 * 生成绑定字段键对应的实体显示标签。
 * @param fieldKey 绑定字段键
 */
function slotLabel(fieldKey: string): string {
  const row = rowOf(fieldKey)
  return row === undefined ? fieldKey : `${row.label}（${row.entityId}）`
}

/**
 * 将槽位异常条目整理为可读的详情文本。
 * @param entries 槽位条目列表
 * @param fallback 缺少具体原因时的默认提示
 */
function slotDetails(entries: readonly SlotEntry[], fallback: string): string {
  return entries
    .map(([fieldKey, slot]) => {
      const message = slot.message?.trim() || fallback
      return `${slotLabel(fieldKey)}：${message}`
    })
    .join('；')
}

/**
 * 根据逐槽状态生成优先展示的绑定状态摘要。
 * @param slots 全部槽位条目列表
 */
function bindingReadout(slots: readonly SlotEntry[]): TwinStatusReadout | null {
  const errors = slots.filter((entry) => entry[1].state === 'error')
  if (errors.length > 0) {
    return {
      tone: 'error',
      intent: 'danger',
      text: `${errors.length} 个绑定取数失败`,
      detail: slotDetails(errors, '取数失败'),
    }
  }
  const pending = slots.filter((entry) => entry[1].state === 'pending')
  if (pending.length > 0) {
    return {
      tone: 'pending',
      intent: 'warning',
      text: `${pending.length} 个绑定等待首帧`,
      detail: slotDetails(pending, '等待首帧'),
    }
  }
  return null
}

/** 在缺少逐槽详情时生成模块整体状态摘要。 */
function overallReadout(): TwinStatusReadout | null {
  switch (props.meta?.status) {
    case 'error':
      return {
        tone: 'error',
        intent: 'danger',
        text: props.meta.errorMessage ?? '孪生数据读取失败',
        detail: '',
      }
    case 'loading':
      return {
        tone: 'pending',
        intent: 'warning',
        text: '绑定数据等待首帧',
        detail: '',
      }
    case 'empty':
      return {
        tone: 'empty',
        intent: 'neutral',
        text: '暂无绑定读数',
        detail: '',
      }
    default:
      return null
  }
}

const statusReadout = computed<TwinStatusReadout | null>(() => {
  const slots = Object.entries(props.meta?.slots ?? {})
  return bindingReadout(slots) ?? overallReadout()
})

const titleCorner = computed(() =>
  readEnum(props.config.titlePosition, CORNERS, 'top-left'),
)
const titleSize = computed(() =>
  clamp(readNumber(props.config.titleFontSize, 16), 8, 72),
)
const titleStyle = computed<CSSProperties>(() => ({
  ...CORNER_OFFSETS[titleCorner.value],
  fontSize: `${titleSize.value}px`,
  lineHeight: TITLE_LINE_HEIGHT,
}))
const edgeInset = computed(() =>
  title.value === ''
    ? undefined
    : {
        [`--twin-${titleCorner.value.startsWith('top-') ? 'top' : 'bottom'}-inset`]: `${TITLE_INSET_AND_GAP + TITLE_LINE_HEIGHT * titleSize.value}px`,
      },
)
</script>

<template>
  <div class="dt-twin" :style="edgeInset">
    <TwinScene
      :config="scene"
      :values="live"
      :show-scene-tools="sceneTools"
      :show-structure-tree="showStructureTree"
      :show-effect-controls="showEffectControls"
      :navigation-mode="navigationMode"
      :scene-title="title"
      @part-click="onPartClick"
      @roam-complete="emit('interaction', { event: 'roamComplete' })"
    />
    <p v-if="title !== ''" class="dt-twin__title" :style="titleStyle">
      {{ title }}
    </p>
    <div
      v-if="statusReadout !== null"
      class="dt-twin__readout"
      :class="`dt-twin__${statusReadout.tone}`"
    >
      <DtNotice :intent="statusReadout.intent">
        {{ statusReadout.text }}
        <DtHelpTip
          v-if="statusReadout.detail !== ''"
          :text="statusReadout.detail"
          label="查看绑定详情"
        />
      </DtNotice>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-twin {
  --twin-dock-control-height: 40px;
  --twin-dock-padding: 5px;

  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.dt-twin__title {
  position: absolute;
  margin: 0;
  max-width: calc(100% - 32px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
  color: var(--text-primary);
  font-family: var(--font-display);
  letter-spacing: 0.06em;
  text-shadow: var(--fx-glow-title);
}

.dt-twin__readout {
  position: absolute;
  right: 16px;
  bottom: var(--twin-bottom-inset, 12px);
  max-width: min(60%, 28rem);
  pointer-events: none;
}

.dt-twin__readout :deep(.dt-help-tip) {
  pointer-events: auto;
}

.dt-twin:has(:deep(.twin-scene__navigation--dock)) .dt-twin__readout {
  bottom: calc(
    var(--twin-bottom-inset, 12px) + var(--twin-dock-control-height) + 2 *
      var(--twin-dock-padding) + 10px
  );
}

.dt-twin:has(:deep(.twin-effect-ctl:not(.twin-effect-ctl--inline)))
  .dt-twin__readout {
  bottom: calc(
    max(var(--twin-bottom-inset, 12px), var(--twin-public-bottom-inset, 12px)) +
      44px
  );
}
</style>
