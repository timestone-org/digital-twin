<script setup lang="ts">
/** @fileoverview 为每个工作页签提供独立路由上下文，并按缓存配置控制页面存活。 */
import { computed, provide, shallowReactive, watch } from 'vue'
import { routeLocationKey, RouterView } from 'vue-router'
import { WORKSPACE_PAGE_KEY, type WorkspaceTab } from './context'

const props = defineProps<{ tab: WorkspaceTab; active: boolean }>()
const snapshot = computed(() => props.tab.route)
const route = shallowReactive({ ...snapshot.value })
watch(
  () => props.tab.route,
  (next) => Object.assign(route, next),
  { flush: 'sync' },
)
provide(routeLocationKey, route)
provide(WORKSPACE_PAGE_KEY, {
  /** 返回当前页签标识。 */
  get key() {
    return props.tab.key
  },
  active: computed(() => props.active),
  /** 返回当前页签是否启用状态保留。 */
  get cached() {
    return props.tab.cached
  },
})
</script>

<template>
  <RouterView v-slot="{ Component }" :route="route">
    <KeepAlive v-if="tab.cached">
      <component :is="Component" v-if="active" />
    </KeepAlive>
    <component :is="Component" v-else-if="active" />
  </RouterView>
</template>
