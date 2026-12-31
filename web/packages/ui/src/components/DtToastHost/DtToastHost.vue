<script setup lang="ts">
/**
 * @fileoverview 全局消息通知宿主组件，负责渲染、关闭提示消息并避让弹窗与底部固定区域。
 */
import type { DtIntent } from '@dt/contracts'
import DtButton from '../DtButton/DtButton.vue'
import DtIcon from '../DtIcon/DtIcon.vue'
import { useToast } from '../../composables/useToast'
import { INTENT_COLORS } from '../../shared/intentColors'

const { toasts, dismiss } = useToast()

// 各消息意图对应的图标名称
const ICONS: Record<DtIntent, string> = {
  primary: 'activity',
  info: 'activity',
  success: 'check',
  warning: 'alert-triangle',
  danger: 'alert-circle',
  neutral: 'activity',
}
</script>

<template>
  <Teleport to="body">
    <div class="dt-toasts" role="status" aria-live="polite" aria-atomic="false">
      <TransitionGroup name="dt-toast">
        <div
          v-for="toast in toasts"
          :key="toast.id"
          class="dt-toast"
          :style="{
            '--_t-rgb': INTENT_COLORS[toast.intent].tintRgb,
            '--_foreground': INTENT_COLORS[toast.intent].foreground,
          }"
          :role="
            toast.intent === 'danger' || toast.intent === 'warning'
              ? 'alert'
              : undefined
          "
        >
          <span class="dt-toast__badge">
            <DtIcon :name="ICONS[toast.intent]" :size="15" />
          </span>
          <div class="dt-toast__body">
            <p v-if="toast.title" class="dt-toast__title">{{ toast.title }}</p>
            <p class="dt-toast__text">{{ toast.message }}</p>
          </div>
          <DtButton
            variant="ghost"
            intent="neutral"
            size="sm"
            icon="close"
            aria-label="关闭消息"
            @click="dismiss(toast.id)"
          />
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-toasts {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: var(--z-toast);
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 22rem;
  max-width: calc(100vw - 40px);
  pointer-events: none;
}

body:has(.dt-modal:not([style*='display: none'])),
body:has([data-dt-toast-avoid='bottom']:not([style*='display: none'])) {
  .dt-toasts {
    top: 20px;
    bottom: auto;
  }
}

.dt-toast {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  pointer-events: auto;
  background: var(--surface-overlay);
  border: 1px solid rgba(var(--_t-rgb), 0.4);
  border-radius: var(--card-radius);
  box-shadow: 0 12px 36px -16px rgba(var(--_t-rgb), 0.6);
  backdrop-filter: blur(6px);

  &__badge {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    color: var(--_foreground);
    background: rgba(var(--_t-rgb), 0.14);
  }

  &__body {
    flex: 1;
    min-width: 0;
  }

  &__title {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-primary);
  }

  &__text {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
}

.dt-toast-enter-active,
.dt-toast-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.dt-toast-enter-from,
.dt-toast-leave-to {
  opacity: 0;
  transform: translateX(12px);
}

.dt-toast-move {
  transition: transform 0.2s ease;
}

@include ctl.reduced-motion {
  .dt-toast-enter-active,
  .dt-toast-leave-active,
  .dt-toast-move {
    transition: none;
  }
}
</style>
