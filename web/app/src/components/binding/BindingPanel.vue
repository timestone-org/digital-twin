<script setup lang="ts">
/** @fileoverview 通用数据绑点面板组件，根据槽声明与当前绑定渲染槽位编辑器、数组行组及筛选控件。 */
import type {
  BindingPayload,
  BindingRowLabel,
  BindingSpec,
} from '@dt/contracts'
import {
  DtButton,
  DtEmpty,
  DtHelpTip,
  DtIcon,
  DtIconButton,
  DtInput,
  DtTag,
} from '@dt/ui'
import { computed, ref } from 'vue'

import {
  arrayRowCount,
  slotGroups,
  type BindingSlotGroup,
} from '@/features/dashboard/bindingSlots'
import BindingSlotEditor from './BindingSlotEditor.vue'

const props = defineProps<{
  /** 需要渲染的绑定槽声明列表。 */
  specs: readonly BindingSpec[]
  /** 当前绑定配置列表。 */
  bindings: readonly BindingPayload[]
  /** 数组槽各行的显示名称与标识，键为该行首个子槽的 fieldKey。 */
  rowLabels?: Readonly<Record<string, BindingRowLabel>> | undefined
  /** 各数组槽对应的实体行数，键为槽键；超出部分仍展示为孤行。 */
  rowCounts?: Readonly<Record<string, number>> | undefined
  /** 各槽允许展示的行号白名单，键为槽键。 */
  visibleRows?: Readonly<Record<string, readonly number[]>> | undefined
}>()

const emit = defineEmits<{
  write: [binding: BindingPayload]
  drop: [fieldKey: string]
  bind: [fieldKey: string]
  pick: [fieldKey: string]
  addRow: [slotKey: string]
  removeRow: [slotKey: string, rowIndex: number]
}>()

/** 面板上的绑定行组定义。 */
interface PanelGroup extends BindingSlotGroup {
  /** 关联实体标识，为空时表示无实体标识。 */
  entityId: string
  /** 当前行是否缺少对应实体。 */
  isOrphan: boolean
  /** 当前行是否允许删除。 */
  canRemove: boolean
}

/** 绑定槽渲染分组定义。 */
interface SlotSection {
  spec: BindingSpec
  /** 行数是否由实体数量固定。 */
  isPinned: boolean
  groups: readonly PanelGroup[]
}

/**
 * 获取分组首个子槽对应的行标签信息。
 * @param group 绑定槽分组
 */
function labelOf(group: BindingSlotGroup): BindingRowLabel | undefined {
  const first = group.rows[0]
  return first === undefined ? undefined : props.rowLabels?.[first.fieldKey]
}

/**
 * 计算数组槽应渲染的行数。
 * @param spec 绑定槽声明
 * @param pinned 固定的实体行数
 */
function rowCountOf(spec: BindingSpec, pinned: number | undefined): number {
  const loose = arrayRowCount(props.bindings, spec.key)
  return pinned === undefined ? loose : Math.max(pinned, loose)
}

// 普通槽的默认行属性
const PLAIN_ROW = { entityId: '', isOrphan: false, canRemove: false } as const

/**
 * 补全分组的标题、实体标识、孤行标记与可删除状态。
 * @param group 原始绑定槽分组
 * @param pinned 固定的实体行数
 */
function groupOf(
  group: BindingSlotGroup,
  pinned: number | undefined,
): PanelGroup {
  if (group.title === null) return { ...group, ...PLAIN_ROW }
  const label = labelOf(group)
  const isOrphan = pinned !== undefined && (group.rowIndex ?? 0) >= pinned
  return {
    ...group,
    title: label?.title ?? group.title,
    entityId: label?.id ?? '',
    isOrphan,
    canRemove: pinned === undefined || isOrphan,
  }
}

/**
 * 生成指定绑定槽的完整渲染行组列表。
 * @param spec 绑定槽声明
 * @param pinned 固定的实体行数
 */
function groupsOf(spec: BindingSpec, pinned: number | undefined): PanelGroup[] {
  return slotGroups(spec, rowCountOf(spec, pinned)).map((group) =>
    groupOf(group, pinned),
  )
}

/**
 * 按可见行号白名单过滤分组列表。
 * @param spec 绑定槽声明
 * @param groups 候选分组列表
 */
function keepRows(spec: BindingSpec, groups: PanelGroup[]): PanelGroup[] {
  const allowed = props.visibleRows?.[spec.key]
  if (allowed === undefined) return groups
  return groups.filter((group) => allowed.includes(group.rowIndex ?? 0))
}

const sections = computed<SlotSection[]>(() =>
  props.specs
    .filter(
      (spec) =>
        props.visibleRows === undefined || spec.key in props.visibleRows,
    )
    .map((spec) => {
      const pinned = props.rowCounts?.[spec.key]
      return {
        spec,
        isPinned: pinned !== undefined,
        groups: keepRows(spec, groupsOf(spec, pinned)),
      }
    }),
)

/** 按可见行号筛选后是否无任何可绑定行。 */
const isFilteredEmpty = computed(
  () =>
    props.visibleRows !== undefined &&
    props.specs.length > 0 &&
    sections.value.every((section) => section.groups.length === 0),
)

const EMPTY_COLLAPSE_MIN = 2 // 默认折叠空钉定数组槽的最小数量
const FILTER_BAR_MIN_GROUPS = 5 // 显示筛选栏的最小行组数量

const searchQuery = ref('')
const unboundOnly = ref(false)
const showEmptySections = ref(false)

const siblingKeys = computed(() =>
  props.bindings.map((binding) => binding.fieldKey),
)

/**
 * 返回除指定字段外的同节点其它已绑定字段键。
 * @param fieldKey 当前字段键
 */
function siblingKeysFor(fieldKey: string): string[] {
  return siblingKeys.value.filter((key) => key !== fieldKey)
}

/**
 * 查找指定字段键对应的绑定记录。
 * @param fieldKey 目标字段键
 */
function bindingOf(fieldKey: string): BindingPayload | null {
  return props.bindings.find((item) => item.fieldKey === fieldKey) ?? null
}

const totalGroups = computed(() =>
  sections.value.reduce((sum, section) => sum + section.groups.length, 0),
)

const showFilterBar = computed(
  () =>
    totalGroups.value >= FILTER_BAR_MIN_GROUPS ||
    searchQuery.value.trim() !== '' ||
    unboundOnly.value,
)

const isFilterActive = computed(
  () => searchQuery.value.trim() !== '' || unboundOnly.value,
)

/**
 * 判断槽位分组是否为空的固定行数数组槽。
 * @param section 槽位分组
 */
function isEmptyPinnedSection(section: SlotSection): boolean {
  return (
    section.isPinned &&
    section.spec.isArray === true &&
    section.groups.length === 0
  )
}

/**
 * 判断分组是否满足当前搜索词与未绑定筛选条件。
 * @param section 所属槽位分组
 * @param group 待判断的绑定行组
 * @param needle 小写检索关键词
 */
function groupMatches(
  section: SlotSection,
  group: PanelGroup,
  needle: string,
): boolean {
  if (unboundOnly.value) {
    const hasUnbound = group.rows.some(
      (row) => bindingOf(row.fieldKey) === null,
    )
    if (!hasUnbound) return false
  }
  if (needle === '') return true
  const haystacks = [
    section.spec.label,
    group.title ?? '',
    group.entityId,
    ...group.rows.flatMap((row) => [
      row.spec.label,
      row.fieldKey,
      bindingOf(row.fieldKey)?.nodeKey ?? '',
    ]),
  ]
  return haystacks.some((item) => item.toLowerCase().includes(needle))
}

const partitioned = computed<{
  primary: SlotSection[]
  collapsedEmpty: SlotSection[]
}>(() => {
  const all = sections.value
  const nonEmpty = all.filter((section) => !isEmptyPinnedSection(section))
  const emptyPinned = all.filter((section) => isEmptyPinnedSection(section))
  const shouldCollapseEmpty =
    nonEmpty.length > 0 && emptyPinned.length >= EMPTY_COLLAPSE_MIN
  const primary = shouldCollapseEmpty ? nonEmpty : all
  const collapsedEmpty = shouldCollapseEmpty ? emptyPinned : []

  const needle = searchQuery.value.trim().toLowerCase()
  if (!isFilterActive.value) {
    return { primary, collapsedEmpty }
  }
  const filtered = primary
    .map((section) => ({
      ...section,
      groups: section.groups.filter((group) =>
        groupMatches(section, group, needle),
      ),
    }))
    .filter((section) => section.groups.length > 0)
  return { primary: filtered, collapsedEmpty: [] }
})

const emptySummaryNames = computed(() =>
  partitioned.value.collapsedEmpty
    .map((section) => section.spec.label)
    .join('、'),
)

/** 清空槽位搜索词与未绑定筛选状态。 */
function clearSlotFilters(): void {
  searchQuery.value = ''
  unboundOnly.value = false
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3 overflow-y-auto">
    <DtEmpty
      v-if="specs.length === 0"
      icon="activity"
      title="无需数据绑定"
      hint="此模块未声明数据槽。"
    />
    <DtEmpty
      v-else-if="isFilteredEmpty"
      icon="activity"
      title="暂无可绑定字段"
      hint="请先为所选对象添加字段，或切换至“全部”。"
    />
    <template v-else>
      <div
        v-if="showFilterBar"
        class="flex shrink-0 items-center gap-1.5"
        data-test="binding-filter-bar"
      >
        <DtInput
          v-model="searchQuery"
          class="min-w-0 flex-1"
          size="sm"
          clearable
          placeholder="筛选槽位 / 字段 / 点位…"
          aria-label="筛选绑定槽位"
          data-test="binding-search"
        />
        <DtButton
          size="sm"
          :variant="unboundOnly ? 'soft' : 'outline'"
          :intent="unboundOnly ? 'primary' : 'neutral'"
          :aria-pressed="unboundOnly"
          data-test="binding-unbound-only"
          @click="unboundOnly = !unboundOnly"
        >
          仅未绑
        </DtButton>
      </div>

      <DtEmpty
        v-if="isFilterActive && partitioned.primary.length === 0"
        icon="search"
        title="没有匹配的绑定槽位"
        data-test="binding-filter-empty"
      >
        <DtButton size="sm" variant="soft" @click="clearSlotFilters">
          清除筛选
        </DtButton>
      </DtEmpty>

      <section
        v-for="section in partitioned.primary"
        :key="section.spec.key"
        class="flex flex-col gap-2 rounded border border-border-subtle p-2"
      >
        <header
          v-if="section.spec.isArray || section.spec.isRequired"
          class="flex items-center gap-2"
        >
          <span
            v-if="section.spec.isArray"
            class="flex-1 truncate text-xs text-text-primary"
          >
            {{ section.spec.label }}
          </span>
          <DtTag v-if="section.spec.isRequired" size="sm" intent="warning">
            必绑
          </DtTag>
          <DtIconButton
            v-if="section.spec.isArray && !section.isPinned"
            size="sm"
            variant="outline"
            intent="primary"
            icon="plus"
            label="新增一行"
            @click="emit('addRow', section.spec.key)"
          />
        </header>

        <DtEmpty
          v-if="section.spec.isArray && section.groups.length === 0"
          size="inline"
          title="暂无可绑定的数据行"
        />

        <div
          v-for="group in section.groups"
          :key="group.rowIndex ?? section.spec.key"
          class="flex flex-col gap-2"
        >
          <div
            v-if="group.title !== null"
            class="flex items-start justify-between gap-2"
          >
            <div class="flex min-w-0 items-center gap-1">
              <span class="min-w-0 truncate text-2xs text-text-disabled">
                {{ group.title }}
              </span>
              <DtHelpTip
                v-if="group.entityId !== ''"
                :text="`实体标识：${group.entityId}`"
                :label="`${group.title ?? '绑定行'}实体标识`"
              />
              <span v-if="group.isOrphan" class="text-2xs text-state-danger">
                没有对应实体，该行不会参与取值
              </span>
            </div>
            <DtButton
              v-if="group.canRemove"
              size="sm"
              variant="ghost"
              intent="danger"
              icon="trash"
              aria-label="删除数据行"
              @click="emit('removeRow', section.spec.key, group.rowIndex ?? 0)"
            />
          </div>
          <BindingSlotEditor
            v-for="row in group.rows"
            :key="row.fieldKey"
            :row="row"
            :binding="bindingOf(row.fieldKey)"
            :sibling-keys="siblingKeysFor(row.fieldKey)"
            @write="emit('write', $event)"
            @drop="emit('drop', $event)"
            @bind="emit('bind', $event)"
            @pick="emit('pick', $event)"
          />
        </div>
      </section>

      <div
        v-if="partitioned.collapsedEmpty.length > 0"
        class="flex flex-col gap-2"
        data-test="empty-sections-group"
      >
        <button
          type="button"
          class="flex w-full items-center gap-1.5 rounded border border-dashed border-border-subtle px-2.5 py-1.5 text-left text-2xs text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
          :aria-expanded="showEmptySections"
          data-test="toggle-empty-sections"
          @click="showEmptySections = !showEmptySections"
        >
          <DtIcon
            :name="showEmptySections ? 'chevron-down' : 'chevron-right'"
            :size="12"
            class="shrink-0"
          />
          <span class="min-w-0 flex-1 truncate" :title="emptySummaryNames">
            {{ showEmptySections ? '收起' : '其他' }}
            {{ partitioned.collapsedEmpty.length }} 类空槽位（{{
              emptySummaryNames
            }}）
          </span>
        </button>

        <template v-if="showEmptySections">
          <section
            v-for="section in partitioned.collapsedEmpty"
            :key="section.spec.key"
            class="flex flex-col gap-2 rounded border border-border-subtle p-2"
          >
            <header class="flex items-center gap-2">
              <span class="flex-1 truncate text-xs text-text-primary">
                {{ section.spec.label }}
              </span>
              <DtTag v-if="section.spec.isRequired" size="sm" intent="warning">
                必绑
              </DtTag>
            </header>
            <DtEmpty size="inline" title="暂无可绑定的数据行" />
          </section>
        </template>
      </div>
    </template>
  </div>
</template>
