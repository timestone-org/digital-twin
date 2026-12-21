<script setup lang="ts">
/**
 * @fileoverview 节点渲染组件，负责节点根容器位姿、CSS 变量注入、交互态与变体求值及图元树渲染。
 */
import { computed, ref, useId } from 'vue'

import { twin2dIconUrl } from '../assets'
import { sanitizeCssValue } from '../cssValue'
import { injectVars } from '../paintCommon'
import { centerBoxOf, nodeTransformCss } from '../transform'
import { applyVariants, nodeFields } from '../variants'
import Twin2dPrimView from './Twin2dPrimView.vue'
import { flipHoverPopups } from './hoverPopupFlip'
import type { Twin2dSlotValues } from '../expr'
import type { Twin2dDefaultStatus, Twin2dState, Twin2dStatus } from '../kinds'
import type { Twin2dPaintCtx } from '../paintCommon'
import type { Twin2dIconResolver, Twin2dSlotRead } from '../paintText'
import type { Twin2dNode, Twin2dNodeStyle, Twin2dVariant } from '../types'
import type {
  Twin2dCondition,
  Twin2dPrim as Twin2dPrimNode,
  Twin2dRootPatch,
  Twin2dShadow,
} from '../typesPrim'
import type { Twin2dVariantCtx } from '../variants'

const NODE_PATCH_ID = '__node' // 节点级补丁标识
const STATUS_HIDDEN = 'hidden' // 隐藏状态哨兵值
const NO_STATUS = '' // 空状态哨兵值
const INHERITED_COLOR = 'currentColor' // 阴影默认继承色

// 恒成立的变体条件，用于无条件应用节点级补丁
const ALWAYS: Twin2dCondition = Object.freeze({
  kind: 'has',
  slots: [],
  mode: 'all',
})

/** 按槽键取口径与读数，与图元上的那一项同型。 */
type Twin2dSlotReader = (key: string) => Twin2dSlotRead | null

const props = withDefaults(
  defineProps<{
    /** 节点实例。 */
    node: Twin2dNode
    /** 该节点用的样式（文档 ∪ 预置库，调用方合并好）。 */
    nodeStyle: Twin2dNodeStyle
    /** 数据线上的状态覆盖；null 表示不覆盖静态状态。 */
    status?: Twin2dStatus | null
    /** 外部交互态集合。 */
    states?: readonly Twin2dState[]
    /** 槽位键到实时读数的映射。 */
    slotValues?: Twin2dSlotValues
    /** 按槽键读取槽位定义与实时读数的回调。 */
    readSlot?: Twin2dSlotReader
    /** 素材图标地址解析函数。 */
    resolveIcon?: Twin2dIconResolver
    /** SVG 局部 id 前缀。 */
    idPrefix?: string
    /** 是否响应指针悬停自动进入 hover 交互态；样式编辑画布可关闭以避免遮挡与跳动。 */
    trackHover?: boolean
  }>(),
  {
    status: null,
    states: () => [],
    slotValues: () => new Map<string, unknown>(),
    trackHover: true,
  },
)

const hovered = ref(false)
const rootEl = ref<HTMLElement | null>(null)

/** 处理指针进入节点，调整悬浮卡朝向并开启悬停态。 */
function handleEnter(): void {
  if (!props.trackHover) return
  if (rootEl.value !== null) flipHoverPopups(rootEl.value)
  hovered.value = true
}

const instanceId = useId()

/**
 * 将阴影配置格式化为 CSS box-shadow 值。
 * @param shadow 阴影配置
 */
function shadowCss(shadow: Twin2dShadow): string {
  const color = sanitizeCssValue(shadow.color, INHERITED_COLOR)
  const geom = `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.spread}px`
  return shadow.inset ? `inset ${geom} ${color}` : `${geom} ${color}`
}

/**
 * 合成节点根元素的 CSS transform 字符串。
 * @param node 节点实例
 * @param root 变体产出的节点根覆盖
 */
function rootTransform(node: Twin2dNode, root: Twin2dRootPatch): string {
  const parts: string[] = []
  if (root.lift !== undefined) parts.push(`translateY(${-root.lift}px)`)
  parts.push(nodeTransformCss(node))
  if (root.scale !== undefined) parts.push(`scale(${root.scale})`)
  return parts.join(' ')
}

const slotReader = computed<Twin2dSlotReader>(
  () => props.readSlot ?? (() => null),
)

const iconResolver = computed<Twin2dIconResolver>(
  () => props.resolveIcon ?? twin2dIconUrl,
)

const status = computed<Twin2dDefaultStatus>(() => {
  if (props.status !== null) return props.status
  if (props.node.status !== NO_STATUS) return props.node.status
  return props.nodeStyle.defaultStatus
})

const variant = computed<Twin2dVariantCtx>(() => {
  const states = new Set<Twin2dState>(props.states)
  if (props.trackHover && hovered.value) states.add('hover')
  return {
    states,
    status: status.value === STATUS_HIDDEN ? null : status.value,
    tags: new Map(Object.entries(props.node.tags)),
    slots: props.slotValues,
    fields: nodeFields(props.node),
  }
})

const applied = computed(() => {
  const nodePatch: Twin2dVariant = {
    id: NODE_PATCH_ID,
    when: ALWAYS,
    patch: props.node.patch,
    rootPatch: {},
  }
  return applyVariants(
    [...props.nodeStyle.prims, ...props.node.layers],
    [nodePatch, ...props.nodeStyle.variants],
    variant.value,
  )
})

const prims = computed<readonly Twin2dPrimNode[]>(() => applied.value.prims)

const box = computed(() => centerBoxOf(props.node, props.nodeStyle.size))

const ctx = computed<Twin2dPaintCtx>(() => ({
  node: props.node,
  boxW: box.value.w,
  boxH: box.value.h,
  idPrefix: props.idPrefix ?? instanceId,
}))

const rootStyle = computed<Record<string, string>>(() => {
  const root = applied.value.root
  const style: Record<string, string> = {
    ...injectVars(props.node, props.nodeStyle, root.accent ?? '', status.value),
    left: '0',
    top: '0',
    width: `${box.value.w}px`,
    height: `${box.value.h}px`,
    transform: rootTransform(props.node, root),
  }
  if (root.z !== undefined) style['z-index'] = String(root.z)
  if (root.shadows !== undefined) {
    style['box-shadow'] = root.shadows.map(shadowCss).join(', ')
  }
  const border = sanitizeCssValue(root.borderColor, '')
  if (border !== '') style['border-color'] = border
  return style
})

const rootClasses = computed(() => ['t2-node', `t2-node--${status.value}`])
</script>

<template>
  <div
    ref="rootEl"
    :class="rootClasses"
    :style="rootStyle"
    data-test="node"
    :data-id="node.id"
    :data-status="status"
    @mouseenter="handleEnter"
    @mouseleave="hovered = false"
  >
    <Twin2dPrimView
      v-for="prim in prims"
      :key="prim.id"
      :prim="prim"
      :ctx="ctx"
      :variant="variant"
      :read-slot="slotReader"
      :resolve-icon="iconResolver"
    />
  </div>
</template>
