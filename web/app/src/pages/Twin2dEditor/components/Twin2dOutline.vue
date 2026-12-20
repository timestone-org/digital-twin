<script setup lang="ts">
/**
 * @fileoverview 左栏大纲面板，展示节点、连线、标注与样式四段可折叠列表及对应批量操作。
 */
import type { Pt, Twin2dConfig, Twin2dMarkKind } from '@dt/twin2d'
import { DtButton, DtEmpty, DtIcon } from '@dt/ui'
import { computed, ref } from 'vue'

import { duplicateEdges, orderEdges, removeEdges } from '../scripts/edgeOps'
import type {
  Twin2dEditorSelection,
  Twin2dPickKind,
  Twin2dStyleKind,
} from '../scripts/editorSelection'
import {
  addMark,
  duplicateMarks,
  orderMarks,
  removeMarks,
} from '../scripts/markOps'
import { duplicateNodes, orderNodes, removeNodes } from '../scripts/nodeOps'
import type {
  Twin2dAdded,
  Twin2dCopied,
  Twin2dOrderMove,
} from '../scripts/nodeOps'
import {
  TWIN_2D_OUTLINE_ICONS,
  twin2dOutlineRows,
} from '../scripts/outlineRows'
import type { Twin2dOutlineRow } from '../scripts/outlineRows'
import {
  duplicateEdgeStyle,
  duplicateNodeStyle,
  removeEdgeStyle,
  removeNodeStyle,
  twin2dEdgeStyleOrigin,
  twin2dEdgeStyleUsage,
  twin2dNodeStyleOrigin,
  twin2dNodeStyleUsage,
} from '../scripts/styleOps'
import type { Twin2dStyleOrigin } from '../scripts/styleOps'
import { TWIN_2D_ENTITY_LABELS } from '../scripts/types'
import OutlineRow from './OutlineRow.vue'

/** 动作条上的一枚键。 */
interface RowAction {
  key: string
  label: string
  icon: string
  danger: boolean
  run: () => void
}

/** 样式那一段的一条：一行，加它自己那两枚动作键。 */
interface StyleEntry {
  row: Twin2dOutlineRow
  actions: readonly RowAction[]
}

/** 大纲的一段。 */
interface OutlineSection {
  key: string
  label: string
  icon: string
  empty: string
  hint: string
  rows: readonly Twin2dOutlineRow[]
  /** 动作条左边那句话，说清这几枚键对谁生效。 */
  scope: string
  actions: readonly RowAction[]
  /** 这一段的「新加」键；不随选中变，展开就在。 */
  adds: readonly RowAction[]
}

const props = defineProps<{
  /** 整份 2D 孪生配置；本层只读，改动一律整份上抛。 */
  config: Twin2dConfig
  /** 两条选中轴；画布与检查器共用同一份。 */
  selection: Twin2dEditorSelection
}>()

const emit = defineEmits<{
  /** 一次动作改出来的整份新配置，落一步撤销。 */
  change: [config: Twin2dConfig]
}>()

// 样式来源徽标文案映射
const ORIGIN_BADGES: Readonly<Record<Twin2dStyleOrigin, string>> = {
  builtin: '内置',
  override: '覆盖内置',
  custom: '自建',
  missing: '',
}

// 层序调整动作定义
const ORDER_MOVES: readonly {
  move: Twin2dOrderMove
  icon: string
  label: string
}[] = [
  { move: 'front', icon: 'align-top', label: '置顶' },
  { move: 'forward', icon: 'chevron-up', label: '上移一层' },
  { move: 'backward', icon: 'chevron-down', label: '下移一层' },
  { move: 'back', icon: 'align-bottom', label: '置底' },
]

// 新增标注按钮定义
const MARK_ADDS: readonly {
  kind: Twin2dMarkKind
  label: string
  icon: string
}[] = [
  { kind: 'rect', label: '辅助框', icon: 'square' },
  { kind: 'line', label: '辅助线', icon: 'minus' },
  { kind: 'text', label: '文字', icon: 'type' },
]

/** 收起来的那几段。 */
const collapsed = ref<Record<string, boolean>>({})

/**
 * 这一段是不是展开着。没记名的段一律展开。
 * @param key 段名
 */
function isOpen(key: string): boolean {
  return collapsed.value[key] !== true
}

/**
 * 折起或展开一段。
 * @param key 段名
 */
function toggle(key: string): void {
  collapsed.value = { ...collapsed.value, [key]: isOpen(key) }
}

/**
 * 复制指定类别下选中的实体并生成错开副本。
 * @param kind 实体类别
 * @param ids 选中的实体 id 列表
 */
function copyOf(kind: Twin2dPickKind, ids: readonly string[]): Twin2dCopied {
  const step = props.config.canvas.grid
  const at: Pt = { x: step, y: step }
  if (kind === 'nodes') return duplicateNodes(props.config, ids, at)
  if (kind === 'marks') return duplicateMarks(props.config, ids, at)
  return duplicateEdges(props.config, ids)
}

/**
 * 复制这一段选中的那一批，落定后选中转到副本上。
 * @param kind 这一类
 */
function onDuplicate(kind: Twin2dPickKind): void {
  const copied = copyOf(kind, props.selection.idsOf(kind))
  emit('change', copied.config)
  props.selection.selectMany(kind, copied.ids, false)
}

/**
 * 加一条标注，落定后选中它。
 * @param kind 标注哪一档
 */
function onAddMark(kind: Twin2dMarkKind): void {
  const added = addMark(props.config, kind)
  emit('change', added.config)
  if (added.id !== null) props.selection.select('marks', added.id)
}

/**
 * 删除指定类别下选中的实体。
 * @param kind 实体类别
 */
function onRemove(kind: Twin2dPickKind): void {
  const ids = props.selection.idsOf(kind)
  if (kind === 'nodes') emit('change', removeNodes(props.config, ids).config)
  else if (kind === 'marks')
    emit('change', removeMarks(props.config, ids).config)
  else emit('change', removeEdges(props.config, ids).config)
}

/**
 * 调这一段选中的那一批的层序。
 * @param kind 这一类
 * @param move 四档层序
 */
function onOrder(kind: Twin2dPickKind, move: Twin2dOrderMove): void {
  const ids = props.selection.idsOf(kind)
  if (kind === 'nodes') emit('change', orderNodes(props.config, ids, move))
  else if (kind === 'marks') emit('change', orderMarks(props.config, ids, move))
  else emit('change', orderEdges(props.config, ids, move))
}

/**
 * 构造单枚大纲动作按钮描述符。
 * @param key 动作标识
 * @param label 按钮可读名称
 * @param icon 按钮图标名
 * @param run 点击回调
 */
function action(
  key: string,
  label: string,
  icon: string,
  run: () => void,
): RowAction {
  return { key, label, icon, danger: key === 'remove', run }
}

/**
 * 画布那三段的动作条。
 * @param kind 这一类
 * @param label 这一段的名字，进按钮的可读名
 */
function pickActions(
  kind: Twin2dPickKind,
  label: string,
): readonly RowAction[] {
  const orders = ORDER_MOVES.map((order) =>
    action(order.move, order.label, order.icon, () =>
      onOrder(kind, order.move),
    ),
  )
  return [
    action('copy', `复制选中的${label}`, 'copy', () => onDuplicate(kind)),
    ...orders,
    action('remove', `删除选中的${label}`, 'trash', () => onRemove(kind)),
  ]
}

/**
 * 这个样式 id 的来路；两条轴各查各的库。
 * @param kind 哪条样式轴
 * @param id 样式 id
 */
function originOf(kind: Twin2dStyleKind, id: string): Twin2dStyleOrigin {
  return kind === 'styles'
    ? twin2dNodeStyleOrigin(props.config, id)
    : twin2dEdgeStyleOrigin(props.config, id)
}

/**
 * 生成样式删除动作的可读提示文案，包含当前引用数量。
 * @param kind 样式类别
 * @param id 样式 id
 */
function dropLabel(kind: Twin2dStyleKind, id: string): string {
  const used =
    kind === 'styles'
      ? twin2dNodeStyleUsage(props.config, id).length
      : twin2dEdgeStyleUsage(props.config, id).length
  return used === 0 ? '删除这份样式' : `删除这份样式（还有 ${used} 个在用）`
}

/**
 * 删一份节点样式；同 id 有内置兜底时删掉的只是那条覆盖。
 * @param config 当前配置
 * @param id 样式 id
 */
function dropNodeStyle(config: Twin2dConfig, id: string): Twin2dConfig {
  return removeNodeStyle(config, id).config
}

/**
 * 删一份连线样式；同 id 有预置兜底时删掉的只是那条覆盖。
 * @param config 当前配置
 * @param id 样式 id
 */
function dropEdgeStyle(config: Twin2dConfig, id: string): Twin2dConfig {
  return removeEdgeStyle(config, id).config
}

/**
 * 提交样式复制结果并聚焦到新副本。
 * @param kind 样式类别
 * @param added 复制结果
 */
function onStyleCopy(kind: Twin2dStyleKind, added: Twin2dAdded): void {
  emit('change', added.config)
  if (added.id !== null) props.selection.focusStyle(kind, added.id)
}

/**
 * 构建样式段中的单条展示项及其动作按钮。
 * @param kind 样式类别
 * @param style 样式对象
 * @param copy 复制样式的操作函数
 * @param drop 删除或恢复样式的操作函数
 */
function styleEntry<T extends { id: string; name: string }>(
  kind: Twin2dStyleKind,
  style: T,
  copy: (config: Twin2dConfig, source: T) => Twin2dAdded,
  drop: (config: Twin2dConfig, id: string) => Twin2dConfig,
): StyleEntry {
  const focus = props.selection.styleFocus.value
  const origin = originOf(kind, style.id)
  /** 删除或恢复当前样式并提交新配置。 */
  const away = (): void => emit('change', drop(props.config, style.id))
  return {
    row: {
      key: `${kind}:${style.id}`,
      title: style.name !== '' ? style.name : style.id,
      note: `${TWIN_2D_ENTITY_LABELS[kind]} · ${style.id}`,
      icon:
        kind === 'styles'
          ? TWIN_2D_OUTLINE_ICONS.nodes
          : TWIN_2D_OUTLINE_ICONS.edges,
      badge: ORIGIN_BADGES[origin],
      warn: false,
      selected: focus !== null && focus.kind === kind && focus.id === style.id,
      pick: () => props.selection.focusStyle(kind, style.id),
    },
    actions: [
      action('copy', '复制一份', 'copy', () =>
        onStyleCopy(kind, copy(props.config, style)),
      ),
      origin === 'override'
        ? action('restore', '恢复内置', 'refresh-cw', away)
        : action('remove', dropLabel(kind, style.id), 'trash', away),
    ],
  }
}

/** 样式那一段只列**文档里**那些：预置库整份在调色板里，不在大纲里重列一遍。 */
const styleEntries = computed<readonly StyleEntry[]>(() => [
  ...props.config.styles.map((style) =>
    styleEntry('styles', style, duplicateNodeStyle, dropNodeStyle),
  ),
  ...props.config.edgeStyles.map((style) =>
    styleEntry('edgeStyles', style, duplicateEdgeStyle, dropEdgeStyle),
  ),
])

/**
 * 画布那三段之一。
 * @param kind 这一类
 */
function pickSection(kind: Twin2dPickKind): OutlineSection {
  const label = TWIN_2D_ENTITY_LABELS[kind]
  const picked = props.selection.idsOf(kind).length
  return {
    key: kind,
    label,
    icon: TWIN_2D_OUTLINE_ICONS[kind],
    empty: `还没有${label}`,
    hint: kind === 'marks' ? '使用上方工具添加辅助框、辅助线或文字。' : '',
    rows: twin2dOutlineRows(props.config, props.selection, kind),
    scope: `选中 ${picked}`,
    actions: picked === 0 ? [] : pickActions(kind, label),
    adds:
      kind === 'marks'
        ? MARK_ADDS.map((entry) =>
            action(`add-${entry.kind}`, entry.label, entry.icon, () =>
              onAddMark(entry.kind),
            ),
          )
        : [],
  }
}

const sections = computed<readonly OutlineSection[]>(() => {
  const focused = styleEntries.value.find((entry) => entry.row.selected)
  return [
    pickSection('nodes'),
    pickSection('edges'),
    pickSection('marks'),
    {
      key: 'styles',
      label: '样式',
      icon: 'palette',
      empty: '暂无自定义样式',
      hint: '从调色板拖入节点并修改其样式后，修改结果将在此显示。',
      rows: styleEntries.value.map((entry) => entry.row),
      scope: '正在编辑',
      actions: focused?.actions ?? [],
      adds: [],
    },
  ]
})
</script>

<template>
  <div class="flex flex-col gap-2" data-test="twin2d-outline">
    <section v-for="section in sections" :key="section.key">
      <button
        type="button"
        class="flex w-full items-center gap-1 rounded px-1 py-1 text-left text-2xs text-text-secondary hover:bg-accent-primary/10"
        :aria-expanded="isOpen(section.key)"
        :data-test="`outline-toggle-${section.key}`"
        @click="toggle(section.key)"
      >
        <DtIcon
          :name="isOpen(section.key) ? 'chevron-down' : 'chevron-right'"
          :size="12"
        />
        <DtIcon :name="section.icon" :size="12" />
        <span class="truncate">{{ section.label }}</span>
        <span class="ml-auto text-text-disabled">{{
          section.rows.length
        }}</span>
      </button>

      <div
        v-if="isOpen(section.key) && section.adds.length > 0"
        class="flex flex-wrap items-center gap-0.5 px-1 pb-1"
        :data-test="`outline-adds-${section.key}`"
      >
        <DtButton
          v-for="entry in section.adds"
          :key="entry.key"
          size="xs"
          variant="ghost"
          intent="primary"
          icon="plus"
          :title="`加一条${entry.label}`"
          :data-test="`outline-${entry.key}`"
          @click="entry.run()"
        >
          {{ entry.label }}
        </DtButton>
      </div>

      <div
        v-if="isOpen(section.key) && section.actions.length > 0"
        class="flex items-center gap-0.5 px-1 pb-1 text-3xs text-text-disabled"
        :data-test="`outline-actions-${section.key}`"
      >
        <span class="mr-auto">{{ section.scope }}</span>
        <DtButton
          v-for="entry in section.actions"
          :key="entry.key"
          size="xs"
          variant="ghost"
          :intent="entry.danger ? 'danger' : 'primary'"
          :icon="entry.icon"
          :aria-label="entry.label"
          :title="entry.label"
          :data-test="`outline-${entry.key}-${section.key}`"
          @click="entry.run()"
        />
      </div>

      <template v-if="isOpen(section.key)">
        <DtEmpty
          v-if="section.rows.length === 0"
          size="inline"
          class="flex-wrap"
          :title="section.empty"
          :hint="section.hint"
          :data-test="`outline-empty-${section.key}`"
        />
        <OutlineRow
          v-for="row in section.rows"
          :key="row.key"
          :title="row.title"
          :note="row.note"
          :icon="row.icon"
          :badge="row.badge"
          :warn="row.warn"
          :selected="row.selected"
          :data-test="`outline-row-${row.key}`"
          @pick="row.pick($event)"
        />
      </template>
    </section>
  </div>
</template>
