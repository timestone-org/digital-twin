<script setup lang="ts">
/** @fileoverview 助手输入区组件，集成草稿编辑、附件管理、模型选择与发送/停止控制。 */
import { computed, ref, watch } from 'vue'
import type { AssistantModelProfile } from '@dt/contracts'
import { DtButton, DtFilePicker, DtIcon, DtNotice, DtTextarea } from '@dt/ui'

import { parseAttachment } from '@/api/assistant'
import AiAttachmentChip from '@/components/ai/AiAttachmentChip.vue'
import AiInputBox from '@/components/ai/AiInputBox.vue'
import AiModelPicker from '@/components/ai/AiModelPicker.vue'
import type { ComposeState, ModelChoice } from '@/composables/useAiPanel'
import { useKeyedObjectRows } from '@/composables/useKeyedObjectRows'
import {
  acceptOf,
  imagesOf,
  looksLikeImage,
  toBase64,
  toPending,
  toPendingImage,
  withAttachments,
} from '@/features/ai/attachment'
import { composeKeyOf } from '@/features/ai/composeKeys'

const props = defineProps<{
  /** 草稿与待发附件状态。 */
  compose: ComposeState
  /** 是否正在执行回合。 */
  running: boolean
  isPickingModel?: boolean | undefined
  isModelUnconfirmed?: boolean | undefined
  /** 是否正在等待用户回答提问卡片。 */
  asking?: boolean | undefined
  /** 输入框上方的提示文案。 */
  hint?: string | undefined
  /** 空草稿时按方向键上可召回的上一条消息。 */
  lastSaid?: string | null | undefined
  /** 可选模型列表。 */
  models?: readonly AssistantModelProfile[] | undefined
  /** 当前会话选中的模型配置。 */
  choice?: ModelChoice | undefined
  /** 允许上传的附件后缀列表。 */
  attachmentSuffixes?: readonly string[] | undefined
}>()

const emit = defineEmits<{
  send: [text: string, images: string[]]
  stop: []
  pick: [value: ModelChoice]
  'verify-model': []
}>()

const canSend = computed(
  () =>
    !props.running &&
    !props.isPickingModel &&
    !props.isModelUnconfirmed &&
    props.asking !== true &&
    (props.compose.draft.value.trim() !== '' ||
      props.compose.attachments.value.length > 0),
)

const accept = computed(() => acceptOf(props.attachmentSuffixes ?? []))

/** 发送当前草稿与待发附件并清空输入区。 */
function send(): void {
  if (!canSend.value) return
  const pending = props.compose.attachments.value
  const text = withAttachments(props.compose.draft.value, pending)
  const images = imagesOf(pending)
  props.compose.setDraft('')
  props.compose.setAttachments([])
  emit('send', text, images)
}

/**
 * 切换当前会话使用的模型配置。
 * @param value 目标模型选择
 */
function pickModel(value: ModelChoice): void {
  if (props.running || props.asking || props.isPickingModel) return
  emit('pick', value)
}

/**
 * 处理输入框快捷按键，支持发送与召回上一条消息。
 * @param event 键盘事件
 */
function onKeydown(event: KeyboardEvent): void {
  const action = composeKeyOf(event, props.compose.draft.value.trim() !== '')
  if (action === 'send') {
    event.preventDefault()
    send()
    return
  }
  if (action === 'recall' && typeof props.lastSaid === 'string') {
    event.preventDefault()
    props.compose.setDraft(props.lastSaid)
  }
}

const attaching = ref(false)
const attachError = ref('')
const attachments = useKeyedObjectRows(() => props.compose.attachments.value)
const previewKey = ref<symbol | null>(null)
watch(attachments.rows, (rows) => {
  if (!rows.some((row) => row.key === previewKey.value)) {
    previewKey.value = null
  }
})

/**
 * 读取所选文件并加入待发附件列表。
 * @param files 用户选择的文件列表
 */
async function attach(files: File[]): Promise<void> {
  const file = files[0]
  if (file === undefined) return
  attaching.value = true
  attachError.value = ''
  try {
    const base64 = await toBase64(file)
    const one = looksLikeImage(file.name)
      ? toPendingImage(file, base64)
      : toPending(file.name, await parseAttachment(file.name, base64))
    props.compose.setAttachments([...props.compose.attachments.value, one])
  } catch (error) {
    attachError.value = error instanceof Error ? error.message : '文件读取失败'
  } finally {
    attaching.value = false
  }
}

/**
 * 按索引移除指定的待发附件。
 * @param at 待移除附件的索引
 */
function removeAt(at: number): void {
  attachments.removeKey(at)
  props.compose.setAttachments(
    props.compose.attachments.value.filter((_, index) => index !== at),
  )
  previewKey.value = null
}

const box = ref<{ textareaEl: HTMLTextAreaElement | null } | null>(null)

/** 将焦点移至输入文本框。 */
function focusInput(): void {
  box.value?.textareaEl?.focus()
}

defineExpose({ focusInput })
</script>

<template>
  <form class="ai-compose" @submit.prevent="send">
    <p v-if="hint" class="ai-compose__hint">
      <DtIcon name="shield-check" :size="12" class="ai-compose__hint-icon" />
      <span>{{ hint }}</span>
    </p>
    <p
      v-if="isPickingModel"
      class="ai-compose__hint ai-compose__hint--status"
      role="status"
    >
      正在确认模型，草稿已保留
    </p>
    <DtNotice v-if="isModelUnconfirmed" intent="warning">
      当前模型尚未确认，已暂停发送。草稿已保留，请重新核验或选择模型。
      <DtButton
        size="sm"
        variant="ghost"
        :disabled="isPickingModel || running"
        @click="emit('verify-model')"
        >重新核验模型</DtButton
      >
    </DtNotice>

    <DtNotice v-if="attachError" intent="danger">{{ attachError }}</DtNotice>

    <AiInputBox
      :running="running"
      :can-send="canSend"
      @send="send"
      @stop="emit('stop')"
    >
      <template v-if="compose.attachments.value.length > 0" #files>
        <AiAttachmentChip
          v-for="({ item, key }, index) in attachments.rows.value"
          :key="key"
          :attachment="item"
          :expanded="previewKey === key"
          @toggle="previewKey = previewKey === key ? null : key"
          @remove="removeAt(index)"
        />
      </template>

      <DtTextarea
        ref="box"
        :model-value="compose.draft.value"
        :rows="2"
        autosize
        :disabled="asking === true"
        :placeholder="
          asking === true ? '请先回答当前问题…' : '请输入问题或操作需求…'
        "
        aria-label="对助手说"
        @update:model-value="compose.setDraft"
        @keydown="onKeydown"
      />

      <template #tools>
        <DtFilePicker
          :accept="accept"
          :disabled="attaching"
          @select="(files) => void attach(files)"
        >
          <template #default="{ open }">
            <DtButton
              variant="ghost"
              intent="neutral"
              size="sm"
              icon="paperclip"
              :loading="attaching"
              aria-label="附一份参考文件"
              title="添加文件或图片。表格将转换为竖线分隔的文本，图片仅用于本轮对话。"
              @click="open"
            />
          </template>
        </DtFilePicker>

        <AiModelPicker
          v-if="models !== undefined && choice !== undefined"
          :models="models"
          :choice="choice"
          :disabled="running || asking === true || isPickingModel === true"
          @pick="pickModel"
        />
      </template>
    </AiInputBox>
  </form>
</template>

<style scoped lang="scss">
.ai-compose {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.4375rem;
  padding: 0.5625rem 0.75rem 0.75rem;
  background: rgba(var(--neutral-fg-rgb), 0.025);
}

.ai-compose::before {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 1px;
  background: var(--ai-edge);
}

.ai-compose__hint {
  display: flex;
  align-items: flex-start;
  gap: 0.375rem;
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  line-height: 1.5;
}

.ai-compose__hint-icon {
  flex: none;
  margin-top: 0.1875rem;
  color: var(--accent-on-surface);
}

.ai-compose__hint--status {
  color: var(--accent-on-surface);
}
</style>
