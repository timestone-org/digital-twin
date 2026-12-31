<script setup lang="ts">
/** @fileoverview 左侧主导航栏，提供展开与折叠形态切换、导航跳转、个人中心入口与退出登录。 */
import {
  computed,
  onActivated,
  onMounted,
  useTemplateRef,
  watch,
  watchPostEffect,
} from 'vue'
import { OverlayScrollbars } from 'overlayscrollbars'
import 'overlayscrollbars/overlayscrollbars.css'
import { PERMISSION_CODES } from '@dt/contracts'
import { useHierarchyAvailability } from '@/composables/useHierarchyAvailability'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { DtButton, DtIcon } from '@dt/ui'

import { AppLogo } from '@/components/brand'
import { useSidebar } from '@/composables/useSidebar'
import { useWorkspace, useWorkspacePage } from '@/features/workspace/context'
import { useAuthStore } from '@/stores/auth'
import { useSidebarScrollStore } from '@/stores/sidebarScroll'
import AppNavGroupFlyout from './AppNavGroupFlyout.vue'
import AppNavGroupTree from './AppNavGroupTree.vue'
import { NAV_ITEMS } from './navItems'
import { isPathActive, visibleNavItems } from './navTree'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const workspace = useWorkspace()
const page = useWorkspacePage()
const props = defineProps<{ menu?: boolean }>()
const { isCollapsed: preferredCollapsed, toggle } = useSidebar()
const isCollapsed = computed(() => !props.menu && preferredCollapsed.value)
const sidebarScroll = useSidebarScrollStore()
const nav = useTemplateRef<HTMLElement>('nav')
const scrollArea = useTemplateRef<HTMLElement>('scrollArea')

watchPostEffect((onCleanup) => {
  if (!nav.value || !scrollArea.value || isCollapsed.value) return
  const scrollbar = OverlayScrollbars(
    {
      target: nav.value,
      elements: { viewport: nav.value },
      scrollbars: { slot: scrollArea.value },
    },
    {
      overflow: { x: 'hidden', y: 'scroll' },
      scrollbars: { autoHide: 'scroll', autoHideDelay: 650 },
    },
  )
  onCleanup(() => scrollbar.destroy())
})

const tracksScroll = computed(
  () => !props.menu && !isCollapsed.value && page?.active.value !== false,
)
let syncedScrollTop: number | null = null
let hasUserScrolled = false

/** 记录当前主导航滚动位置。 */
function rememberScroll(): void {
  if (!tracksScroll.value || !nav.value) return
  const current = nav.value.scrollTop
  if (syncedScrollTop === null || Math.abs(current - syncedScrollTop) > 1) {
    hasUserScrolled = true
  }
  syncedScrollTop = current
  sidebarScroll.scrollTop = current
}

/** 确保当前激活的导航项位于可视区域内。 */
function revealActiveItem(): void {
  if (!tracksScroll.value || !nav.value) return
  const viewport = nav.value
  if (viewport.clientHeight <= 0) return
  const active = viewport.querySelector<HTMLElement>('[aria-current="page"]')
  if (!active) return
  const navRect = viewport.getBoundingClientRect()
  const itemRect = active.getBoundingClientRect()
  if (itemRect.height <= 0) return
  if (itemRect.top < navRect.top || itemRect.bottom > navRect.bottom) {
    active.scrollIntoView({ block: 'nearest' })
    syncedScrollTop = viewport.scrollTop
    sidebarScroll.scrollTop = viewport.scrollTop
  }
}

/** 恢复主导航滚动位置并定位到当前激活项。 */
function restoreScroll(): void {
  if (tracksScroll.value && nav.value) {
    hasUserScrolled = false
    nav.value.scrollTop = sidebarScroll.scrollTop
    syncedScrollTop = nav.value.scrollTop
    revealActiveItem()
  }
}

/**
 * 响应二级分组展开动画结束后补全激活导航项的可见性定位。
 * @param event 过渡结束事件
 */
function onNavTransitionEnd(event: TransitionEvent): void {
  if (event.propertyName === 'grid-template-rows' && !hasUserScrolled) {
    revealActiveItem()
  }
}

onMounted(restoreScroll)
onActivated(restoreScroll)
watch(tracksScroll, restoreScroll, { flush: 'post' })
watch(
  () => route.path,
  () => {
    hasUserScrolled = false
    revealActiveItem()
  },
  { flush: 'post' },
)

const hierarchyAvailable = useHierarchyAvailability(() =>
  auth.can([PERMISSION_CODES.hierarchyView]),
)
const items = computed(() =>
  visibleNavItems(
    NAV_ITEMS.map((item) =>
      item.children
        ? {
            ...item,
            children: item.children.filter(
              (child) => child.key !== 'hierarchy' || hierarchyAvailable.value,
            ),
          }
        : item,
    ),
    (codes) => auth.can(codes, 'any'),
  ),
)
const itemSignature = computed(() =>
  items.value
    .map(
      (item) =>
        `${item.key}:${item.children?.map((child) => child.key).join(',') ?? ''}`,
    )
    .join('|'),
)
watch(
  itemSignature,
  () => {
    if (!hasUserScrolled) revealActiveItem()
  },
  { flush: 'post' },
)

/**
 * 判断给定目标路径是否处于当前激活状态。
 * @param to 导航项目标路径
 */
function isActive(to: string | undefined): boolean {
  return isPathActive(route.path, to)
}

const userInitial = computed(() =>
  (auth.displayName || '?').slice(0, 1).toUpperCase(),
)
const userTitle = computed(() => auth.displayName || '未登录')

const toggleLabel = computed(() =>
  isCollapsed.value ? '展开侧栏' : '折叠侧栏',
)

/** 确认后退出当前登录并返回登录页。 */
async function onLogout(): Promise<void> {
  if (workspace && !(await workspace.confirmLogout())) return
  await auth.logout()
  await router.replace({ name: 'login' })
}
</script>

<template>
  <aside
    class="nav-rail relative z-40 flex h-full shrink-0 flex-col border-r border-border-subtle bg-surface-panel/60 backdrop-blur-md transition-[width] duration-200"
    :class="[
      isCollapsed ? 'w-[60px] items-center' : 'w-[216px] max-w-full',
      { 'nav-rail--menu': menu },
    ]"
  >
    <RouterLink
      to="/"
      class="nav-brand flex h-16 w-full shrink-0 items-center gap-2.5 text-accent-on-surface"
      :class="isCollapsed ? 'justify-center' : 'px-3'"
      title="返回工作台"
      aria-label="返回工作台"
    >
      <AppLogo :size="isCollapsed ? 26 : 30" />
      <span
        v-if="!isCollapsed"
        class="font-display min-w-0 truncate text-[13px] font-semibold tracking-[0.16em] text-text-title"
      >
        数字孪生
      </span>
    </RouterLink>

    <div
      class="mx-3 h-px shrink-0 bg-gradient-to-r from-transparent via-accent-primary/30 to-transparent"
      :class="isCollapsed ? 'w-9' : 'self-stretch'"
    />

    <div
      ref="scrollArea"
      :class="
        isCollapsed
          ? 'contents'
          : 'nav-scroll-area relative flex min-h-0 flex-1 flex-col'
      "
    >
      <nav
        id="app-nav"
        ref="nav"
        class="flex flex-1 flex-col gap-1.5 py-3"
        :class="isCollapsed ? 'items-center' : 'overflow-y-auto px-2'"
        aria-label="主导航"
        @scroll.passive="rememberScroll"
        @transitionend="onNavTransitionEnd"
      >
        <template v-for="item in items" :key="item.key">
          <AppNavGroupFlyout
            v-if="item.children?.length && isCollapsed"
            :item="item"
            :current-path="route.path"
          />
          <AppNavGroupTree
            v-else-if="item.children?.length"
            class="shrink-0"
            :item="item"
            :current-path="route.path"
          />
          <RouterLink
            v-else
            :to="item.to ?? '/'"
            class="relative flex h-10 items-center gap-2 rounded-md text-[13px] transition-colors"
            :class="[
              isCollapsed ? 'w-10 justify-center' : 'shrink-0 px-2.5',
              isActive(item.to)
                ? 'bg-accent-primary/10 text-accent-on-surface'
                : 'text-text-secondary hover:bg-accent-primary/10 hover:text-text-primary',
            ]"
            :title="isCollapsed ? item.label : undefined"
            :aria-label="item.label"
            :aria-current="isActive(item.to) ? 'page' : undefined"
          >
            <span
              v-if="isActive(item.to)"
              class="absolute -left-2 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r bg-accent-primary"
            />
            <DtIcon :name="item.icon" :size="isCollapsed ? 19 : 16" />
            <span v-if="!isCollapsed" class="truncate">{{ item.label }}</span>
          </RouterLink>
        </template>
      </nav>
    </div>

    <div
      class="flex w-full shrink-0 items-center border-t border-border-subtle py-3"
      :class="isCollapsed ? 'flex-col gap-2' : 'gap-2.5 px-3'"
    >
      <RouterLink
        to="/profile"
        class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border bg-surface-raised text-xs font-semibold text-accent-on-surface transition-colors"
        :class="
          isActive('/profile')
            ? 'border-accent-primary'
            : 'border-border-default hover:border-accent-primary'
        "
        :title="userTitle"
        :aria-label="`个人中心 · ${userTitle}`"
        :aria-current="isActive('/profile') ? 'page' : undefined"
      >
        {{ userInitial }}
      </RouterLink>
      <span
        v-if="!isCollapsed"
        class="min-w-0 flex-1 truncate text-xs text-text-secondary"
      >
        {{ userTitle }}
      </span>
      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="log-out"
        aria-label="退出登录"
        title="退出登录"
        :disabled="workspace?.closing.value ?? false"
        @click="onLogout"
      />
    </div>

    <span v-if="!menu" class="nav-toggle">
      <DtButton
        variant="soft"
        intent="primary"
        size="xs"
        :icon="isCollapsed ? 'chevron-down' : 'chevron-up'"
        :aria-label="toggleLabel"
        :aria-expanded="!isCollapsed"
        aria-controls="app-nav"
        :title="toggleLabel"
        @click="toggle"
      />
    </span>
  </aside>
</template>

<style scoped lang="scss">
@use '@/styles/tokens-bridge' as t;

.nav-scroll-area :deep(.os-scrollbar) {
  --os-size: 8px;
  --os-handle-bg: rgba(var(--accent-primary-rgb), 0.45);
  --os-handle-bg-hover: rgba(var(--accent-primary-rgb), 0.65);
  --os-handle-bg-active: var(--accent-primary);
}

.nav-rail--menu {
  .nav-brand {
    width: calc(100% - var(--ctl-h-sm) - 16px);
  }

  nav {
    overscroll-behavior: contain;
  }
}

$toggle-size: 20px;
$toggle-hit-size: 24px;

.nav-toggle {
  position: absolute;
  right: -$toggle-size * 0.5;
  top: 50%;
  z-index: 1;
  display: inline-flex;
  transform: translateY(-50%);
  border-radius: var(--radius-pill);
  background: var(--surface-base);

  :deep(.dt-btn) {
    position: relative;
    width: $toggle-size;
    height: $toggle-size;
    border-radius: var(--radius-pill);

    &::before {
      content: '';
      position: absolute;
      inset: ($toggle-size - $toggle-hit-size) * 0.5;
    }
  }

  :deep(.dt-icon) {
    transform: rotate(-90deg);
  }
}

@include t.reduced-motion {
  .nav-rail {
    transition: none;
  }
}
</style>
