<script setup lang="ts">
/**
 * @fileoverview 助手在页面右下角的悬浮入口与展开面板，外加 ⌘I 开合。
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
const isPeeking = computed(
  () =>
    !props.ai.isOpen.value &&
    !props.ai.chat.isRunning.value &&
    !props.ai.isPickingModel.value &&
    !props.ai.chat.isAsking.value,
)

const dockMood = computed(() =>
  resolveAiMood({
    isAsking: props.ai.chat.isAsking.value,
    isRunning: props.ai.chat.isRunning.value,
    isPickingModel: props.ai.isPickingModel.value,
    entries: props.ai.chat.entries.value,
  }),
)

const dockCaption = computed(() => {
  if (props.ai.chat.isAsking.value) return '等待选择'
  if (props.ai.isPickingModel.value) return '确认模型…'
  if (props.ai.chat.isRunning.value) return '处理中…'
  return 'AI 助手'
})

const modKey = modLabelOf(navigator.platform)

/** ⌘I / Ctrl+I 开合。权限闸在 PermGuard，这里只看「这套部署有没有助手」。 */
function onGlobalKey(event: KeyboardEvent): void {
  if (page?.active.value === false) return
  if (!isAssistantToggle(event) || !props.ai.isAvailable.value) return
  event.preventDefault()
  if (props.ai.isOpen.value) props.ai.close()
  else void props.ai.open()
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
    <div
      v-if="ai.isAvailable.value"
      class="ai-dock"
      :class="{
        'is-peeking': isPeeking,
        'is-asking': ai.chat.isAsking.value,
        'is-busy': ai.chat.isRunning.value || ai.isPickingModel.value,
      }"
    >
      <button
        v-if="!ai.isOpen.value"
        type="button"
        class="ai-dock__call"
        aria-label="打开 AI 助手"
        :title="`AI 助手（${modKey}I）`"
        @click="() => void ai.open()"
      >
        <span class="ai-dock__orb" aria-hidden="true">
          <AiCoreIcon :size="36" :mood="dockMood" />
        </span>
        <span class="ai-dock__label" aria-hidden="true">
          <span class="ai-dock__title">{{ dockCaption }}</span>
          <kbd v-if="isPeeking" class="ai-dock__kbd">{{ modKey }}I</kbd>
        </span>
      </button>
      <div v-else class="ai-dock__panel" :class="{ 'is-wide': isWide }">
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
  </PermGuard>
</template>

<style scoped lang="scss">
.ai-dock {
  position: fixed;
  right: 1rem;
  bottom: max(1rem, env(safe-area-inset-bottom, 0px));
  z-index: var(--z-assistant);
  transition: transform 0.24s var(--motion-ease-enter);
}

/* 收起态贴边保留 54px，完整露出左端圆形核心图标，文字与快捷键折入屏幕外。 */
.ai-dock.is-peeking {
  right: 0;
  transform: translateX(calc(100% - 54px));
}

.ai-dock.is-peeking:focus-within {
  transform: translateX(0);
}

/* 悬浮磁吸胶囊：毛玻璃底 + 顶沿高光 + 轻强调描边，在深浅画布上都清晰通透 */
.ai-dock__call {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 0.625rem;
  height: 3.25rem;
  padding: 0.375rem 0.9375rem 0.375rem 0.5rem;
  border: 1px solid rgba(var(--accent-primary-rgb), 0.32);
  border-radius: var(--radius-pill);
  background: var(--surface-overlay);
  backdrop-filter: blur(16px) saturate(140%);
  color: var(--text-title);
  font: inherit;
  cursor: pointer;
  box-shadow:
    var(--fx-shadow-menu),
    inset 0 1px 0 var(--fx-sheen),
    0 8px 24px -10px rgba(var(--accent-primary-rgb), 0.42);
  transition:
    transform 0.18s var(--motion-ease-enter),
    border-color 0.18s ease,
    box-shadow 0.18s ease;
}

.ai-dock.is-peeking .ai-dock__call {
  border-right: none;
  border-radius: var(--radius-pill) 0 0 var(--radius-pill);
  padding-right: 0.875rem;
}

.ai-dock.is-asking .ai-dock__call {
  border-color: rgba(var(--state-warning-rgb), 0.65);
  box-shadow:
    var(--fx-shadow-menu),
    0 0 0 3px rgba(var(--state-warning-rgb), 0.16),
    inset 0 1px 0 var(--fx-sheen);
}

.ai-dock.is-busy:not(.is-asking) .ai-dock__call {
  border-color: rgba(var(--accent-primary-rgb), 0.55);
  box-shadow:
    var(--fx-shadow-menu),
    0 0 0 3px rgba(var(--accent-primary-rgb), 0.14),
    inset 0 1px 0 var(--fx-sheen);
}

@supports not (backdrop-filter: blur(1px)) {
  .ai-dock__call {
    background: var(--surface-base);
  }
}

/* 背后呼吸光晕，跟随主题强调色走。⚠ pointer-events: none 防盖住底层点击。 */
.ai-dock__call::before {
  content: '';
  position: absolute;
  inset: -14%;
  z-index: -1;
  border-radius: var(--radius-pill);
  background: radial-gradient(
    ellipse at 28% 50%,
    rgba(var(--accent-primary-rgb), 0.36),
    rgba(var(--accent-secondary-rgb), 0.1) 56%,
    transparent 74%
  );
  pointer-events: none;
  animation: ai-dock-halo 3.4s ease-in-out infinite;
}

.ai-dock.is-asking .ai-dock__call::before {
  background: radial-gradient(
    ellipse at 32% 50%,
    rgba(var(--state-warning-rgb), 0.42),
    rgba(var(--state-warning-rgb), 0.1) 56%,
    transparent 74%
  );
}

.ai-dock.is-peeking:not(:focus-within) .ai-dock__call::before {
  inset: -6%;
  opacity: 0.25;
  animation: none;
}

.ai-dock__orb {
  display: grid;
  place-items: center;
  width: 2.375rem;
  height: 2.375rem;
  flex-shrink: 0;
}

.ai-dock__label {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  white-space: nowrap;
}

.ai-dock__title {
  font-family: var(--font-display);
  font-size: var(--font-size-compact);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-title);
}

.ai-dock.is-asking .ai-dock__title {
  color: var(--state-warning-on-surface);
}

.ai-dock.is-busy:not(.is-asking) .ai-dock__title {
  color: var(--accent-on-surface);
}

.ai-dock__kbd {
  display: inline-flex;
  align-items: center;
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  line-height: 1.4;
}

@media (hover: hover) {
  .ai-dock.is-peeking:hover {
    transform: translateX(0);
  }

  .ai-dock.is-peeking:hover .ai-dock__call::before {
    inset: -14%;
    animation: ai-dock-halo 3.4s ease-in-out infinite;
  }

  .ai-dock:hover .ai-dock__call {
    transform: translateY(-2px);
    border-color: rgba(var(--accent-primary-rgb), 0.55);
  }
}

.ai-dock__call:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}

/* 展开面板：顶部方向性极光微晕 + 驾驶舱毛玻璃 + 细微内高光 */
.ai-dock__panel {
  position: relative;
  width: min(27.5rem, calc(100vw - 2rem));
  height: min(40rem, calc(100vh - 5rem));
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
  transform-origin: bottom right;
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
  height: min(48rem, calc(100vh - 5rem));
}

@media (prefers-reduced-motion: reduce) {
  .ai-dock,
  .ai-dock__call,
  .ai-dock__panel {
    transition: none;
  }

  .ai-dock:hover .ai-dock__call {
    transform: none;
  }

  .ai-dock__call::before,
  .ai-dock.is-peeking:hover .ai-dock__call::before {
    animation: none;
  }

  .ai-dock__panel {
    animation: none;
  }
}
</style>
