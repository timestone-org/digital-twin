<script setup lang="ts">
/** @fileoverview 工作页签栏，提供滚动导航、溢出列表、中键关闭与批量关闭确认。 */
import {
  computed,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { DtButton, DtIcon, DtPopover, useConfirm } from '@dt/ui'
import { useWorkspace } from './context'

withDefaults(defineProps<{ maxWidth?: string }>(), { maxWidth: '48rem' })
const workspace = useWorkspace()
const router = useRouter()
const confirm = useConfirm()
const strip = ref<HTMLElement | null>(null)
const isConfirming = ref(false)
const isMenuOpen = ref(false)
const isOverflowing = ref(false)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
const confirmAnchor = shallowRef<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | null = null

const items = computed(() => workspace?.tabs.value ?? [])
const canCloseOthers = computed(() =>
  items.value.some(
    (tab) => tab.key !== '/' && tab.key !== workspace?.activeKey.value,
  ),
)

/** 更新页签栏溢出标记与左右滚动可用状态。 */
function syncOverflow(): void {
  const element = strip.value
  if (element === null) {
    isOverflowing.value = false
    canScrollLeft.value = false
    canScrollRight.value = false
    return
  }
  const maxScroll = Math.max(0, element.scrollWidth - element.clientWidth)
  isOverflowing.value = maxScroll > 2
  canScrollLeft.value = element.scrollLeft > 2
  canScrollRight.value = maxScroll - element.scrollLeft > 2
}

/** 将当前激活页签移入可见区域并更新滚动状态。 */
function revealActive(): void {
  strip.value
    ?.querySelector('[aria-current="page"]')
    ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  syncOverflow()
}

/**
 * 将垂直滚轮输入转为页签栏横向滚动。
 * @param event 滚轮事件
 */
function scrollTabs(event: WheelEvent): void {
  const element = strip.value
  if (element === null || element.scrollWidth <= element.clientWidth) return
  if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  element.scrollLeft += event.deltaY
  syncOverflow()
  event.preventDefault()
}

/**
 * 按指定方向步进滚动页签栏。
 * @param direction 滚动方向，-1 为向左，1 为向右
 */
function scrollByDirection(direction: -1 | 1): void {
  const element = strip.value
  if (element === null) return
  const step = Math.max(160, Math.round(element.clientWidth * 0.65))
  const maxScroll = Math.max(0, element.scrollWidth - element.clientWidth)
  const target = Math.min(
    maxScroll,
    Math.max(0, element.scrollLeft + direction * step),
  )
  if (typeof element.scrollTo === 'function') {
    element.scrollTo({ left: target, behavior: 'smooth' })
  } else {
    element.scrollLeft = target
  }
  syncOverflow()
}

/**
 * 响应鼠标中键点击关闭指定页签。
 * @param key 目标页签标识
 */
function onMiddleClose(key: string): void {
  if (key === '/' || workspace === null || workspace.closing.value) return
  void workspace.close(key)
}

/**
 * 关闭溢出菜单并跳转至目标页签路径。
 * @param fullPath 目标页签完整路径
 * @param closePopover 关闭溢出菜单的回调
 */
function jumpToTab(fullPath: string, closePopover: () => void): void {
  closePopover()
  void router.push(fullPath)
}

/**
 * 确认并关闭除首页与当前页签外的其他页签。
 * @param event 触发按钮的鼠标事件
 */
async function closeOthers(event: MouseEvent): Promise<void> {
  if (workspace === null || workspace.closing.value || !canCloseOthers.value)
    return
  if (isConfirming.value) {
    cancelOwnConfirmation()
    return
  }
  isMenuOpen.value = false
  isConfirming.value = true
  confirmAnchor.value =
    event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  try {
    const accepted = await confirm.ask(
      {
        title: '关闭其他页签',
        message: '保留当前页面，关闭其他页签。未保存的改动会另行确认。',
        confirmText: '关闭其他',
        cancelText: '取消',
        danger: true,
      },
      confirmAnchor.value ?? undefined,
    )
    if (accepted) await workspace.closeOthers()
  } finally {
    isConfirming.value = false
    confirmAnchor.value = null
  }
}

/** 取消当前组件发起的关闭确认。 */
function cancelOwnConfirmation(): void {
  isMenuOpen.value = false
  if (
    confirmAnchor.value !== null &&
    confirm.anchor.value === confirmAnchor.value
  )
    confirm.resolve(false)
}

/** 停止监听页签栏尺寸变化。 */
function disconnectObserver(): void {
  resizeObserver?.disconnect()
  resizeObserver = null
}

/** 开始监听页签栏尺寸变化以同步溢出状态。 */
function connectObserver(): void {
  disconnectObserver()
  if (strip.value === null || typeof ResizeObserver === 'undefined') return
  resizeObserver = new ResizeObserver(syncOverflow)
  resizeObserver.observe(strip.value)
}

onDeactivated(cancelOwnConfirmation)
onBeforeUnmount(() => {
  cancelOwnConfirmation()
  disconnectObserver()
})

onMounted(() => {
  connectObserver()
  revealActive()
})
onActivated(() => {
  connectObserver()
  revealActive()
})
watch(
  strip,
  () => {
    connectObserver()
    syncOverflow()
  },
  { flush: 'post' },
)
watch(
  [() => workspace?.activeKey.value, () => items.value.length],
  () => {
    isMenuOpen.value = false
    revealActive()
  },
  { flush: 'post' },
)
</script>

<template>
  <div
    v-if="workspace && items.length"
    class="workspace-tabs"
    :style="{ '--workspace-tabs-max-width': maxWidth }"
  >
    <DtButton
      v-if="isOverflowing"
      icon="chevron-left"
      variant="ghost"
      size="xs"
      intent="neutral"
      class="workspace-tabs__scroll"
      aria-label="向左滚动页签"
      title="向左滚动页签"
      :disabled="!canScrollLeft"
      @click="scrollByDirection(-1)"
    />
    <nav
      ref="strip"
      aria-label="已打开页面"
      class="workspace-tabs__list"
      :class="{
        'has-left-fade': canScrollLeft,
        'has-right-fade': canScrollRight,
      }"
      @wheel="scrollTabs"
      @scroll="syncOverflow"
    >
      <div
        v-for="tab in items"
        :key="tab.key"
        class="workspace-tabs__item"
        :class="{ 'is-active': tab.key === workspace.activeKey.value }"
        @mousedown.middle.prevent
        @auxclick.middle.prevent="onMiddleClose(tab.key)"
      >
        <RouterLink
          :to="tab.route.fullPath"
          :aria-current="
            tab.key === workspace.activeKey.value ? 'page' : undefined
          "
          :title="tab.title"
          class="workspace-tabs__link"
        >
          <span
            v-if="tab.dirty"
            aria-label="未保存"
            class="workspace-tabs__dirty"
          />
          <span class="truncate">{{ tab.title }}</span>
        </RouterLink>
        <DtButton
          v-if="tab.key !== '/'"
          icon="close"
          variant="ghost"
          size="xs"
          intent="neutral"
          class="workspace-tabs__close"
          :aria-label="'关闭 ' + tab.title"
          :disabled="workspace.closing.value"
          @click="void workspace.close(tab.key)"
        />
      </div>
    </nav>
    <DtButton
      v-if="isOverflowing"
      icon="chevron-right"
      variant="ghost"
      size="xs"
      intent="neutral"
      class="workspace-tabs__scroll"
      aria-label="向右滚动页签"
      title="向右滚动页签"
      :disabled="!canScrollRight"
      @click="scrollByDirection(1)"
    />
    <div class="workspace-tabs__actions">
      <DtPopover
        v-if="isOverflowing"
        v-model:open="isMenuOpen"
        side="bottom"
        align="end"
        panel-label="已打开页签列表"
      >
        <template #default="{ toggle, isOpen }">
          <button
            type="button"
            class="workspace-tabs__overflow"
            aria-label="全部已打开页签"
            title="全部已打开页签"
            aria-haspopup="dialog"
            :aria-expanded="isOpen"
            @click="toggle"
          >
            <span>{{ items.length }}</span>
            <DtIcon name="chevron-down" :size="12" />
          </button>
        </template>
        <template #content="{ close }">
          <ul class="workspace-tabs__menu" role="list">
            <li
              v-for="tab in items"
              :key="tab.key"
              class="workspace-tabs__menu-row"
              :class="{ 'is-active': tab.key === workspace.activeKey.value }"
            >
              <button
                type="button"
                class="workspace-tabs__menu-jump"
                :title="tab.title"
                @click="jumpToTab(tab.route.fullPath, close)"
              >
                <span
                  v-if="tab.dirty"
                  aria-label="未保存"
                  class="workspace-tabs__dirty"
                />
                <span class="truncate">{{ tab.title }}</span>
              </button>
              <DtButton
                v-if="tab.key !== '/'"
                icon="close"
                variant="ghost"
                size="xs"
                intent="neutral"
                class="workspace-tabs__menu-close"
                :aria-label="'从列表关闭 ' + tab.title"
                :disabled="workspace.closing.value"
                @click="void workspace.close(tab.key)"
              />
            </li>
          </ul>
        </template>
      </DtPopover>
      <DtButton
        icon="tabs-close"
        variant="ghost"
        size="xs"
        intent="neutral"
        class="workspace-tabs__close-others"
        aria-label="关闭其他页签"
        title="关闭其他页签"
        :disabled="!canCloseOthers || workspace.closing.value"
        aria-haspopup="dialog"
        :aria-expanded="isConfirming"
        @click="void closeOthers($event)"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.workspace-tabs {
  --workspace-tabs-side-reserve: 17rem;

  position: absolute;
  z-index: 35;
  top: 0;
  left: 50%;
  display: flex;
  align-items: center;
  width: max-content;
  max-width: min(
    var(--workspace-tabs-max-width),
    max(16rem, calc(100% - 2 * var(--workspace-tabs-side-reserve)))
  );
  padding: 2px 3px;
  border: 1px solid color-mix(in srgb, var(--text-primary) 10%, transparent);
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--surface-panel) 90%, transparent);
  box-shadow:
    0 5px 18px color-mix(in srgb, var(--surface-base) 35%, transparent),
    inset 0 1px 0 color-mix(in srgb, var(--text-primary) 5%, transparent);
  backdrop-filter: blur(18px) saturate(1.3);
  transform: translate(-50%, -50%);

  &__scroll {
    flex-shrink: 0;
    width: 22px;
    min-width: 22px;
    height: 22px;
    min-height: 22px;
    padding: 0;
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
  }

  &__list {
    display: flex;
    flex: 1 1 auto;
    align-items: center;
    min-width: 0;
    gap: 2px;
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    border-radius: var(--radius-pill);

    &::-webkit-scrollbar {
      display: none;
    }

    &.has-left-fade {
      mask-image: linear-gradient(
        to right,
        transparent,
        black 20px,
        black 100%
      );
    }

    &.has-right-fade {
      mask-image: linear-gradient(
        to right,
        black 0%,
        black calc(100% - 20px),
        transparent
      );
    }

    &.has-left-fade.has-right-fade {
      mask-image: linear-gradient(
        to right,
        transparent,
        black 20px,
        black calc(100% - 20px),
        transparent
      );
    }
  }

  &__item {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    height: 24px;
    padding-right: 2px;
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    transition:
      background 160ms ease,
      color 160ms ease,
      box-shadow 160ms ease;

    &:hover {
      color: var(--text-primary);
      background: color-mix(in srgb, var(--text-primary) 5%, transparent);
    }

    &.is-active {
      color: var(--accent-on-surface);
      background: color-mix(
        in srgb,
        var(--accent-primary) 14%,
        var(--surface-panel)
      );
      box-shadow: inset 0 0 0 1px
        color-mix(in srgb, var(--accent-primary) 18%, transparent);
    }

    &:hover .workspace-tabs__close,
    &:focus-within .workspace-tabs__close,
    &.is-active .workspace-tabs__close {
      opacity: 1;
    }
  }

  &__link {
    display: flex;
    align-items: center;
    max-width: 14rem;
    height: 100%;
    gap: 7px;
    padding: 0 6px 0 8px;
    border-radius: var(--radius-pill);
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;

    &:focus-visible {
      outline: 2px solid var(--accent-primary);
      outline-offset: -2px;
    }
  }

  &__dirty {
    flex-shrink: 0;
    width: 5px;
    height: 5px;
    border-radius: var(--radius-pill);
    background: var(--state-warning);
  }

  &__close {
    width: 20px;
    min-width: 20px;
    height: 20px;
    min-height: 20px;
    padding: 0;
    border-radius: var(--radius-pill);
    color: inherit;
    opacity: 0;
    transition:
      opacity 140ms ease,
      background 140ms ease;
  }

  &__actions {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: 2px;
    margin-left: 3px;
    padding-left: 3px;
    border-left: 1px solid
      color-mix(in srgb, var(--text-primary) 10%, transparent);
  }

  &__overflow {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 24px;
    padding: 0 6px;
    border: 0;
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text-secondary);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    transition:
      color 160ms ease,
      background 160ms ease;

    &:hover {
      color: var(--text-primary);
      background: color-mix(in srgb, var(--text-primary) 6%, transparent);
    }

    &:focus-visible {
      outline: 2px solid var(--accent-primary);
      outline-offset: -2px;
    }
  }

  &__close-others {
    width: 24px;
    min-width: 24px;
    height: 24px;
    min-height: 24px;
    padding: 0;
    border-radius: var(--radius-pill);
    color: var(--text-secondary);
    transition:
      color 160ms ease,
      background 160ms ease;

    &:enabled:hover {
      color: var(--state-danger-on-surface);
      background: color-mix(in srgb, var(--state-danger) 10%, transparent);
    }
  }
}

.workspace-tabs__menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 14rem;
  max-width: 22rem;
  max-height: 20rem;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  list-style: none;
}

.workspace-tabs__menu-row {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: var(--radius-md);
  color: var(--text-secondary);

  &:hover {
    color: var(--text-primary);
    background: color-mix(in srgb, var(--text-primary) 6%, transparent);
  }

  &.is-active {
    color: var(--accent-on-surface);
    background: color-mix(
      in srgb,
      var(--accent-primary) 14%,
      var(--surface-panel)
    );
  }
}

.workspace-tabs__menu-jump {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  gap: 7px;
  padding: 6px 8px;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}

.workspace-tabs__menu-close {
  flex-shrink: 0;
  margin-right: 2px;
}

@media (hover: none) {
  .workspace-tabs__close {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .workspace-tabs__item,
  .workspace-tabs__close,
  .workspace-tabs__overflow,
  .workspace-tabs__close-others {
    transition: none;
  }
}
</style>
