<script setup lang="ts">
/**
 * @fileoverview 绑点面板：按绑定槽声明自动摆槽位，数组槽摆成 N 行，
 * 行名与行 id 可由调用方按 `fieldKey` 指定。
 *
 * ⚠ 面板里没有任何模块类型字面量，也不认识「大屏节点」——入参只有
 * 「槽声明 + 当前绑定」两样。所以它既服务大屏编辑器的右栏，也服务孪生
 * 子编辑器的绑定页；将来任何一个自己持有绑定的编辑面都能直接装上
 * （DASHBOARD_DESIGN §5.2）。
 *
 * 数组槽有两种行数来源：不给 `rowCounts` 时行由用户手工增删（大屏右栏的老口径），
 * 给了就是**行与实体一一对应**，增删跟着实体走、面板上不摆增删键。
 */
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
  /** 要摆哪些槽位；空数组 = 这个面不取数。 */
  specs: readonly BindingSpec[]
  /** 当前这一份绑定。 */
  bindings: readonly BindingPayload[]
  /**
   * 数组槽每一行的名字与 id，键是该行第一个子槽的 `fieldKey`。
   * 不给就退回「第 N 行」。
   */
  rowLabels?: Readonly<Record<string, BindingRowLabel>> | undefined
  /**
   * 某个数组槽应有几行，键是槽键。给了就表示行与实体一一对应。
   * ⚠ 仍会把**超出这个行数**的存量绑定摆出来并标成孤行：藏起来的话，
   * 那几条绑定既看不见也删不掉，而它们永远喂不到任何东西。
   */
  rowCounts?: Readonly<Record<string, number>> | undefined
  /**
   * 只摆这些行，键是槽键、值是**行号**。不给就摆全部。
   *
   * ⚠ 收的是行号不是过滤后的行：数组绑定的 fieldKey 由行号拼出来，按过滤后的
   * 位置重新编号会让每一条绑定都改喂另一个实体。
   * ⚠ 表里没有的槽整段不摆——「这个槽一行都不看」与「这个槽还没给限定」是两件
   * 事，用空数组表达前者。
   */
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

/** 面板上的一组：标题、给人核对用的 id，与组内各行。 */
interface PanelGroup extends BindingSlotGroup {
  /** 与实体清单里逐字相同的标识；空串 = 这一组没有可核对的 id。 */
  entityId: string
  /** 这一行没有对应实体：绑了也喂不到任何东西，只能删。 */
  isOrphan: boolean
  /** 这一行摆不摆删除键。 */
  canRemove: boolean
}

interface SlotSection {
  spec: BindingSpec
  /** 行数跟着实体走，面板上不摆「新增一行」。 */
  isPinned: boolean
  groups: readonly PanelGroup[]
}

/** 一组对应的行标识；组的键是这一组第一个子槽的 `fieldKey`。 */
function labelOf(group: BindingSlotGroup): BindingRowLabel | undefined {
  const first = group.rows[0]
  return first === undefined ? undefined : props.rowLabels?.[first.fieldKey]
}

/** 一个数组槽摆几行：钉死的行数与存量绑定的行数取大者。 */
function rowCountOf(spec: BindingSpec, pinned: number | undefined): number {
  const loose = arrayRowCount(props.bindings, spec.key)
  return pinned === undefined ? loose : Math.max(pinned, loose)
}

/** 普通槽只有一组、没有组标题，也就没有行名、行 id 与增删。 */
const PLAIN_ROW = { entityId: '', isOrphan: false, canRemove: false } as const

function groupOf(
  group: BindingSlotGroup,
  pinned: number | undefined,
): PanelGroup {
  if (group.title === null) return { ...group, ...PLAIN_ROW }
  const label = labelOf(group)
  const isOrphan = pinned !== undefined && (group.rowIndex ?? 0) >= pinned
  return {
    ...group,
    // 调用方给了这一行的名字就用它，取不到才回落「第 N 行」
    title: label?.title ?? group.title,
    entityId: label?.id ?? '',
    isOrphan,
    // 行跟着实体走时只有孤行能删：删一行正常行只会让它后面的整体前移，
    // 于是那之后的每一条绑定都改喂前一个实体，而界面上看不出来
    canRemove: pinned === undefined || isOrphan,
  }
}

function groupsOf(spec: BindingSpec, pinned: number | undefined): PanelGroup[] {
  return slotGroups(spec, rowCountOf(spec, pinned)).map((group) =>
    groupOf(group, pinned),
  )
}

/** 这个槽此刻要摆哪几行；没有限定就是全摆。 */
function keepRows(spec: BindingSpec, groups: PanelGroup[]): PanelGroup[] {
  const allowed = props.visibleRows?.[spec.key]
  if (allowed === undefined) return groups
  return groups.filter((group) => allowed.includes(group.rowIndex ?? 0))
}

const sections = computed<SlotSection[]>(() =>
  props.specs
    // 限定表里没有的槽整段不摆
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

/**
 * 限定之后一行都不剩：要说出来，否则看着像面板没加载出来。
 * ⚠ 只认按对象筛过行的那一路：没筛时零行的数组槽要照常露出段头与「新增一行」，
 * 被这块空态盖掉的话第一条绑定永远加不上。
 */
const isFilteredEmpty = computed(
  () =>
    props.visibleRows !== undefined &&
    props.specs.length > 0 &&
    sections.value.every((section) => section.groups.length === 0),
)

/** 多槽位且存在 ≥ 2 个空钉定数组槽时默认折叠，避免前半屏被空占位块占满。 */
const EMPTY_COLLAPSE_MIN = 2
/** 槽位行组较多时自动露出检索栏与未绑定开关。 */
const FILTER_BAR_MIN_GROUPS = 5

const searchQuery = ref('')
const unboundOnly = ref(false)
const showEmptySections = ref(false)

const siblingKeys = computed(() =>
  props.bindings.map((binding) => binding.fieldKey),
)

function siblingKeysFor(fieldKey: string): string[] {
  return siblingKeys.value.filter((key) => key !== fieldKey)
}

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

function isEmptyPinnedSection(section: SlotSection): boolean {
  return (
    section.isPinned &&
    section.spec.isArray === true &&
    section.groups.length === 0
  )
}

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
          <!-- ⚠ 判 `!== null` 不判真假：行名给成空串时按真假判会把删除键一起藏掉，
               那一行就再也删不掉了 -->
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
