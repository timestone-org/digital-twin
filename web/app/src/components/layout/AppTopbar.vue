<script setup lang="ts">
/** @fileoverview 管理端顶栏，展示返回入口、页面标题、操作槽位、警告入口、快速跳转与时钟。 */
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  useTemplateRef,
  watch,
} from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { DtDigits, DtIcon } from '@dt/ui'

import { formatTimeOfDay } from '@/utils/datetime'
import { usePreviousPage } from '@/composables/usePreviousPage'
import { useEmbedContext } from '@/features/embed/context'

import ThemeSwitcher from './ThemeSwitcher.vue'
import PageWarningCenter from './PageWarningCenter.vue'
import { useTopbarAssistant } from './topbarAssistant'

const props = defineProps<{
  compact?: boolean
  title?: string | undefined
  subtitle?: string | undefined
  /** 返回入口的回退路径。 */
  backTo?: string | undefined
  backLabel?: string | undefined
  /** 是否在顶栏展示快速跳转入口。 */
  showCommandTrigger?: boolean
}>()

const emit = defineEmits<{
  'open-palette': []
}>()

const embed = useEmbedContext()
const router = useRouter()
const previous = usePreviousPage(router)
const assistantSlot = useTopbarAssistant()
const assistantHost = useTemplateRef<HTMLElement>('assistantHost')

watch(
  assistantHost,
  (element) => {
    if (assistantSlot) assistantSlot.host.value = element
  },
  { immediate: true },
)

watch(
  () => Boolean(props.compact),
  (compact) => {
    if (assistantSlot) assistantSlot.compact.value = compact
  },
  { immediate: true },
)

const backText = computed(() =>
  previous.value === null ? (props.backLabel ?? '返回') : '返回',
)

/**
 * 在存在站内来路时执行返回导航。
 * @param event 点击事件
 */
function followBack(event: MouseEvent): void {
  if (event.defaultPrevented || previous.value === null) return
  event.preventDefault()
  router.back()
}

const now = ref(formatTimeOfDay())
let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  timer = setInterval(() => {
    now.value = formatTimeOfDay()
  }, 1000)
})

onBeforeUnmount(() => {
  if (timer !== null) clearInterval(timer)
  if (assistantSlot && assistantSlot.host.value === assistantHost.value) {
    assistantSlot.host.value = null
  }
})
</script>

<template>
  <header
    class="topbar-header relative z-30 flex shrink-0 flex-nowrap items-center border-b border-border-subtle bg-surface-panel/40 backdrop-blur-md"
    :class="compact ? 'h-13 gap-2 px-3' : 'h-16 gap-3 px-5'"
  >
    <span class="pointer-events-none absolute inset-0 overflow-hidden">
      <span class="topbar-scan absolute inset-y-0 left-0 w-1/3" />
    </span>

    <div
      class="topbar-title relative z-10 flex min-w-0 shrink-[1000] items-center"
      :class="[compact ? 'gap-2' : 'gap-3', { 'min-w-8': backTo }]"
    >
      <slot name="navigation" />
      <RouterLink
        v-if="backTo"
        :to="previous ?? backTo"
        replace
        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-default text-text-secondary transition-colors hover:border-accent-primary hover:text-accent-on-surface"
        :aria-label="backText"
        :title="backText"
        @click.left.exact.capture="followBack"
      >
        <DtIcon name="arrow-right" :size="16" class="rotate-180" />
      </RouterLink>

      <div class="min-w-0">
        <h1
          v-if="title"
          class="dt-glow-text truncate font-semibold tracking-wide"
          :class="compact ? 'text-base' : 'text-xl'"
          :title="title"
        >
          {{ title }}
        </h1>
        <p
          v-if="subtitle && !compact"
          class="truncate text-xs text-text-disabled"
          :title="subtitle"
        >
          {{ subtitle }}
        </p>
      </div>
    </div>

    <div
      class="relative z-10 ml-auto flex min-w-0 flex-1 items-center justify-end"
      :class="compact ? 'gap-2' : 'gap-3'"
    >
      <div
        class="topbar-actions flex min-w-0 flex-1 items-center justify-end gap-2"
      >
        <slot name="actions" />
      </div>

      <div class="topbar-chrome flex shrink-0 items-center gap-2">
        <PageWarningCenter :compact="compact ?? false" />
        <div
          v-if="assistantSlot"
          ref="assistantHost"
          class="topbar-assistant-host flex shrink-0 items-center"
        />
        <button
          v-if="showCommandTrigger && !embed.isEmbedded.value"
          type="button"
          class="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border-default bg-surface-raised/80 text-xs text-text-secondary transition-colors hover:border-accent-primary hover:text-text-primary"
          :class="compact ? 'w-8 px-0' : 'w-8 px-0 2xl:w-auto 2xl:px-2.5'"
          aria-label="快速跳转命令面板"
          title="快速跳转（⌘K / Ctrl+K）"
          data-test="command-palette-trigger"
          @click="emit('open-palette')"
        >
          <DtIcon name="search" :size="13" />
          <span v-if="!compact" class="hidden 2xl:inline">快速跳转</span>
          <kbd
            v-if="!compact"
            class="hidden rounded border border-border-subtle bg-surface-sunken px-1 py-0.5 font-mono text-2xs text-text-disabled 2xl:inline"
          >
            ⌘K
          </kbd>
        </button>
        <ThemeSwitcher v-if="!embed.isEmbedded.value" />
        <div
          v-if="!compact"
          class="hidden shrink-0 items-center gap-2 text-text-secondary 2xl:flex"
        >
          <DtIcon
            name="activity"
            :size="14"
            class="text-accent-on-surface/70"
          />
          <DtDigits
            :value="now"
            class="topbar-clock text-sm tracking-wider text-accent-on-surface"
          />
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped lang="scss">
@use '@/styles/tokens-bridge' as t;

.topbar-assistant-host:empty {
  display: none;
}

.topbar-actions:not(:has(> *)) {
  display: none;
}

.topbar-actions:has(> *) + .topbar-chrome {
  padding-left: 8px;
  border-left: 1px solid var(--border-subtle);
}

.topbar-header:has(.topbar-actions > *) .topbar-title {
  max-width: clamp(10rem, 26vw, 28rem);
}

.topbar-clock {
  display: inline-block;
  min-width: 9ch;
  text-align: center;
}

.topbar-scan {
  background: linear-gradient(
    90deg,
    transparent,
    rgba(var(--accent-primary-rgb), 0.12),
    transparent
  );
  animation: dt-scan-x 4s linear infinite;
}

@include t.reduced-motion {
  .topbar-scan {
    animation: none;
  }
}
</style>
