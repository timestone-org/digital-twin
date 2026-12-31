<script setup lang="ts">
/** @fileoverview 全局二次确认宿主组件，按是否提供锚点渲染气泡或弹窗。 */
import { computed } from 'vue'
import DtButton from '../DtButton/DtButton.vue'
import DtModal from '../DtModal/DtModal.vue'
import DtConfirmBubble from './DtConfirmBubble.vue'
import { useConfirm } from '../../composables/useConfirm'

const { pending, anchor, resolve } = useConfirm()

const open = computed(() => pending.value !== null)
</script>

<template>
  <DtConfirmBubble
    v-if="pending && anchor"
    :key="pending.id"
    :request="pending"
    :anchor="anchor"
    @confirm="resolve(true)"
    @cancel="resolve(false)"
  />
  <DtModal
    v-else
    :model-value="open"
    :title="pending?.title ?? '请确认'"
    width="26rem"
    layer="confirm"
    @update:model-value="resolve(false)"
  >
    <p class="dt-confirm__message">{{ pending?.message }}</p>

    <template #footer>
      <DtButton variant="ghost" intent="neutral" @click="resolve(false)">
        {{ pending?.cancelText ?? '取消' }}
      </DtButton>
      <DtButton
        :intent="pending?.danger === true ? 'danger' : 'primary'"
        @click="resolve(true)"
      >
        {{ pending?.confirmText ?? '确定' }}
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-confirm__message {
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-secondary);
}
</style>
