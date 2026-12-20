<script setup lang="ts">
/**
 * @fileoverview 角色权限码选择区域，展示已选数量并提供目录加载与清空操作。
 */
import { onMounted } from 'vue'
import { DtButton, DtNotice, DtSpinner } from '@dt/ui'

import PermissionCodePicker from '@/features/permissions/PermissionCodePicker.vue'
import { usePermissionCatalog } from '@/features/permissions/usePermissionCatalog'

const props = defineProps<{ modelValue: ReadonlySet<string> }>()

const emit = defineEmits<{
  'update:modelValue': [value: Set<string>]
}>()

const catalog = usePermissionCatalog()

onMounted(() => {
  void catalog.ensure()
})

/** 清空当前已选的全部权限码。 */
function clearAll(): void {
  emit('update:modelValue', new Set())
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-baseline justify-between gap-2">
      <span class="text-2xs text-text-disabled">
        已选 {{ props.modelValue.size }} 项
      </span>
      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        :disabled="!catalog.ready.value || props.modelValue.size === 0"
        @click="clearAll"
      >
        全不选
      </DtButton>
    </div>

    <DtNotice v-if="catalog.error.value" intent="danger">
      {{ catalog.error.value }}
    </DtNotice>
    <DtSpinner v-else-if="!catalog.ready.value" label="读取权限目录" />
    <div v-else class="max-h-[18rem] overflow-y-auto">
      <PermissionCodePicker
        :model-value="props.modelValue"
        :groups="catalog.groups.value"
        @update:model-value="emit('update:modelValue', $event)"
      />
    </div>
  </div>
</template>
