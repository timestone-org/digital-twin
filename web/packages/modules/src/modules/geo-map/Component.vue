<script setup lang="ts">
/** @fileoverview 离线地图展示与站点点击联动组件。 */
import type { InteractionEvent, ModuleMeta } from '@dt/contracts'
import { computed, useId } from 'vue'
import ModulePanel from '../../shared/ModulePanel.vue'
import {
  readArray,
  readBoolean,
  readNumber,
  readRecord,
  readText,
} from '../../shared/config'
import { fmtNumber } from '../../shared/format'
import { cellState, reasonOf } from '../../shared/slotState'
import china from './china.json'
import { mapScene } from './geometry'

const props = defineProps<{
  config: Record<string, unknown>
  values: Record<string, unknown>
  meta?: ModuleMeta
}>()
const emit = defineEmits<{ interaction: [event: InteractionEvent] }>()
const title = computed(() => readText(props.config.title))
const scene = computed(() => mapScene(china, props.config))
const relief = computed(() => readBoolean(props.config.relief))
const mapId = useId()
const surfaceId = mapId + '-surface'
const beamId = mapId + '-beam'
const highlight = computed(() => readText(props.config.highlightRegion))
const capitals = computed(() => readBoolean(props.config.showCapitals, true))
const capitalLabels = computed(() =>
  readBoolean(props.config.showCapitalLabel, true),
)
const labelPill = computed(() => readBoolean(props.config.markerLabelPill))
const labelWidth = 220

const markers = computed(() => {
  const seen = new Map<string, number>()
  return readArray(props.config.markers).map((raw, index) => {
    const item = readRecord(raw)
    const lng = readNumber(item.lng, 115.81)
    const lat = readNumber(item.lat, 32.89)
    const label = readText(item.label, '站点')
    const rawValue = readRecord(
      readArray(props.values.markerValues)[index],
    ).value
    const slot = props.meta?.slots?.['markerValues[' + index + '].value']
    const state = cellState(slot, rawValue, props.meta?.slots !== undefined)
    const value =
      typeof rawValue === 'number' && Number.isFinite(rawValue)
        ? rawValue
        : null
    const digits = Math.max(
      0,
      Math.min(6, Math.round(readNumber(item.precision, 1))),
    )
    const reading =
      state === 'ok' ? fmtNumber(value, digits) : reasonOf(state, slot)
    const baseKey = `${label}:${lng}:${lat}`
    const count = seen.get(baseKey) ?? 0
    seen.set(baseKey, count + 1)
    const key = count === 0 ? baseKey : `${baseKey}#${count}`
    return {
      label,
      reading: state === 'unbound' ? '' : reading,
      unit: state === 'ok' && value !== null ? readText(item.unit) : '',
      stale: slot?.isStale === true,
      interactive: readBoolean(item.interactive, true),
      color: readText(item.color) || undefined,
      key,
      ...scene.value.locate(lng, lat),
    }
  })
})
/**
 * 触发指定站点的点击联动事件。
 * @param value 被点击站点的名称
 */
function pick(value: string): void {
  emit('interaction', { event: 'click', value })
}
</script>
<template>
  <ModulePanel :title="title">
    <svg
      class="geo-map"
      :class="{
        'geo-map--ripple': readBoolean(config.markerRipple),
        'geo-map--relief': relief,
      }"
      viewBox="0 0 1000 660"
      role="img"
      :aria-label="title || '区域地图与站点位置'"
    >
      <template v-if="relief">
        <defs>
          <linearGradient
            :id="surfaceId"
            x1="120"
            y1="500"
            x2="865"
            y2="200"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" stop-color="var(--accent-secondary)" />
            <stop
              offset=".28"
              stop-color="color-mix(in srgb,var(--accent-primary) 70%,var(--border-strong))"
            />
            <stop
              offset=".65"
              stop-color="color-mix(in srgb,var(--accent-secondary) 54%,var(--surface-base))"
            />
            <stop
              offset="1"
              stop-color="color-mix(in srgb,var(--accent-primary) 38%,var(--border-strong))"
            />
          </linearGradient>
          <linearGradient :id="beamId" x2="0%" y2="100%">
            <stop stop-color="var(--text-title)" />
            <stop offset="1" stop-color="var(--accent-primary)" />
          </linearGradient>
        </defs>
        <g class="geo-map__context" aria-hidden="true">
          <path
            v-for="region in scene.context"
            :key="region.key"
            :d="region.path"
          />
        </g>
        <g class="geo-map__orbit" aria-hidden="true">
          <ellipse cx="500" cy="388" rx="426" ry="155" />
          <ellipse
            cx="500"
            cy="388"
            rx="401"
            ry="144"
            stroke-dasharray="2 11"
          />
          <ellipse
            cx="500"
            cy="388"
            rx="375"
            ry="132"
            stroke-width="6"
            stroke-dasharray="125 220 66 430"
          />
        </g>
        <g class="geo-map__depth" aria-hidden="true">
          <g v-for="region in scene.regions" :key="region.key">
            <path
              v-for="wall in region.walls"
              :key="wall.light"
              :d="wall.d"
              :style="{ '--depth-light': wall.light + '%' }"
            />
          </g>
        </g>
        <g class="geo-map__strata" aria-hidden="true">
          <path
            v-for="region in scene.regions"
            :key="region.key"
            :d="region.path"
            transform="translate(0 10)"
          />
        </g>
      </template>
      <g v-for="region in scene.regions" :key="region.key">
        <path
          :d="region.path"
          :style="relief ? { fill: 'url(#' + surfaceId + ')' } : undefined"
          :class="{
            'geo-map__highlight': highlight !== '' && region.name === highlight,
          }"
        >
          <title>{{ region.name }}</title>
        </path>
        <circle
          v-if="capitals && region.center"
          :cx="region.center.x"
          :cy="region.center.y"
          r="2"
        />
        <text
          v-if="capitalLabels && region.center"
          :x="region.center.x + 4"
          :y="region.center.y - 5"
          class="geo-map__label"
        >
          {{ region.name }}
        </text>
      </g>
      <g
        v-for="marker in markers"
        :key="marker.key"
        class="geo-map__marker"
        :style="{ color: marker.color }"
        :role="marker.interactive ? 'button' : undefined"
        :tabindex="marker.interactive ? 0 : undefined"
        :aria-label="marker.label"
        @click.stop="marker.interactive && pick(marker.label)"
        @keydown.enter.stop="marker.interactive && pick(marker.label)"
        @keydown.space.stop.prevent="marker.interactive && pick(marker.label)"
      >
        <circle
          class="geo-map__ring"
          :cx="marker.x"
          :cy="marker.y"
          r="15"
          opacity="0.2"
        />
        <g v-if="relief" class="geo-map__beacon" aria-hidden="true">
          <ellipse :cx="marker.x" :cy="marker.y" rx="14" ry="6" />
          <ellipse :cx="marker.x" :cy="marker.y" rx="22" ry="9" opacity=".42" />
          <rect
            :x="marker.x - 2"
            :y="marker.y - 42"
            width="4"
            height="42"
            :fill="'url(#' + beamId + ')'"
          />
        </g>
        <circle :cx="marker.x" :cy="marker.y" r="5" />
        <foreignObject
          v-if="labelPill || marker.reading"
          class="geo-map__label-box"
          :class="{ 'geo-map__label-box--left': marker.x > 500 }"
          :x="marker.x > 500 ? marker.x - labelWidth - 12 : marker.x + 12"
          :y="marker.y - (relief ? 65 : 13) - (marker.reading ? 16 : 0)"
          :width="labelWidth"
          :height="marker.reading ? 48 : 28"
        >
          <span
            class="geo-map__label-pill"
            :class="{ 'geo-map__label-pill--metric': marker.reading }"
            :title="marker.label"
          >
            <strong v-if="marker.reading"
              >{{ marker.reading
              }}<small v-if="marker.unit"> {{ marker.unit }}</small></strong
            >
            {{ marker.label }}<small v-if="marker.stale"> · 陈旧</small>
          </span>
        </foreignObject>
        <text v-else :x="marker.x + 12" :y="marker.y - (relief ? 48 : 12)">
          {{ marker.label }}
        </text>
      </g>
    </svg>
  </ModulePanel>
</template>
<style scoped lang="scss">
.geo-map {
  width: 100%;
  height: 100%;
  overflow: hidden;
  color: var(--accent-primary);
}
path {
  fill: var(--surface-raised);
  stroke: var(--accent-primary);
  stroke-width: 0.6;
  vector-effect: non-scaling-stroke;
}
path.geo-map__highlight {
  fill: color-mix(in srgb, var(--accent-primary) 38%, var(--surface-base));
  stroke-width: 1.3;
}
circle {
  fill: currentColor;
}
text {
  fill: var(--text-primary);
  font-family: var(--font-sans);
  font-size: 12px;
}
.geo-map__label {
  fill: var(--text-secondary);
  font-size: 9px;
}
.geo-map__marker {
  cursor: pointer;
  color: var(--state-warning);
}
.geo-map__marker:not([role]) {
  cursor: default;
}
.geo-map__marker text {
  fill: currentColor;
  font-size: 14px;
  font-weight: 600;
}
.geo-map__label-box {
  pointer-events: none;
}
.geo-map__label-box--left {
  text-align: right;
}
.geo-map__label-pill {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  padding: 3px 9px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-pill);
  background: var(--surface-overlay);
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
  backdrop-filter: blur(6px);
  pointer-events: auto;
}
.geo-map--ripple .geo-map__ring {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  opacity: 0.65;
}

.geo-map__context {
  opacity: 0.24;
  path {
    fill: var(--surface-raised);
    stroke: var(--border-strong);
  }
}
.geo-map__strata path {
  fill: none;
  stroke: var(--accent-secondary);
  stroke-width: 1;
  opacity: 0.28;
}
.geo-map__orbit {
  fill: none;
  stroke: currentColor;
  opacity: 0.32;
}
.geo-map__depth path {
  fill: color-mix(
    in srgb,
    var(--accent-primary) var(--depth-light),
    var(--surface-base)
  );
  stroke: none;
}
.geo-map--relief path:not(defs path) {
  stroke-linejoin: round;
}
.geo-map--relief > g > path:not(.geo-map__context path, .geo-map__strata path) {
  stroke: color-mix(in srgb, var(--text-title) 78%, var(--accent-primary));
  stroke-width: 1;
}
.geo-map--relief > g > path.geo-map__highlight {
  stroke: var(--text-title);
  stroke-width: 2.5;
}
.geo-map__beacon {
  filter: drop-shadow(0 0 5px currentColor);
  ellipse {
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
  }
}
.geo-map--relief .geo-map__label-pill {
  padding: 2px 12px;
  border-color: color-mix(in srgb, currentColor 42%, transparent);
  color: var(--text-title);
  background: var(--surface-overlay);
  font-size: 15px;
}
.geo-map .geo-map__label-pill--metric {
  border: 1px solid var(--accent-secondary);
  border-radius: 6px;
  padding: 5px 10px;
  font-size: 12px;
  box-shadow: 0 0 8px var(--border-hover);
  strong {
    font-size: 21px;
    font-variant-numeric: tabular-nums;
    margin-right: 5px;
  }
  small {
    font-size: 11px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .geo-map--ripple .geo-map__ring {
    transform-box: fill-box;
    transform-origin: center;
    animation: dt-map-ripple 2.6s ease-out infinite;
  }
}
</style>
