<script setup lang="ts">
/**
 * @fileoverview 按值跳转路由列表编辑控件，支持配置匹配值与目标大屏并提示无效或重复项。
 */
import { computed } from 'vue'
import type { InteractionNavigateByValueAction } from '@dt/contracts'
import { DtButton, DtInput, DtIconButton } from '@dt/ui'

import DashboardRefControl from '@/features/dashboard/controls/DashboardRefControl.vue'
import { useRowKeys } from '@/features/dashboard/rowKeys'
import { NAVIGATE_TARGET_FIELD } from '../scripts/interactionOptions'

/** 单条按值跳转路由配置。 */
type ValueRoute = InteractionNavigateByValueAction['routes'][number]

const props = defineProps<{ routes: readonly ValueRoute[] }>()

const emit = defineEmits<{ update: [routes: ValueRoute[]] }>()

const rowKeys = useRowKeys(() => props.routes.length)

/** 附带行键与校验提示的路由行数据。 */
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

/** 新增一条空路由规则。 */
function add(): void {
  emit('update', [...props.routes, { value: '', target: '' }])
}

/**
 * 删除指定路由规则。
 * @param key 路由行键
 */
function remove(key: string): void {
  const index = rowKeys.indexOf(key)
  if (index < 0) return
  rowKeys.removeAt(index)
  emit(
    'update',
    props.routes.filter((_route, at) => at !== index),
  )
}

/**
 * 局部更新指定路由规则。
 * @param key 路由行键
 * @param change 待更新字段
 */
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

/**
 * 更新指定路由的匹配值。
 * @param key 路由行键
 * @param value 匹配值
 */
function onValue(key: string, value: string): void {
  patch(key, { value })
}

/**
 * 更新指定路由的目标大屏。
 * @param key 路由行键
 * @param raw 目标大屏标识
 */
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
