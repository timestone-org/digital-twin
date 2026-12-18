<script setup lang="ts">
/**
 * @fileoverview AppTopbar —— 返回入口 + 页面标题 + 扫描装饰 + 时钟 + actions 槽。
 * 导航不在这里：它常驻最左侧的 AppNavRail。
 */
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
  /** 给了才显示返回入口，作为没有站内来路时的回退路径。 */
  backTo?: string | undefined
  backLabel?: string | undefined
  /** 开启后在顶栏右侧展示 ⌘K 快速跳转入口，由 AppShell 负责承接弹窗。 */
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

function followBack(event: MouseEvent): void {
  if (event.defaultPrevented || previous.value === null) return
  event.preventDefault()
  router.back()
}

// 初值在 setup 里就取：只在 onMounted 里赋值的话时钟位置会空一帧
const now = ref(formatTimeOfDay())
let timer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  timer = setInterval(() => {
    now.value = formatTimeOfDay()
  }, 1000)
})

// ⚠ 顶栏常驻整个会话，定时器不清就是一条持续累积的泄漏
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
    <!-- 扫描光带单独套一层 overflow-hidden，避免裁掉右侧可能出现的下拉面板 -->
    <span class="pointer-events-none absolute inset-0 overflow-hidden">
      <span class="topbar-scan absolute inset-y-0 left-0 w-1/3" />
    </span>

    <!--
      shrink-[1000]：装不下时标题先让——它是说明性的，可以截断；右侧 actions 槽里
      是要点的控件。标题压窄了全名靠 title 悬停看。
    -->
    <div
      class="topbar-title relative z-10 flex min-w-0 shrink-[1000] items-center"
      :class="[compact ? 'gap-2' : 'gap-3', { 'min-w-8': backTo }]"
    >
      <slot name="navigation" />
      <!--
        普通点击在 RouterLink 处理前后退，保留链接的中键打开与复制。
      -->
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

    <!--
      flex-1 min-w-0：把剩余宽度完整交给 actions 容器，DtToolbar 得以按实测宽度
      精确收纳低优项；右侧外壳辅助控件聚为紧凑一组，与页面操作区用细竖线隔开。
    -->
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
        <!-- 换肤是外壳常驻功能，不走 actions 槽——那个槽归页面自己 -->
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

// 当页面提供了 actions 工具条时，限制标题区最大宽度，避免超长名称在低分辨率下挤压
// flex-1 的工具条导致按钮过早折叠；标题完整文本由 h1[title] 悬停展示。
.topbar-header:has(.topbar-actions > *) .topbar-title {
  max-width: clamp(10rem, 26vw, 28rem);
}

// 时钟贴在顶栏最右，读数一变宽左邻的换肤钮与 actions 槽就跟着位移。DtDigits 已把每个
// 数字锁进 1ch，这里再按最宽读数留一只固定盒子：冒号与字距不锁宽，且换语言环境后
// 位数未必还是 8，留出富余比正好卡住稳。
.topbar-clock {
  display: inline-block;
  min-width: 9ch;
  text-align: center;
}

// 横向扫光。keyframes 定义在全局 animations.scss 里：scoped 会给块内 keyframes
// 改名加 hash，与别处复用的同名动画对不上。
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
