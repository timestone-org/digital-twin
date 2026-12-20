<script setup lang="ts">
/** @fileoverview 日期时间选择器的日历与时分面板组件。 */
import { computed, ref } from 'vue'
import type { DtSize } from '@dt/contracts'
import DtSelect from '../DtSelect/DtSelect.vue'
import DtIcon from '../DtIcon/DtIcon.vue'
import type { MonthCursor } from '../../shared/calendar'
import {
  clampLocal,
  cursorOf,
  currentCursor,
  hourOptions,
  isDaySelectable,
  joinLocalMinute,
  minuteOptions,
  monthCells,
  shiftMonth,
  splitLocalMinute,
} from '../../shared/calendar'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'] // 星期表头标签

const props = withDefaults(
  defineProps<{
    /** 当前本地日期时间取值；空串表示未选择。 */
    value: string
    min: string
    max: string
    size?: DtSize | undefined
  }>(),
  { size: 'sm' },
)

const emit = defineEmits<{ pick: [local: string]; change: [local: string] }>()

const thisMonth = currentCursor()
const browsing = ref<MonthCursor | null>(null)
const cursor = computed(
  () => browsing.value ?? cursorOf(props.value) ?? thisMonth,
)

/**
 * 切换当前浏览的月份。
 * @param delta 相对当前月份的偏移量
 */
function goMonth(delta: number): void {
  browsing.value = shiftMonth(cursor.value, delta)
}

const parts = computed(() => splitLocalMinute(props.value))
const hour = computed(() => parts.value?.hour ?? 0)
const minute = computed(() => parts.value?.minute ?? 0)
const title = computed(() => `${cursor.value.year} 年 ${cursor.value.month} 月`)
const cells = computed(() => monthCells(cursor.value))

/** 计算当前浏览月份内需高亮的已选日期。 */
const activeDay = computed(() => {
  const found = parts.value
  if (found === null) return 0
  const sameMonth =
    found.year === cursor.value.year && found.month === cursor.value.month
  return sameMonth ? found.day : 0
})

/**
 * 组装并限制在允许范围内的本地日期时间值。
 * @param targetCursor 目标年月
 * @param day 日期
 * @param nextHour 小时
 * @param nextMinute 分钟
 */
function localAt(
  targetCursor: MonthCursor,
  day: number,
  nextHour: number,
  nextMinute: number,
): string {
  const local = joinLocalMinute({
    ...targetCursor,
    day,
    hour: nextHour,
    minute: nextMinute,
  })
  return clampLocal(local, props.min, props.max)
}

/**
 * 选中指定日期并派发确认事件。
 * @param day 选中的日期
 */
function pickDay(day: number): void {
  emit('pick', localAt(cursor.value, day, hour.value, minute.value))
}

/**
 * 更新时分并派发变更事件。
 * @param nextHour 目标小时
 * @param nextMinute 目标分钟
 */
function pickTime(nextHour: number, nextMinute: number): void {
  const current = parts.value
  const targetCursor =
    current === null
      ? cursor.value
      : { year: current.year, month: current.month }
  emit('change', localAt(targetCursor, current?.day ?? 1, nextHour, nextMinute))
}

/**
 * 生成指定日期按钮的可访问名称。
 * @param day 日期
 */
function labelOf(day: number): string {
  return `${cursor.value.year} 年 ${cursor.value.month} 月 ${day} 日`
}
</script>

<template>
  <div class="dt-calendar">
    <div class="dt-calendar__bar">
      <button
        type="button"
        class="dt-calendar__nav"
        aria-label="上个月"
        @click="goMonth(-1)"
      >
        <DtIcon name="chevron-left" :size="14" />
      </button>
      <span class="dt-calendar__title" aria-live="polite">{{ title }}</span>
      <button
        type="button"
        class="dt-calendar__nav"
        aria-label="下个月"
        @click="goMonth(1)"
      >
        <DtIcon name="chevron-right" :size="14" />
      </button>
    </div>

    <div class="dt-calendar__grid" role="group" aria-label="选择日期">
      <span
        v-for="name in WEEKDAYS"
        :key="name"
        class="dt-calendar__weekday"
        aria-hidden="true"
      >
        {{ name }}
      </span>
      <template v-for="cell in cells" :key="cell.key">
        <span v-if="cell.day === null" class="dt-calendar__blank" />
        <button
          v-else
          type="button"
          class="dt-calendar__day"
          :class="{ 'is-active': cell.day === activeDay }"
          :aria-label="labelOf(cell.day)"
          :aria-pressed="cell.day === activeDay"
          :disabled="!isDaySelectable(cursor, cell.day, min, max)"
          @click="pickDay(cell.day)"
        >
          {{ cell.day }}
        </button>
      </template>
    </div>

    <div class="dt-calendar__time">
      <DtSelect
        :model-value="String(hour)"
        :size="size"
        aria-label="小时"
        :options="hourOptions()"
        @update:model-value="pickTime(Number($event), minute)"
      />
      <span class="dt-calendar__colon">:</span>
      <DtSelect
        :model-value="String(minute)"
        :size="size"
        aria-label="分钟"
        :options="minuteOptions()"
        @update:model-value="pickTime(hour, Number($event))"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-calendar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 15rem;

  &__bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  &__title {
    font-size: var(--ctl-fs-sm);
    color: var(--text-primary);
  }

  &__nav {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--ctl-box-sm);
    height: var(--ctl-box-sm);
    padding: 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;

    &:hover {
      background: rgba(var(--neutral-fg-rgb), 0.12);
      color: var(--text-primary);
    }
  }

  &__grid {
    display: grid;
    grid-template-columns: repeat(7, 1fr);
    gap: 2px;
  }

  &__weekday {
    text-align: center;
    font-size: var(--ctl-hint-fs-sm);
    color: var(--text-disabled);
  }

  &__blank {
    display: block;
  }

  &__day {
    padding: 4px 0;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-primary);
    font-size: var(--ctl-fs-sm);
    cursor: pointer;

    &:hover:not(:disabled) {
      background: rgba(var(--accent-primary-rgb), 0.16);
    }

    &.is-active {
      background: var(--accent-primary);
      color: var(--text-on-emphasis);
    }

    &:disabled {
      opacity: 0.35;
      cursor: not-allowed;
    }
  }

  &__time {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  &__colon {
    color: var(--text-secondary);
  }
}
</style>
