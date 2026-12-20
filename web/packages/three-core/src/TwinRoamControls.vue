<script setup lang="ts">
/** @fileoverview 运行态漫游播放控制组件，提供上一段、播放暂停与下一段操作。 */
import { DtButton } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{ playing: boolean; inline?: boolean }>()

const emit = defineEmits<{ toggle: []; next: []; prev: [] }>()

const toggleLabel = computed(() => (props.playing ? '暂停漫游' : '播放漫游'))
</script>

<template>
  <div
    class="twin-roam"
    :class="{ 'twin-roam--inline': inline }"
    data-test="twin-roam-controls"
    role="group"
    aria-label="漫游控制"
  >
    <DtButton
      variant="ghost"
      size="sm"
      icon="chevron-left"
      aria-label="上一段漫游"
      @click="emit('prev')"
    />
    <DtButton
      class="twin-roam__play"
      variant="soft"
      size="sm"
      :icon="playing ? 'pause' : 'play'"
      @click="emit('toggle')"
    >
      {{ toggleLabel }}
    </DtButton>
    <DtButton
      variant="ghost"
      size="sm"
      icon="chevron-right"
      aria-label="下一段漫游"
      @click="emit('next')"
    />
  </div>
</template>

<style scoped lang="scss">
.twin-roam {
  position: absolute;
  bottom: 12px;
  left: 50%;
  display: flex;
  gap: 4px;
  align-items: center;
  padding: 4px;
  background: var(--surface-sunken);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-pill);
  transform: translateX(-50%);
}

.twin-roam--inline {
  position: static;
  flex: none;
  padding: 0;
  background: transparent;
  border: 0;
  transform: none;

  .twin-roam__play {
    min-width: 104px;
  }
}
</style>
