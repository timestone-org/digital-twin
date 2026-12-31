<script lang="ts">
/**
 * @fileoverview 信息列表模块主渲染组件，负责行数据组装、分组切换、迟滞保留、自动滚动与空态展示。
 */

const ALL_TAB = '' // 页签模式下代表全部行的键
const ALL_TAB_LABEL = '全部' // 全部页签的显示文案
const OTHER_GROUP = '其它' // 未配置分组行的默认归属名
</script>

<script setup lang="ts">
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { readText, readTrimmedText } from '../../shared/config'
import { rowClickEmitter } from '../../shared/interaction'
import ModulePanel from '../../shared/ModulePanel.vue'
import { readScrollSettings } from '../../shared/scroll'
import ScrollList from '../../shared/ScrollList.vue'
import InfoRow from './InfoRow.vue'
import { readListLook } from './look'
import {
  LIST_SLOT_KEY,
  buildListRows,
  createHoldStore,
  isRowKept,
  readEmptyNote,
  readListPolicy,
  selectRows,
  sinceMap,
  type ListRow,
} from './rows'

/** 单个分组渲染块。 */
interface RowBlock {
  key: string
  /** 组头文案；空串表示不显示组头。 */
  head: string
  count: number
  rows: readonly ListRow[]
}

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const onPick = rowClickEmitter(emit)

const look = computed(() => readListLook(props.config))

const policy = computed(() => readListPolicy(props.config))

const rows = computed(() =>
  buildListRows({
    config: props.config,
    rows: props.values[LIST_SLOT_KEY],
    slots: props.meta?.slots,
    look: look.value,
  }),
)

const scroll = computed(() =>
  readScrollSettings({
    autoScroll: props.config.autoScroll,
    scrollSpeed: props.config.scrollSpeed,
  }),
)

const title = computed(() => readText(props.config.title))

const wantedTab = computed(() => readTrimmedText(props.config.defaultGroup))

const hold = createHoldStore()

const keptKeys = ref<readonly string[]>([])

const sinceAt = ref<Readonly<Record<string, number>>>({})

let wakeTimer = 0

/** 取消已安排的迟滞到期刷新定时器。 */
function clearWake(): void {
  if (wakeTimer === 0) return
  clearTimeout(wakeTimer)
  wakeTimer = 0
}

/** 根据筛选与迟滞规则重新计算保留行并安排下次到期刷新。 */
function settle(): void {
  const active = rows.value
    .filter((row) => isRowKept(row, policy.value.filter))
    .map((row) => row.key)
  const result = hold.reconcile(active, Date.now(), policy.value.holdMs)
  keptKeys.value = result.entries.map((entry) => entry.key)
  sinceAt.value = sinceMap(result.entries)
  clearWake()
  if (result.nextWakeMs === null) return
  wakeTimer = window.setTimeout(settle, Math.max(0, result.nextWakeMs))
}

watch([rows, policy], settle, { immediate: true })

onBeforeUnmount(() => {
  clearWake()
  hold.dispose()
})

const visible = computed(() =>
  selectRows(rows.value, {
    keys: keptKeys.value,
    since: sinceAt.value,
    sort: policy.value.sort,
    timeSource: policy.value.timeSource,
  }),
)

/**
 * 获取行所属的分组名称，未填分组时归入默认分组。
 * @param row 列表行数据
 */
function groupOf(row: ListRow): string {
  return row.group === '' ? OTHER_GROUP : row.group
}

const groups = computed(() => {
  const counts = new Map<string, number>()
  for (const row of visible.value) {
    const name = groupOf(row)
    if (look.value.grouping === 'tabs' && name === OTHER_GROUP) continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return [...counts].map(([name, count]) => ({ name, count }))
})

const picked = ref<string | null>(null)

const activeTab = computed(() => {
  const wanted = picked.value ?? wantedTab.value
  return groups.value.some((group) => group.name === wanted) ? wanted : ALL_TAB
})

const tabs = computed(() => [
  { key: ALL_TAB, name: ALL_TAB_LABEL, count: visible.value.length },
  ...groups.value.map((group) => ({
    key: group.name,
    name: group.name,
    count: group.count,
  })),
])

/**
 * 切换当前选中的分类页签。
 * @param key 目标页签键
 */
function pickTab(key: string): void {
  picked.value = key
}

const shown = computed(() =>
  look.value.grouping === 'tabs' && activeTab.value !== ALL_TAB
    ? visible.value.filter((row) => groupOf(row) === activeTab.value)
    : visible.value,
)

const blocks = computed<RowBlock[]>(() => {
  const all = shown.value
  if (look.value.grouping !== 'section') {
    return [{ key: 'all', head: '', count: all.length, rows: all }]
  }
  const buckets = new Map<string, ListRow[]>()
  for (const row of all) {
    const bucket = buckets.get(groupOf(row))
    if (bucket === undefined) buckets.set(groupOf(row), [row])
    else bucket.push(row)
  }
  return [...buckets].map(([head, rows]) => ({
    key: head,
    head,
    count: rows.length,
    rows,
  }))
})

const emptyNote = computed(() =>
  readEmptyNote({
    config: props.config,
    rows: rows.value,
    shown: shown.value.length,
  }),
)
</script>

<template>
  <ModulePanel :title="title">
    <div class="il-list" :class="look.classes" :style="look.vars">
      <ul v-if="look.grouping === 'tabs'" class="il-tabs" role="tablist">
        <li
          v-for="tab in tabs"
          :key="tab.key"
          class="il-tab"
          :class="{ 'is-active': tab.key === activeTab }"
          role="tab"
          tabindex="0"
          :aria-selected="tab.key === activeTab"
          @click="pickTab(tab.key)"
          @keydown.enter.prevent="pickTab(tab.key)"
          @keydown.space.prevent="pickTab(tab.key)"
        >
          <span class="il-tab__name">{{ tab.name }}</span>
          <b class="il-tab__count">{{ tab.count }}</b>
        </li>
      </ul>
      <div v-if="look.header.show" class="il-head">
        <span class="il-head__cell">{{ look.header.name }}</span>
        <span class="il-head__cell">{{ look.header.value }}</span>
        <span class="il-head__cell">{{ look.header.unit }}</span>
      </div>
      <p v-if="emptyNote !== ''" class="il-empty">{{ emptyNote }}</p>
      <ScrollList
        v-else
        v-slot="{ isDuplicate }"
        class="il-scroll"
        :item-count="shown.length"
        :auto-scroll="scroll.autoScroll"
        :seconds-per-item="scroll.scrollSpeed"
      >
        <template v-for="block in blocks" :key="block.key">
          <div v-if="block.head !== ''" class="il-section">
            <span class="il-section__name">{{ block.head }}</span>
            <b class="il-section__count">{{ block.count }}</b>
          </div>
          <InfoRow
            v-for="(row, rowIndex) in block.rows"
            :key="row.key"
            :row="row"
            :position="rowIndex + 1"
            :look="look"
            :is-duplicate="isDuplicate"
            @pick="onPick"
          />
        </template>
      </ScrollList>
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
@use './variants';
</style>
