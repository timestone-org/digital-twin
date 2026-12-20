<script setup lang="ts">
/** @fileoverview 信息流模块渲染组件，展示条目列表并支持自动滚动与空态提示。 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed } from 'vue'

import { readText } from '../../shared/config'
import { rowClickEmitter } from '../../shared/interaction'
import ModulePanel from '../../shared/ModulePanel.vue'
import { readScrollSettings } from '../../shared/scroll'
import ScrollList from '../../shared/ScrollList.vue'
import { FEED_SLOT_KEY, buildFeedRows, readFeedEmptyText } from './feed'
import FeedRow from './FeedRow.vue'
import { readFeedLook } from './look'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const onPick = rowClickEmitter(emit)

const look = computed(() => readFeedLook(props.config))

const rows = computed(() =>
  buildFeedRows({
    config: props.config,
    rows: props.values[FEED_SLOT_KEY],
    ...(props.meta?.slots === undefined ? {} : { slots: props.meta.slots }),
  }),
)

const title = computed(() => readText(props.config.title))

const emptyText = computed(() => readFeedEmptyText(props.config))

const scroll = computed(() =>
  readScrollSettings({
    autoScroll: props.config.autoScroll,
    scrollSpeed: props.config.scrollSpeed,
  }),
)
</script>

<template>
  <ModulePanel :title="title">
    <div class="if-list" :style="look.vars">
      <p v-if="rows.length === 0" class="if-empty">{{ emptyText }}</p>
      <ScrollList
        v-else
        v-slot="{ isDuplicate }"
        class="if-scroll"
        :item-count="rows.length"
        :auto-scroll="scroll.autoScroll"
        :seconds-per-item="scroll.scrollSpeed"
      >
        <FeedRow
          v-for="row in rows"
          :key="row.key"
          :row="row"
          :look="look"
          :is-duplicate="isDuplicate"
          @pick="onPick"
        />
      </ScrollList>
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
.if-list {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
  padding: 4px 6px 6px;
}

.if-scroll {
  min-height: 0;
  flex: 1 1 auto;
}

.if-empty {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  margin: 0;
  color: var(--text-disabled);
  font-size: 13px;
}
</style>
