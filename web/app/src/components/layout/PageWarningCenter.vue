<script setup lang="ts">
/** @fileoverview 顶栏右侧的本页警告入口与最新消息预览。 */
import {
  computed,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { DtBadge, DtButton, DtIcon, DtPopover, DtProgress } from '@dt/ui'
import { useEmbedContext } from '@/features/embed/context'
import { usePageWarnings, type PageWarningItem } from './pageWarnings'

const PREVIEW_MS = 5000
const props = defineProps<{ compact: boolean }>()
const embed = useEmbedContext()
const atEdge = computed(() => props.compact || embed.isEmbedded.value)
const warnings = usePageWarnings()
const count = computed(() => warnings?.value.length ?? 0)
const label = computed(() => `查看本页警告，共 ${count.value} 条`)
const preview = shallowRef<PageWarningItem>()
const isOpen = ref(false)
let active = true
let timer: ReturnType<typeof setTimeout> | undefined

function hidePreview(): void {
  clearTimeout(timer)
  preview.value = undefined
}

function setOpen(open: boolean): void {
  hidePreview()
  isOpen.value = open
}

watch(
  () => warnings?.value,
  (items, previous) => {
    const latest = items?.[0]
    if (!latest) return setOpen(false)
    if (preview.value && !items.includes(preview.value)) hidePreview()
    // ⚠ 撤下最新一条时，余下的旧警告不应再次弹出。
    if (!active || isOpen.value || previous?.includes(latest)) return
    hidePreview()
    preview.value = latest
    timer = setTimeout(hidePreview, PREVIEW_MS)
  },
  { immediate: true },
)

onActivated(() => {
  active = true
})
onDeactivated(() => {
  active = false
  setOpen(false)
})
onBeforeUnmount(hidePreview)
</script>

<template>
  <div
    v-if="count || compact"
    class="relative flex shrink-0"
    :class="{ 'w-9': compact }"
  >
    <DtPopover
      v-if="count"
      :open="isOpen"
      :align="atEdge ? 'end' : 'center'"
      panel-label="本页警告"
      @update:open="setOpen"
    >
      <template #default="{ toggle, panelId }">
        <DtButton
          v-if="compact"
          size="sm"
          variant="soft"
          intent="warning"
          aria-haspopup="dialog"
          :aria-controls="panelId"
          :aria-expanded="isOpen"
          :aria-label="label"
          @click="toggle"
        >
          <template #leading>
            <DtBadge intent="warning" :value="count">
              <DtIcon name="alert-triangle" :size="16" />
            </DtBadge>
          </template>
        </DtButton>
        <DtButton
          v-else
          class="warning-trigger"
          size="sm"
          variant="soft"
          intent="warning"
          icon="alert-triangle"
          :icon-right="isOpen ? 'chevron-up' : 'chevron-down'"
          aria-haspopup="dialog"
          :aria-controls="panelId"
          :aria-expanded="isOpen"
          :aria-label="label"
          @click="toggle"
        >
          {{ count }}
        </DtButton>
      </template>
      <template #content="{ close }">
        <div
          class="warning-panel flex items-center gap-2 border-b border-border-subtle pb-2"
        >
          <strong class="text-sm">本页警告</strong>
          <span class="text-xs text-text-secondary">{{ count }} 条</span>
          <DtButton
            class="ml-auto"
            icon="close"
            size="xs"
            intent="neutral"
            variant="ghost"
            aria-label="收起本页警告"
            @click="close"
          />
        </div>
        <ul class="warning-list">
          <li v-for="item in warnings" :key="item.id" class="warning-item">
            <span class="warning-icon">
              <DtIcon name="alert-triangle" :size="17" />
            </span>
            <div>
              <strong>{{ item.title }}</strong>
              <p>{{ item.message }}</p>
            </div>
          </li>
        </ul>
      </template>
    </DtPopover>
    <div role="status" aria-atomic="true">
      <div
        v-if="preview"
        :key="preview.id + preview.message"
        class="warning-preview warning-item"
        :class="{ 'warning-preview--edge': atEdge }"
      >
        <span class="warning-icon">
          <DtIcon name="alert-triangle" :size="17" />
        </span>
        <div class="min-w-0 flex-1">
          <div class="flex items-center justify-between gap-2">
            <strong class="text-state-warning">{{ preview.title }}</strong>
            <DtButton
              class="pointer-events-auto"
              icon="close"
              size="xs"
              intent="neutral"
              variant="ghost"
              aria-label="收起警告预览"
              @click="hidePreview"
            />
          </div>
          <p class="line-clamp-3">{{ preview.message }}</p>
        </div>
        <div class="warning-countdown" aria-hidden="true">
          <DtProgress
            :value="100"
            size="sm"
            intent="warning"
            :style="{ animationDuration: PREVIEW_MS + 'ms' }"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/tokens-bridge' as t;

.warning-trigger {
  min-width: 4.875rem;
  border-radius: var(--radius-pill);
  border-color: rgba(var(--state-warning-rgb), 0.46);
  font-variant-numeric: tabular-nums;
}

.warning-panel {
  width: min(20rem, 100vw - 3rem);
}

.warning-list {
  max-height: min(50vh, 28rem);
  overflow-y: auto;
  overscroll-behavior: contain;
  margin: 0;
  padding: 0;

  .warning-item {
    padding: 0.8rem 0;

    + .warning-item {
      border-top: 1px solid var(--border-subtle);
    }

    &:last-child {
      padding-bottom: 0.25rem;
    }
  }
}

.warning-item {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  color: var(--text-primary);
  font-size: var(--font-size-body);
  line-height: 1.5;
  overflow-wrap: anywhere;

  p {
    margin: 0.25rem 0 0;
    font-size: var(--font-size-compact);
    line-height: 1.6;
    color: var(--text-secondary);
  }
}

.warning-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  background: rgba(var(--state-warning-rgb), 0.11);
  border-radius: var(--radius-md);
  color: var(--state-warning-on-surface);
}

.warning-preview {
  --edge: rgba(var(--state-warning-rgb), 0.38);
  --panel: color-mix(in srgb, var(--surface-base) 94%, var(--text-title));

  position: absolute;
  top: calc(100% + 0.75rem);
  left: 50%;
  translate: -50% 0;
  width: min(21.75rem, 100vw - 2rem);
  padding: 1rem;
  background: var(--panel);
  border: 1px solid var(--edge);
  border-radius: var(--radius-lg);
  box-shadow: var(--fx-shadow-menu);
  backdrop-filter: blur(10px);
  pointer-events: none;
  animation: dt-overlay-enter var(--motion-fast) var(--motion-ease-enter);

  &::before {
    content: '';
    position: absolute;
    top: -5.5px;
    left: calc(50% - 5px);
    width: 10px;
    height: 10px;
    transform: rotate(45deg);
    background: var(--panel);
    border-top: 1px solid var(--edge);
    border-left: 1px solid var(--edge);
  }

  &--edge {
    left: auto;
    right: 0;
    translate: none;

    &::before {
      left: auto;
      right: 1rem;
    }
  }
}

.warning-countdown {
  position: absolute;
  inset: auto 0.75rem 0;
  height: 2px;
  overflow: hidden;
  background: rgba(var(--state-warning-rgb), 0.12);

  .dt-progress {
    margin-top: -2px;
    transform-origin: left;
    animation: dt-warning-countdown linear forwards;
  }

  @include t.reduced-motion {
    display: none;
  }
}
</style>
