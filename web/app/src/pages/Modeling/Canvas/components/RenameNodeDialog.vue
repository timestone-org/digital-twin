<script setup lang="ts">
/** @fileoverview 重命名工作流节点显示名的弹窗。 */
import { DtButton, DtInput, DtModal } from '@dt/ui'
import { ref, watch } from 'vue'

const props = defineProps<{
  alias: string | null
}>()

const emit = defineEmits<{ apply: [alias: string]; close: [] }>()

const draft = ref('')

watch(
  () => props.alias,
  (alias) => {
    if (alias !== null) draft.value = alias
  },
)

/** 提交去除首尾空白后的节点显示名。 */
function apply(): void {
  emit('apply', draft.value.trim())
}
</script>

<template>
  <DtModal
    :model-value="props.alias !== null"
    title="重命名工作流节点"
    description="留空时使用算子默认名称。"
    width="22rem"
    @update:model-value="emit('close')"
  >
    <DtInput
      v-model="draft"
      label="显示名"
      placeholder="例如：剔除异常行"
      @enter="apply"
    />
    <template #footer>
      <DtButton variant="ghost" intent="neutral" @click="emit('close')"
        >取消</DtButton
      >
      <DtButton @click="apply">重命名</DtButton>
    </template>
  </DtModal>
</template>
