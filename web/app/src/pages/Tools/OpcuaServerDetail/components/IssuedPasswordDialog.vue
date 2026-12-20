<script setup lang="ts">
/** @fileoverview 展示新签发的一次性明文口令并提供复制入口。 */
import { DtButton, DtIcon, DtModal, DtNotice, useToast } from '@dt/ui'

import { copyText } from '@/utils/clipboard'

const props = defineProps<{
  /** 非空时弹出弹窗，包含用户名与明文口令。 */
  issued: { username: string; password: string } | null
}>()
const emit = defineEmits<{ close: [] }>()

const toast = useToast()

/** 复制当前签发的明文口令并提示结果。 */
async function copy(): Promise<void> {
  const issued = props.issued
  if (issued === null) return
  const ok = await copyText(issued.password)
  if (ok) toast.success('口令已复制')
  else toast.error('复制失败，请手动选中并复制口令。')
}
</script>

<template>
  <DtModal
    :model-value="issued !== null"
    title="口令仅显示一次"
    :close-on-backdrop="false"
    :dirty="true"
    @update:model-value="emit('close')"
  >
    <DtNotice intent="warning" icon="alert-triangle">
      请在关闭窗口前复制并妥善保存口令。关闭后无法再次查看明文，遗失后需删除并重新创建凭据。
    </DtNotice>
    <div v-if="issued" class="mt-3 flex flex-col gap-2 text-xs">
      <div>
        <span class="text-text-disabled">用户名</span>
        <p class="m-0 font-mono">{{ issued.username }}</p>
      </div>
      <div>
        <span class="text-text-disabled">口令</span>
        <div class="flex items-center gap-2">
          <p class="m-0 break-all font-mono text-base">
            {{ issued.password }}
          </p>
          <DtButton
            size="sm"
            variant="outline"
            aria-label="复制口令"
            @click="copy"
          >
            <DtIcon name="copy" :size="12" />
            复制
          </DtButton>
        </div>
      </div>
    </div>
    <template #footer>
      <DtButton @click="emit('close')">我已保存口令</DtButton>
    </template>
  </DtModal>
</template>
