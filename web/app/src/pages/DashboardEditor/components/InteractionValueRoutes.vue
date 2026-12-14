<script setup lang="ts">
/**
 * @fileoverview 按值跳转的路由列表：一行一个「控件上抛的值 → 跳到哪张大屏」。
 * ⚠ 永远比不中的两种行必须当场标出来（值留空 / 值与上面某条重复），
 * 不标的话表现是「配了一条怎么点都不去的路由」，而配置本身看着完全正常。
 */
import { computed } from 'vue'
import type { InteractionNavigateByValueAction } from '@dt/contracts'
import { DtButton, DtInput, DtIconButton } from '@dt/ui'

import DashboardRefControl from '@/features/dashboard/controls/DashboardRefControl.vue'
import { useRowKeys } from '@/features/dashboard/rowKeys'
import { NAVIGATE_TARGET_FIELD } from '../scripts/interactionOptions'

type ValueRoute = InteractionNavigateByValueAction['routes'][number]

const props = defineProps<{ routes: readonly ValueRoute[] }>()

const emit = defineEmits<{ update: [routes: ValueRoute[]] }>()

const rowKeys = useRowKeys(() => props.routes.length)

/**
 * 逐行算出「这一条永远不会命中」的两种原因。
 * ⚠ 值重复时只标**后面**那条：命中的是第一条，先来的那条一切正常，
 * 两条都标会让人去改一个没毛病的地方。
 * ⚠ 值留空同样永不命中——没带值的事件本就不跳（联动引擎那条口径）。
 */
const rows = computed(() => {
  const seen = new Set<string>()
  return props.routes.map((route, index) => {
    const shadowed = route.value !== '' && seen.has(route.value)
    seen.add(route.value)
    return {
      key: rowKeys.keys.value[index] ?? `route-${index}`,
      route,
      warning:
        route.value === ''
          ? '匹配值为空，此规则不会生效。'
          : shadowed
            ? '匹配值重复，仅列表中的首条匹配规则生效。'
            : '',
    }
  })
})

function add(): void {
  emit('update', [...props.routes, { value: '', target: '' }])
}

function remove(key: string): void {
  const index = rowKeys.indexOf(key)
  if (index < 0) return
  rowKeys.removeAt(index)
  emit(
    'update',
    props.routes.filter((_route, at) => at !== index),
  )
}

function patch(key: string, change: Partial<ValueRoute>): void {
  const index = rowKeys.indexOf(key)
  if (index < 0) return
  emit(
    'update',
    props.routes.map((route, at) =>
      at === index ? { ...route, ...change } : route,
    ),
  )
}

function onValue(key: string, value: string): void {
  patch(key, { value })
}

/** ⚠ 控件在「未选择」时给的是 undefined，落库要收成空串而不是丢键。 */
function onTarget(key: string, raw: unknown): void {
  patch(key, { target: typeof raw === 'string' ? raw : '' })
}
</script>

<template>
  <div
    v-for="row in rows"
    :key="row.key"
    class="dt-config-grid"
    data-test="ix-route"
  >
    <DtInput
      size="sm"
      label="选中值"
      :model-value="row.route.value"
      placeholder="触发事件携带的值"
      help="事件值匹配时跳转至所选大屏。存在重复值时，使用列表中首条匹配规则。"
      data-test="ix-route-value"
      @update:model-value="onValue(row.key, $event)"
    >
      <template #actions>
        <DtButton
          size="sm"
          variant="ghost"
          intent="danger"
          icon="trash"
          aria-label="删除这一条"
          data-test="ix-route-remove"
          @click="remove(row.key)"
        />
      </template>
    </DtInput>
    <fieldset class="m-0 min-w-0 border-0 p-0">
      <legend class="mb-1.5 text-xs text-text-secondary">目标大屏</legend>
      <DashboardRefControl
        :field="NAVIGATE_TARGET_FIELD"
        :value="row.route.target"
        data-test="ix-route-target"
        @update="onTarget(row.key, $event)"
      />
    </fieldset>
    <p
      v-if="row.warning !== ''"
      class="dt-config-grid__wide m-0 text-2xs text-status-warning"
      data-test="ix-route-warning"
    >
      {{ row.warning }}
    </p>
  </div>
  <DtIconButton
    size="sm"
    variant="outline"
    data-test="ix-route-add"
    intent="primary"
    icon="plus"
    label="添加一条"
    @click="add"
  />
</template>
