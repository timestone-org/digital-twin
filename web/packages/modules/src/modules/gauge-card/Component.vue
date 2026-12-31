<script lang="ts">
/**
 * @fileoverview 仪表卡片模块渲染组件，用于按配置布局展示仪表图形与读数。
 */

const EMPTY_NOTE = '未配置仪表' // 未配置仪表时的空态文案
</script>

<script setup lang="ts">
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed, type CSSProperties } from 'vue'

import { readText } from '../../shared/config'
import { rowClickEmitter } from '../../shared/interaction'
import ModulePanel from '../../shared/ModulePanel.vue'
import GaugeReadout from './GaugeReadout.vue'
import { GAUGE_SLOT_KEY, buildGaugeViews, type GaugeView } from './gauges'
import GaugeShape from './GaugeShape.vue'
import { readGaugeLook } from './look'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()

const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()

const onPick = rowClickEmitter(emit)

const views = computed(() =>
  buildGaugeViews({
    config: props.config,
    rows: props.values[GAUGE_SLOT_KEY],
    slots: props.meta?.slots,
  }),
)

const look = computed(() => readGaugeLook(props.config, views.value.length))

const title = computed(() => readText(props.config.title))

/**
 * 判断指定仪表是否包含可展示的读数或标签。
 * @param view 仪表视图数据
 */
function hasReadout(view: GaugeView): boolean {
  return view.text !== '' || view.label !== ''
}

/**
 * 计算指定仪表单元格的样式类列表。
 * @param view 仪表视图数据
 */
function cellClasses(view: GaugeView): (string | Record<string, boolean>)[] {
  return [
    ...look.value.classes,
    view.label === '' ? '' : `gc-cell--label-${look.value.labelPlace}`,
    { 'gc-cell--pick': view.emitValue !== '' },
  ]
}

/**
 * 合并整块外观变量与单个仪表变量生成单元格样式。
 * @param view 仪表视图数据
 */
function cellStyle(view: GaugeView): CSSProperties {
  return { ...look.value.vars, ...view.vars }
}

/**
 * 处理仪表点击并派发行级联动事件。
 * @param event 点击事件对象
 * @param view 仪表视图数据
 */
function onCellClick(event: MouseEvent, view: GaugeView): void {
  if (view.emitValue === '') return
  event.stopPropagation()
  onPick(view.emitValue)
}
</script>

<template>
  <ModulePanel :title="title">
    <p v-if="views.length === 0" class="gc-empty">{{ EMPTY_NOTE }}</p>
    <div v-else class="gc-grid" :style="look.gridStyle">
      <div
        v-for="view in views"
        :key="view.key"
        class="gc-cell"
        :class="cellClasses(view)"
        :style="cellStyle(view)"
        @click="onCellClick($event, view)"
      >
        <GaugeReadout
          v-if="look.readoutPlace !== 'center' && hasReadout(view)"
          :view="view"
        />
        <GaugeShape :view="view" :look="look">
          <template
            v-if="look.readoutPlace === 'center' && hasReadout(view)"
            #center
          >
            <GaugeReadout :view="view" />
          </template>
        </GaugeShape>
      </div>
    </div>
  </ModulePanel>
</template>

<style scoped lang="scss">
@use './variants';

.gc-grid {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  align-items: stretch;
  overflow: hidden;
}

.gc-empty {
  display: flex;
  height: 100%;
  align-items: center;
  justify-content: center;
  color: var(--text-disabled);
  font-size: 12px;
  letter-spacing: 0.06em;
}
</style>
