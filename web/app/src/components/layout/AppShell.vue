<script setup lang="ts">
/** @fileoverview 管理端页面外壳，承载主导航、顶栏、工作区页签、命令面板与主内容区。 */
import AppNavRail from './AppNavRail.vue'
import AppCompactNav from './AppCompactNav.vue'
import AppTopbar from './AppTopbar.vue'
import CommandPalette from './CommandPalette.vue'
import { providePageWarnings } from './pageWarnings'
import { provideTopbarAssistant } from './topbarAssistant'
import { useEmbedContext } from '@/features/embed/context'
import { useCompactNavigation } from '@/composables/useCompactNavigation'
import { computed, onBeforeUnmount, onMounted, ref, useSlots, watch } from 'vue'
import { DtResizableLayout } from '@dt/ui'
import WorkspaceTabs from '@/features/workspace/WorkspaceTabs.vue'
import { useWorkspace, useWorkspacePage } from '@/features/workspace/context'

providePageWarnings()
provideTopbarAssistant()
const embed = useEmbedContext()

const props = withDefaults(
  defineProps<{
    compactNavigationAt?: number
    focusMode?: boolean
    title?: string | undefined
    subtitle?: string | undefined
    /** 标题左侧返回入口的回退路径。 */
    backTo?: string | undefined
    backLabel?: string | undefined
    sidebarVisible?: boolean
    sidebarLayout?: {
      ratio: number
      minSize: number
      maxSize?: number
      storageKey: string
    }
  }>(),
  { sidebarVisible: true },
)
const isCompact = useCompactNavigation(() => props.compactNavigationAt)
const slots = useSlots()
const hasSidebar = computed(
  () => Boolean(slots.sidebar) && props.sidebarVisible,
)
const panes = computed(() => {
  const ratio = props.sidebarLayout?.ratio ?? 0.2
  return [
    {
      id: 'sidebar',
      label: '业务导航',
      size: ratio,
      minSize: props.sidebarLayout?.minSize ?? 190,
      maxSize: props.sidebarLayout?.maxSize ?? 360,
    },
    { id: 'content', label: '页面', size: 1 - ratio, minSize: 360 },
  ]
})
const sidebarStorageKey = computed(
  () => props.sidebarLayout?.storageKey ?? 'dt.shell.sidebar.layout',
)
const workspace = useWorkspace()
const page = useWorkspacePage()
const paletteOpen = ref(false)

/**
 * 处理全局快捷键以开关命令面板。
 * @param event 键盘事件
 */
function onGlobalKeydown(event: KeyboardEvent): void {
  if (embed.isEmbedded.value || page?.active.value === false) return
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    paletteOpen.value = !paletteOpen.value
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
})

watch(
  () => page?.active.value,
  (isActive) => {
    if (isActive === false) paletteOpen.value = false
  },
)

watch(
  () => props.title,
  (title) => {
    if (page !== null && title) workspace?.update(page.key, { title })
  },
  { immediate: true },
)
</script>

<template>
  <div
    class="dt-grid-bg flex h-dvh w-full overflow-hidden bg-surface-base"
    :inert="workspace?.confirmingLogout.value ?? false"
  >
    <AppNavRail v-if="!embed.isEmbedded.value && !focusMode && !isCompact" />

    <component
      :is="hasSidebar ? DtResizableLayout : 'div'"
      class="flex min-h-0 min-w-0 flex-1 flex-col"
      v-bind="
        hasSidebar ? { panes, stackAt: 720, storageKey: sidebarStorageKey } : {}
      "
    >
      <template #sidebar><slot name="sidebar" /></template>
      <div class="flex min-h-0 min-w-0 flex-1 flex-col">
        <AppTopbar
          :compact="isCompact"
          :title="title"
          :subtitle="subtitle"
          :back-to="backTo"
          :back-label="backLabel"
          :show-command-trigger="!embed.isEmbedded.value"
          @open-palette="paletteOpen = true"
        >
          <template #navigation>
            <AppCompactNav
              v-if="isCompact && !embed.isEmbedded.value && !focusMode"
            />
          </template>
          <template #actions><slot name="actions" /></template>
        </AppTopbar>

        <div class="relative flex min-h-0 flex-1 flex-col">
          <WorkspaceTabs v-if="!embed.isEmbedded.value" />
          <CommandPalette
            v-if="!embed.isEmbedded.value && paletteOpen"
            v-model="paletteOpen"
          />
          <main
            class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            :class="[
              focusMode ? 'p-2' : isCompact ? 'p-3' : 'p-5',
              { 'pt-5': workspace && !embed.isEmbedded.value },
              { 'dt-animate-surface-in': !focusMode },
            ]"
          >
            <slot />
          </main>
        </div>
      </div>
    </component>
  </div>
</template>
