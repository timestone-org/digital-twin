<script setup lang="ts">
/**
 * @fileoverview AppShell —— 管理端外壳（左侧导航 + 顶栏 + 主内容）。
 * 登录页与错误页不套这层壳。
 *
 * ⚠ 主内容**铺满可用宽度**，刻意不提供「限宽居中」的开关：有开关就一定会出现
 * 一半页面限宽、一半页面铺满，在同一套导航下来回切换时整块内容左右跳。
 * 单个页面要控制可读行宽，在自己的栅格里做（列数、max-w），不要收窄整页。
 *
 * ⚠ `<main>` 是 flex 列 + overflow-hidden，**自己不滚**：滚动交给页面里的
 * DtDataView，表体才能铺满剩余高度并把分页器钉在底部。页面根节点因此必须是
 * `h-full flex flex-col min-h-0`，否则内容会被裁掉。
 *
 * ⚠ 想要第二列侧栏的页面一律填 `#sidebar` 插槽，**不要绕过这层壳自己拼**
 * `AppNavRail + AppTopbar`：绕过一次，之后每个带侧栏的页面都会各拼一份，
 * 顶栏与导航就开始各走各的。不传插槽时 DOM 与不带侧栏时完全一致。
 */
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
    /** 给了才在标题左侧显示返回入口，作为没有站内来路时的回退路径。 */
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
