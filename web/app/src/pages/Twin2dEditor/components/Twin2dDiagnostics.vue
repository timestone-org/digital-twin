<script setup lang="ts">
/**
 * @fileoverview 2D 孪生配置诊断清单面板，按严重度汇总并列出配置问题及载入丢弃项，
 * 支持点击可定位的问题条目跳转到对应实体。
 */
import { idOf, isRecord, toArray } from '@dt/twin2d'
import type { Twin2dIssue, Twin2dIssueCode, Twin2dIssueLevel } from '@dt/twin2d'
import { DtEmpty, DtIcon, DtTag } from '@dt/ui'
import { computed } from 'vue'

import { twin2dScan } from '../scripts/twin2dIssues'
import type { Twin2dEntityKind, Twin2dSelection } from '../scripts/types'

const props = defineProps<{
  config: unknown
  loadDrops?: readonly Twin2dIssue[]
}>()

const emit = defineEmits<{
  select: [target: Twin2dIssueTarget]
}>()

/** 诊断路径可定位的实体类别。 */
type Twin2dIssueKind = Extract<
  Twin2dEntityKind,
  'nodes' | 'edges' | 'marks' | 'styles'
>

/** 诊断项点击跳转的目标选中对象。 */
type Twin2dIssueTarget = Exclude<Twin2dSelection, { kind: 'canvas' }>

/** 诊断列表行数据。 */
interface Twin2dIssueRow {
  key: string
  issue: Twin2dIssue
  target: Twin2dIssueTarget | null
}

/** 诊断严重度的展示样式配置。 */
interface Twin2dLevelLook {
  icon: string
  tone: string
  tag: 'danger' | 'warning'
  text: string
}

// 支持跳转定位的诊断实体集合
const TARGET_KINDS: readonly Twin2dIssueKind[] = [
  'nodes',
  'edges',
  'marks',
  'styles',
]

const AT_HEAD = /^([a-zA-Z]+)\[(\d+)\]/ // 匹配诊断路径首段的集合名与下标

// 诊断问题编码对应的短标签
const ISSUE_LABELS: Readonly<Record<Twin2dIssueCode, string>> = {
  'dangling-style': '样式找不到',
  'dangling-port': '端口找不到',
  'dangling-slot': '槽位找不到',
  'dangling-prim': '图元属性覆盖失效',
  'dangling-variant-prim': '变体补丁落空',
  'dangling-gradient': '渐变找不到',
  'dangling-icon-name': '图标名找不到',
  'dangling-sprite': '内置图标找不到',
  'waypoint-out-of-canvas': '拐点在画布外',
  'node-out-of-canvas': '节点在画布外',
  'prim-too-deep': '图元树过深',
  'dropped-node': '节点被丢掉',
  'dropped-edge': '连线被丢掉',
  'dropped-mark': '标注被丢掉',
  'dropped-prim': '图元被丢掉',
  'dropped-slot': '槽位被丢掉',
  'dropped-port': '端口被丢掉',
  'dropped-variant': '变体被丢掉',
}

// 诊断严重度对应的图标与标签配置
const LEVEL_LOOK: Readonly<Record<Twin2dIssueLevel, Twin2dLevelLook>> = {
  error: {
    icon: 'alert-triangle',
    tone: 'text-state-danger',
    tag: 'danger',
    text: '画不出来',
  },
  warn: {
    icon: 'alert-circle',
    tone: 'text-state-warning',
    tag: 'warning',
    text: '与配置不符',
  },
}

const scan = computed(() => twin2dScan(props.config))

const issues = computed<readonly Twin2dIssue[]>(() => scan.value.issues)

const loadDropIssues = computed<readonly Twin2dIssue[]>(() =>
  (props.loadDrops ?? []).map((issue) => ({
    ...issue,
    message: `${issue.message}（载入时已丢弃，保存后将永久消失）`,
  })),
)

/**
 * 解析诊断路径中的实体集合类别。
 * @param text 路径首段集合名
 */
function kindOf(text: string): Twin2dIssueKind | null {
  return TARGET_KINDS.find((kind) => kind === text) ?? null
}

/**
 * 读取当前有效配置中指定位置的实体标识。
 * @param kind 实体集合类别
 * @param index 集合内下标
 */
function liveIdAt(kind: Twin2dIssueKind, index: number): string {
  const rows: readonly { id: string }[] = scan.value.live[kind]
  return rows[index]?.id ?? ''
}

/**
 * 读取原始配置中指定位置的实体标识。
 * @param kind 实体集合类别
 * @param index 集合内下标
 */
function rawIdAt(kind: Twin2dIssueKind, index: number): string {
  const source = isRecord(props.config) ? props.config : {}
  const row = toArray(source[kind])[index]
  return isRecord(row) ? idOf(row.id) : ''
}

/**
 * 根据诊断字段路径解析可安全跳转的目标实体。
 * @param at 诊断字段路径
 */
function targetOf(at: string): Twin2dIssueTarget | null {
  const [, rawKind = '', rawIndex = ''] = AT_HEAD.exec(at) ?? []
  const kind = kindOf(rawKind)
  const index = Number.parseInt(rawIndex, 10)
  if (kind === null || !Number.isInteger(index)) return null
  const id = rawIdAt(kind, index)
  return id !== '' && liveIdAt(kind, index) === id ? { kind, id } : null
}

const rows = computed<readonly Twin2dIssueRow[]>(() => [
  ...issues.value.map((issue, order) => ({
    key: `${order}:${issue.code}:${issue.at}`,
    issue,
    target: targetOf(issue.at),
  })),
  ...loadDropIssues.value.map((issue, order) => ({
    key: `load:${order}:${issue.code}:${issue.at}`,
    issue,
    target: null,
  })),
])

const counts = computed(() =>
  Object.entries(LEVEL_LOOK)
    .map(([level, look]) => ({
      key: level,
      look,
      total: rows.value.filter((row) => row.issue.level === level).length,
    }))
    .filter((entry) => entry.total > 0),
)

/**
 * 选中可定位的诊断行并触发跳转。
 * @param row 诊断列表行数据
 */
function pick(row: Twin2dIssueRow): void {
  if (row.target !== null) emit('select', row.target)
}
</script>

<template>
  <div class="flex flex-col gap-1.5" data-test="twin2d-diagnostics">
    <DtEmpty
      v-if="rows.length === 0"
      size="inline"
      icon="check"
      title="没有发现配置问题"
      hint="列出无效引用、加载时忽略的配置项及越界拐点。"
      data-test="diagnostics-empty"
    />
    <div v-else class="flex items-center gap-1.5 text-3xs text-text-disabled">
      <span data-test="diagnostics-total">{{ rows.length }} 条问题</span>
      <DtTag
        v-for="entry in counts"
        :key="entry.key"
        size="sm"
        :intent="entry.look.tag"
        >{{ entry.look.text }} {{ entry.total }}</DtTag
      >
    </div>
    <button
      v-for="row in rows"
      :key="row.key"
      type="button"
      class="flex w-full flex-col gap-0.5 rounded-[var(--radius-sm)] border border-border-subtle px-2 py-1.5 text-left text-2xs text-text-secondary enabled:hover:border-accent-primary enabled:hover:text-text-primary disabled:cursor-default"
      data-test="diagnostics-row"
      :data-code="row.issue.code"
      :data-level="row.issue.level"
      :title="`${row.issue.at}：${row.issue.message}`"
      :disabled="row.target === null"
      @click="pick(row)"
    >
      <span
        class="flex items-center gap-1"
        :class="LEVEL_LOOK[row.issue.level].tone"
      >
        <DtIcon :name="LEVEL_LOOK[row.issue.level].icon" :size="12" />
        <span class="font-medium">{{ ISSUE_LABELS[row.issue.code] }}</span>
        <span
          class="min-w-0 flex-1 truncate text-3xs text-text-disabled"
          data-test="diagnostics-at"
          >{{ row.issue.at }}</span
        >
      </span>
      <span>{{ row.issue.message }}</span>
    </button>
  </div>
</template>
