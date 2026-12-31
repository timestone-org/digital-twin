<script lang="ts">
/** @fileoverview 信息卡片模块渲染组件，按配置与绑定值排布指标格网格。 */

const EMPTY_NOTE = '未配置指标项' // 无指标项时的空态提示文案
</script>

<script setup lang="ts">
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed } from 'vue'

import { readText } from '../../shared/config'
import { rowClickEmitter } from '../../shared/interaction'
import ModulePanel from '../../shared/ModulePanel.vue'
import { CARD_SLOT_KEY, buildCardCells } from './cells'
import InfoCell from './InfoCell.vue'
import { readCardLook } from './look'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const onPick = rowClickEmitter(emit)

const cells = computed(() =>
  buildCardCells({
    config: props.config,
    rows: props.values[CARD_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const look = computed(() => readCardLook(props.config, cells.value.length))

const title = computed(() => readText(props.config.title))
</script>

<template>
  <ModulePanel :title="title">
    <p v-if="cells.length === 0" class="ic-empty">{{ EMPTY_NOTE }}</p>
    <div v-else class="ic-card" :class="look.classes" :style="look.gridStyle">
      <InfoCell
        v-for="cell in cells"
        :key="cell.key"
        :cell="cell"
        :look="look"
        @pick="onPick"
      />
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
.ic-card {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  align-items: stretch;
  overflow: hidden;
}

.ic-empty {
  display: flex;
  height: 100%;
  align-items: center;
  justify-content: center;
  color: var(--text-disabled);
  font-size: 12px;
  letter-spacing: 0.06em;
}
</style>
