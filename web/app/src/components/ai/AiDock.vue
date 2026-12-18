<script setup lang="ts">
/**
 * @fileoverview 助手入口与展开面板，外加 ⌘I 开合。
 * 在 AppShell 内挂载时，入口自动收进顶栏右上角宿主，面板自顶栏右下方展开，
 * 避免遮挡检查器、分页器或溢出视口边界。
 *
 * ⚠ 三道闸串起来才决定它出不出现：没装前端适配（`installAiAssistant` 没调）、
 * 这套部署没有启用 AI 助手、这个账号没有 `assistant:use`——任一条成立
 * 都是干净地不出现，而不是出现一个点了报错的按钮。
 *
 * ⚠ window 监听用 AbortController 持有并在卸载时 abort：挂它的页面是会被
 * 切走的路由，留下的监听会在别的页面上继续吞掉 ⌘I。
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { PERMISSION_CODES } from '@dt/contracts'

import AiAssistantPanel from '@/components/ai/AiAssistantPanel.vue'
import AiCoreIcon from '@/components/ai/AiCoreIcon.vue'
import { useTopbarAssistant } from '@/components/layout/topbarAssistant'
import PermGuard from '@/components/PermGuard.vue'
import type { AiPanel } from '@/composables/useAiPanel'
import { resolveAiMood } from '@/features/ai/aiMood'
import { isAssistantToggle, modLabelOf } from '@/features/ai/composeKeys'
import { useWorkspacePage } from '@/features/workspace/context'

const props = defineProps<{
  ai: AiPanel
  /** 给人看的页面名，进提示词。 */
  surfaceLabel: string
  /** 摆在输入框上方的一句提醒，各页面自己给。 */
  hint: string
  /** 空态里可点的几句开场，各页面按自己的能力给。 */
  starters?: readonly string[] | undefined
}>()

// ⚠ 放大不是装饰：助手的回答里常有表格与代码块，窄栏里只能横向滚
const isWide = ref(false)
const page = useWorkspacePage()
const topbar = useTopbarAssistant()

const topbarHost = computed(() => topbar?.host.value ?? null)
const isDockedInTopbar = computed(() => topbarHost.value !== null)
const isCompactTopbar = computed(() => topbar?.compact.value ?? false)
const isAsking = computed(() => props.ai.chat.isAsking.value)
const isBusy = computed(
  () => props.ai.chat.isRunning.value || props.ai.isPickingModel.value,
)

const dockMood = computed(() =>
  resolveAiMood({
    isAsking: isAsking.value,
    isRunning: props.ai.chat.isRunning.value,
    isPickingModel: props.ai.isPickingModel.value,
    entries: props.ai.chat.entries.value,
  }),
)

const statusCaption = computed(() => {
  if (isAsking.value) return '等待选择'
  if (props.ai.isPickingModel.value) return '确认模型…'
  if (props.ai.chat.isRunning.value) return '处理中…'
  return ''
})

const triggerLabel = computed(() =>
  props.ai.isOpen.value ? '收起 AI 助手' : '打开 AI 助手',
)

const modKey = modLabelOf(navigator.platform)
const triggerTitle = computed(
  () => `${statusCaption.value || 'AI 助手'}（${modKey}I）`,
)

function togglePanel(): void {
  if (props.ai.isOpen.value) props.ai.close()
  else void props.ai.open()
}

/** ⌘I / Ctrl+I 开合。权限闸在 PermGuard，这里只看「这套部署有没有助手」。 */
function onGlobalKey(event: KeyboardEvent): void {
  if (page?.active.value === false) return
  if (!isAssistantToggle(event) || !props.ai.isAvailable.value) return
  event.preventDefault()
  togglePanel()
}

let listeners: AbortController | null = null

onMounted(() => {
  listeners = new AbortController()
  window.addEventListener('keydown', onGlobalKey, {
    signal: listeners.signal,
  })
})

onUnmounted(() => {
  listeners?.abort()
  listeners = null
})
</script>

<template>
  <PermGuard :codes="[PERMISSION_CODES.assistantUse]">
    <template v-if="ai.isAvailable.value">
      <Teleport :disabled="!isDockedInTopbar" :to="topbarHost ?? 'body'">
        <button
          type="button"
          class="ai-dock__call"
          :class="{
            'is-topbar': isDockedInTopbar,
            'is-standalone': !isDockedInTopbar,
            'has-caption': Boolean(statusCaption),
            'is-open': ai.isOpen.value,
            'is-asking': isAsking,
            'is-busy': isBusy,
          }"
          :aria-label="triggerLabel"
          :aria-expanded="ai.isOpen.value"
          :title="triggerTitle"
          @click="togglePanel"
        >
          <span class="ai-dock__orb" aria-hidden="true">
            <AiCoreIcon :size="22" :mood="dockMood" />
          </span>
          <span
            v-if="statusCaption"
            class="ai-dock__title"
            aria-hidden="true"
            >{{ statusCaption }}</span
          >
        </button>
      </Teleport>

      <div
        v-if="ai.isOpen.value"
        class="ai-dock"
        :class="{
          'is-compact': isCompactTopbar,
          'is-asking': isAsking,
          'is-busy': isBusy,
        }"
      >
        <div class="ai-dock__panel" :class="{ 'is-wide': isWide }">
          <AiAssistantPanel
            :chat="ai.chat"
            :compose="ai.compose"
            :surface-label="surfaceLabel"
            :hint="hint"
            :starters="starters"
            :is-wide="isWide"
            :models="ai.models.value"
            :choice="ai.choice.value"
            :model-selection="{
              isPicking: ai.isPickingModel.value,
              isUnconfirmed: ai.isModelUnconfirmed.value,
            }"
            :attachment-suffixes="ai.attachmentSuffixes.value"
            @pick="(value) => void ai.pickModel(value)"
            @verify-model="() => void ai.verifyModel()"
            @toggle-wide="isWide = !isWide"
            @close="ai.close"
          />
        </div>
      </div>
    </template>
  </PermGuard>
</template>

<style scoped lang="scss">
.ai-dock {
  position: fixed;
  top: 4.5rem;
  right: 1rem;
  z-index: var(--z-assistant);
}

.ai-dock.is-compact {
  top: 3.75rem;
}

/* 顶栏紧凑入口：与顶栏控件同高（32px），默认仅图标，运行或待选时展开状态文案。 */
.ai-dock__call {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  width: var(--ctl-h-sm);
  height: var(--ctl-h-sm);
  padding: 0;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.32);
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  color: var(--text-title);
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}

/* 脱离 AppShell 单独挂载时仍固定在右上角可视区内，绝不超出视口边界。 */
.ai-dock__call.is-standalone {
  position: fixed;
  top: 1rem;
  right: 1rem;
  z-index: var(--z-assistant);
  background: var(--surface-overlay);
  backdrop-filter: blur(16px) saturate(140%);
  box-shadow: var(--fx-shadow-menu);
}

.ai-dock__call.has-caption {
  width: auto;
  padding: 0 0.625rem 0 0.375rem;
}

.ai-dock__call:hover {
  border-color: rgba(var(--accent-primary-rgb), 0.6);
  background: rgba(var(--accent-primary-rgb), 0.12);
}

.ai-dock__call.is-open {
  border-color: var(--accent-primary);
  background: rgba(var(--accent-primary-rgb), 0.16);
  box-shadow: 0 0 0 2px rgba(var(--accent-primary-rgb), 0.16);
}

.ai-dock__call.is-asking {
  border-color: rgba(var(--state-warning-rgb), 0.68);
  box-shadow: 0 0 0 2px rgba(var(--state-warning-rgb), 0.18);
}

.ai-dock__call.is-busy:not(.is-asking) {
  border-color: rgba(var(--accent-primary-rgb), 0.6);
  box-shadow: 0 0 0 2px rgba(var(--accent-primary-rgb), 0.14);
}

.ai-dock__call:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}

.ai-dock__orb {
  display: grid;
  place-items: center;
  width: 1.375rem;
  height: 1.375rem;
  flex-shrink: 0;
}

.ai-dock__title {
  font-family: var(--font-display);
  font-size: var(--font-size-compact);
  font-weight: 500;
  letter-spacing: 0.01em;
  color: var(--text-title);
}

.ai-dock__call.is-asking .ai-dock__title {
  color: var(--state-warning-on-surface);
}

.ai-dock__call.is-busy:not(.is-asking) .ai-dock__title {
  color: var(--accent-on-surface);
}

/* 展开面板：自顶栏右下方平滑落出，不遮挡底部操作与分页栏。 */
.ai-dock__panel {
  position: relative;
  width: min(27.5rem, calc(100vw - 2rem));
  height: min(40rem, calc(100vh - 5.5rem));
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  overflow: hidden;
  background:
    radial-gradient(
      110% 36% at 50% 0%,
      rgba(var(--accent-primary-rgb), 0.11),
      rgba(var(--accent-secondary-rgb), 0.04) 48%,
      transparent 76%
    ),
    var(--surface-overlay);
  backdrop-filter: blur(18px) saturate(145%);
  box-shadow:
    var(--fx-shadow-modal),
    inset 0 1px 0 var(--fx-sheen),
    0 0 0 1px rgba(var(--accent-primary-rgb), 0.1);
  animation: ai-dock-in var(--motion-enter) var(--motion-ease-enter);
  transform-origin: top right;
  transition:
    width 0.22s var(--motion-ease-enter),
    height 0.22s var(--motion-ease-enter);
}

@supports not (backdrop-filter: blur(1px)) {
  .ai-dock__panel {
    background: var(--surface-base);
  }
}

.ai-dock__panel.is-wide {
  width: min(48rem, calc(100vw - 2rem));
  height: min(48rem, calc(100vh - 5.5rem));
}

@media (prefers-reduced-motion: reduce) {
  .ai-dock__call,
  .ai-dock__panel {
    transition: none;
  }

  .ai-dock__panel {
    animation: none;
  }
}
</style>
