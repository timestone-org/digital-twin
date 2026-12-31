<script setup lang="ts">
/** @fileoverview 将已保存的设计发布成不可变模板版本。 */
import {
  DtButton,
  DtInput,
  DtModal,
  DtNotice,
  DtTextarea,
  useToast,
} from '@dt/ui'
import { onBeforeUnmount, ref, watch } from 'vue'
import { publishTemplate } from '@/api/modelingTemplates'
import { useFormDirty } from '@/composables/useFormDirty'
import { describeModelingError } from '../scripts/instancePresentation'
const props = defineProps<{ pipeline: { id: string; name: string } | null }>()
const emit = defineEmits<{ close: [] }>()
const name = ref('')
const description = ref('')
const busy = ref(false)
const error = ref('')
const { isDirty, markClean } = useFormDirty([name, description])
let isDisposed = false
onBeforeUnmount(() => {
  isDisposed = true
})
const toast = useToast()
watch(
  () => props.pipeline,
  (pipeline) => {
    name.value = pipeline?.name ?? ''
    description.value = ''
    error.value = ''
    markClean()
  },
  { immediate: true },
)
/** 将当前工作流保存为新的不可变模板版本。 */
async function publish(): Promise<void> {
  if (!props.pipeline || busy.value || !name.value.trim()) return
  const targetId = props.pipeline.id
  /** 判断弹窗是否仍对应本次发布目标且未卸载。 */
  const isCurrent = () => !isDisposed && props.pipeline?.id === targetId
  busy.value = true
  error.value = ''
  try {
    const result = await publishTemplate({
      pipeline_id: props.pipeline.id,
      name: name.value,
      description: description.value.trim() || null,
    })
    if (!isCurrent()) return
    toast.success(
      `模板 ${result.name} v${result.version} 已保存，可在新建工作流时选择使用`,
    )
    emit('close')
  } catch (caught) {
    if (isCurrent()) error.value = describeModelingError(caught)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <DtModal
    :model-value="pipeline !== null"
    title="保存工作流模板"
    width="46rem"
    :dirty="isDirty"
    :prevent-close="busy"
    @update:model-value="emit('close')"
  >
    <div class="flex flex-col gap-4">
      <DtNotice intent="info">
        将已保存的算子与连线快照保存为固定版本的建模模板。每次保存形成新模板版本，已有工作流保留创建时的版本。
      </DtNotice>

      <DtInput v-model="name" label="模板名称" :maxlength="128" required />

      <DtTextarea
        v-model="description"
        label="模板用途"
        placeholder="说明适用对象、输入数据要求与输出含义"
        :rows="4"
        :maxlength="512"
      />

      <DtNotice v-if="error" intent="danger">
        {{ error }}
      </DtNotice>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="emit('close')"
      >
        取消
      </DtButton>

      <DtButton
        :disabled="!name.trim()"
        :loading="busy"
        @click="void publish()"
      >
        {{ busy ? '保存中…' : '保存模板' }}
      </DtButton>
    </template>
  </DtModal>
</template>
