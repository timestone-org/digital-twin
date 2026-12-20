<script setup lang="ts">
/** @fileoverview 连线检查器，用于配置连线样式、走线、端点、拐点、标签及方向反转。 */
import type { DtSelectOption } from '@dt/contracts'
import {
  TWIN_2D_EDGE_PRESETS,
  TWIN_2D_EDGE_ROUTES,
  TWIN_2D_EDGE_ROW_SLOTS,
  edgeRowFieldKey,
  twin2dStyleResolver,
  uniqueBy,
} from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dEdge,
  Twin2dEdgeRoute,
  Twin2dEndpoint,
  Twin2dWaypoint,
} from '@dt/twin2d'
import {
  DtButton,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtSlider,
  DtSwitch,
} from '@dt/ui'
import { computed } from 'vue'

import { useKeyedObjectRows } from '@/composables/useKeyedObjectRows'

import { updateEdge } from '../../scripts/edgeOps'
import {
  TWIN_2D_PX_RANGE,
  TWIN_2D_UNIT_RANGE,
  twin2dRouteOptions,
} from '../../scripts/inspectorFields'
import { TWIN_2D_DEFAULT_SNAP } from '../../scripts/snapping'
import { insertWaypoint, removeWaypoint } from '../../scripts/waypointOps'
import ColorField from '../fields/ColorField.vue'

const props = defineProps<{ edge: Twin2dEdge; config: Twin2dConfig }>()
const {
  rows: waypointRows,
  keepKey,
  removeKey,
} = useKeyedObjectRows(() => props.edge.waypoints)

const emit = defineEmits<{
  /** 提交一次性配置变更。 */
  change: [Twin2dConfig]
  /** 提交可合并的连续配置变更。 */
  merge: [Twin2dConfig, string]
  /** 结束当前连续输入合并段。 */
  endMerge: []
  /** 进入指定连线样式的编辑界面。 */
  editEdgeStyle: [styleId: string]
}>()

/** 连线端点键名。 */
type EndKey = 'from' | 'to'

/** 拐点坐标轴键名。 */
type Axis = 'x' | 'y'

/** 连线端点局部更新补丁。 */
type EndPatch = Partial<Twin2dEndpoint>

/** 端点编辑表单项视图数据。 */
interface EndView {
  key: EndKey
  title: string
  end: Twin2dEndpoint
  ports: readonly DtSelectOption[]
}

// 走线方式显示文案
const ROUTE_LABELS: Readonly<Record<Twin2dEdgeRoute, string>> = {
  auto: '跟随样式',
  orthogonal: '正交折线',
  step: '阶梯折线',
  bezier: '贝塞尔曲线',
  straight: '直连',
}

// 未指定端口时的自动选项
const AUTO_PORT: DtSelectOption = { value: '', label: '自动（朝向对方中心）' }

// 起点与终点表单定义
const END_DEFS = [
  { key: 'from', title: '起点' },
  { key: 'to', title: '终点' },
] as const satisfies readonly { key: EndKey; title: string }[]

const FIRST_PERIM_T = 0.5 // 首次固定轮廓位置时的默认值

/**
 * 构造下拉选项项。
 * @param id 选项取值
 * @param name 选项显示名称
 */
function optionOf(id: string, name: string): DtSelectOption {
  return { value: id, label: name.trim() === '' ? id : name.trim() }
}

/**
 * 确保当前取值包含在下拉选项列表中。
 * @param options 原选项列表
 * @param current 当前取值
 */
function withCurrent(
  options: readonly DtSelectOption[],
  current: string,
): readonly DtSelectOption[] {
  if (current === '' || options.some((option) => option.value === current)) {
    return options
  }
  return [...options, { value: current, label: `失效：${current}` }]
}

/**
 * 提交当前连线的配置变更。
 * @param patch 待更新的连线字段
 * @param slot 连续输入合并标识
 */
function write(patch: Partial<Omit<Twin2dEdge, 'id'>>, slot?: string): void {
  const next = updateEdge(props.config, props.edge.id, patch)
  if (slot === undefined) emit('change', next)
  else emit('merge', next, `edge:${props.edge.id}:${slot}`)
}

/**
 * 更新指定端点的字段。
 * @param key 端点键名
 * @param patch 待更新的端点字段
 * @param slot 连续输入合并标识
 */
function writeEnd(key: EndKey, patch: EndPatch, slot?: string): void {
  const end: Twin2dEndpoint = { ...props.edge[key], ...patch }
  write(key === 'from' ? { from: end } : { to: end }, slot)
}

/** 可选连线样式下拉选项。 */
const styleOptions = computed<readonly DtSelectOption[]>(() =>
  withCurrent(
    uniqueBy(
      [...props.config.edgeStyles, ...TWIN_2D_EDGE_PRESETS],
      (style) => style.id,
    ).map((style) => optionOf(style.id, style.name)),
    props.edge.styleId,
  ),
)

const nodeOptions = computed<readonly DtSelectOption[]>(() =>
  props.config.nodes.map((node) => optionOf(node.id, node.label)),
)

/**
 * 获取指定节点可用的端口下拉选项。
 * @param nodeId 节点 ID
 */
function portOptions(nodeId: string): readonly DtSelectOption[] {
  const node = props.config.nodes.find((item) => item.id === nodeId)
  if (node === undefined) return []
  const style = twin2dStyleResolver(props.config)(node.styleId)
  if (style === null) return []
  return uniqueBy([...node.ports, ...style.ports], (port) => port.id).map(
    (port) => optionOf(port.id, port.name),
  )
}

const ends = computed<readonly EndView[]>(() =>
  END_DEFS.map((def) => {
    const end = props.edge[def.key]
    return {
      key: def.key,
      title: def.title,
      end,
      ports: withCurrent([AUTO_PORT, ...portOptions(end.nodeId)], end.portId),
    }
  }),
)

/**
 * 切换连线走线方式。
 * @param value 目标走线方式
 */
function pickRoute(value: string): void {
  const route = TWIN_2D_EDGE_ROUTES.find((item) => item === value)
  if (route !== undefined) write({ route })
}

/** 走线方式生效状态提示文案。 */
const routeHint = computed(() =>
  props.edge.waypoints.length === 0
    ? '拐点为空时才按这一档'
    : '有拐点，走线档不生效',
)

/** 当前连线对应的数据绑定键提示文案。 */
const bindingHint = computed(() => {
  const order = props.config.edges.findIndex((row) => row.id === props.edge.id)
  if (order < 0) return ''
  const keys = TWIN_2D_EDGE_ROW_SLOTS.map((slot) =>
    edgeRowFieldKey(order, slot),
  )
  return keys.join(' · ')
})

/**
 * 切换端点连接的节点并清空原端口及轮廓参数。
 * @param key 端点键名
 * @param nodeId 新节点 ID
 */
function pickNode(key: EndKey, nodeId: string): void {
  writeEnd(key, { nodeId, portId: '', t: null })
}

/**
 * 切换端点是否固定在轮廓位置。
 * @param key 端点键名
 * @param on 是否固定
 */
function pinPerim(key: EndKey, on: boolean): void {
  writeEnd(key, { t: on ? FIRST_PERIM_T : null })
}

/** 反转连线方向并同步调整拐点与标签位置。 */
function reverse(): void {
  write({
    from: props.edge.to,
    to: props.edge.from,
    waypoints: [...props.edge.waypoints].reverse(),
    labelAt: 1 - props.edge.labelAt,
  })
}

/** 计算新增拐点的默认坐标。 */
function newWaypointAt(): Twin2dWaypoint {
  const { canvas } = props.config
  const last = props.edge.waypoints.at(-1)
  if (last === undefined) return { x: canvas.width / 2, y: canvas.height / 2 }
  return { x: last.x + canvas.grid, y: last.y + canvas.grid }
}

/** 在末尾新增一个拐点。 */
function addWaypoint(): void {
  const snap = { ...TWIN_2D_DEFAULT_SNAP, grid: props.config.canvas.grid }
  write({
    waypoints: insertWaypoint(
      props.edge.waypoints,
      props.edge.waypoints.length,
      newWaypointAt(),
      snap,
    ),
  })
}

/**
 * 删除指定序号的拐点。
 * @param order 拐点序号
 */
function dropWaypoint(order: number): void {
  removeKey(order)
  write({ waypoints: removeWaypoint(props.edge.waypoints, order) })
}

/**
 * 更新指定拐点的单轴坐标。
 * @param order 拐点序号
 * @param axis 坐标轴键名
 * @param value 新坐标值
 */
function writeWaypoint(
  order: number,
  axis: Axis,
  value: number | undefined,
): void {
  const at = value ?? 0
  const waypoints = props.edge.waypoints.map((point, seat) =>
    seat === order ? keepKey(order, { ...point, [axis]: at }) : point,
  )
  write({ waypoints }, `wp:${order}:${axis}`)
}
</script>

<template>
  <div class="flex flex-col gap-4" @focusout="emit('endMerge')">
    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">外观</h3>
      <DtSelect
        :model-value="edge.styleId"
        :options="styleOptions"
        label="连线样式"
        size="sm"
        data-test="edge-style"
        @update:model-value="write({ styleId: $event })"
      />
      <DtButton
        size="xs"
        variant="soft"
        intent="primary"
        icon="palette"
        block
        data-test="edge-edit-style"
        @click="emit('editEdgeStyle', edge.styleId)"
      >
        可视化编辑此连线样式
      </DtButton>
      <DtSelect
        :model-value="edge.route"
        :options="twin2dRouteOptions(edge.route, ROUTE_LABELS)"
        :hint="routeHint"
        label="走线"
        size="sm"
        data-test="edge-route"
        @update:model-value="pickRoute($event)"
      />
      <ColorField
        :model-value="edge.accent"
        label="主色"
        hint="留空 = 用样式的强调色"
        @update:model-value="write({ accent: $event }, 'accent')"
      />
    </section>

    <section class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-xs font-medium text-text-secondary">两端</h3>
        <DtButton
          size="xs"
          variant="soft"
          intent="neutral"
          icon="refresh-cw"
          data-test="edge-reverse"
          @click="reverse"
        >
          反转方向
        </DtButton>
      </div>

      <div
        v-for="item in ends"
        :key="item.key"
        role="group"
        :aria-label="item.title"
        class="flex flex-col gap-1.5 rounded border border-border-subtle bg-surface-sunken p-2"
      >
        <span class="text-2xs text-text-secondary">{{ item.title }}</span>
        <DtSelect
          :model-value="item.end.nodeId"
          :options="nodeOptions"
          label="节点"
          size="sm"
          :data-test="`edge-node-${item.key}`"
          @update:model-value="pickNode(item.key, $event)"
        />
        <DtSelect
          :model-value="item.end.portId"
          :options="item.ports"
          label="端口"
          help="启用时，端点固定在指定的轮廓位置。关闭后使用所选端口。若选择自动定位或端口不存在，端点将位于朝向另一节点的轮廓上。"
          size="sm"
          :data-test="`edge-port-${item.key}`"
          @update:model-value="writeEnd(item.key, { portId: $event })"
        />
        <DtSwitch
          :model-value="item.end.t !== null"
          label="固定轮廓位置"
          size="sm"
          :data-test="`edge-pin-${item.key}`"
          @update:model-value="pinPerim(item.key, $event)"
        />
        <DtSlider
          v-if="item.end.t !== null"
          :model-value="item.end.t"
          :range="TWIN_2D_UNIT_RANGE"
          label="沿边参数 p"
          hint="从节点左上角顺时针定位。0.25 对应右上，0.5 对应右下，0.75 对应左下。"
          size="sm"
          :data-test="`edge-t-${item.key}`"
          @update:model-value="
            writeEnd(item.key, { t: $event }, `t:${item.key}`)
          "
        />
      </div>
    </section>

    <section class="flex flex-col gap-1.5">
      <h3 class="text-xs font-medium text-text-secondary">
        拐点（{{ edge.waypoints.length }}）
      </h3>
      <p
        v-if="edge.waypoints.length === 0"
        class="text-xs text-text-disabled"
        data-test="edge-waypoints-empty"
      >
        没有拐点，这条线按走线档自动走。
      </p>
      <div
        v-for="({ item: point, key }, order) in waypointRows"
        :key="key"
        class="flex items-end gap-1"
      >
        <DtNumberInput
          :model-value="point.x"
          :range="TWIN_2D_PX_RANGE"
          label="X"
          size="sm"
          :steppers="false"
          :data-test="`edge-wp-x-${order}`"
          @update:model-value="writeWaypoint(order, 'x', $event)"
        />
        <DtNumberInput
          :model-value="point.y"
          :range="TWIN_2D_PX_RANGE"
          label="Y"
          size="sm"
          :steppers="false"
          :data-test="`edge-wp-y-${order}`"
          @update:model-value="writeWaypoint(order, 'y', $event)"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除拐点"
          title="删除拐点"
          :data-test="`edge-wp-remove-${order}`"
          @click="dropWaypoint(order)"
        />
      </div>
      <DtButton
        size="sm"
        variant="soft"
        intent="neutral"
        icon="plus"
        block
        data-test="edge-wp-add"
        @click="addWaypoint"
      >
        新增拐点
      </DtButton>
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">标签</h3>
      <DtInput
        :model-value="edge.label"
        label="字面量"
        placeholder="留空 = 只显示绑定读数"
        size="sm"
        data-test="edge-label"
        @update:model-value="write({ label: $event }, 'label')"
      />
      <DtSlider
        :model-value="edge.labelAt"
        :range="TWIN_2D_UNIT_RANGE"
        label="沿线位置"
        hint="0..1 沿折线弧长，0.5 是中点"
        size="sm"
        data-test="edge-label-at"
        @update:model-value="write({ labelAt: $event }, 'labelAt')"
      />
      <p
        v-if="bindingHint !== ''"
        class="text-2xs text-text-disabled"
        data-test="edge-binding-hint"
      >
        活跃态 / 流向 / 标签读数在绑点面板上接这三行：{{ bindingHint }}
      </p>
    </section>
  </div>
</template>
