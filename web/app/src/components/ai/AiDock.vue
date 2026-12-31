<script setup lang="ts">
/** @fileoverview 助手入口与展开面板组件，提供 ⌘I/Ctrl+I 开合与宽窄切换；未适配、未启用或无权限时隐藏。 */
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
  /** 面向用户的页面名称。 */
  surfaceLabel: string
  /** 展示在输入框上方的页面提示语。 */
  hint: string
  /** 空态中可点击的开场建议文案。 */
  starters?: readonly string[] | undefined
}>()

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

/** 切换助手面板的展开与收起状态。 */
function togglePanel(): void {
  if (props.ai.isOpen.value) props.ai.close()
  else void props.ai.open()
}

/**
 * 响应全局快捷键以开合助手面板。
 * @param event 键盘事件
 */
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
