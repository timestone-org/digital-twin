<script setup lang="ts">
/** @fileoverview 自定义卡片编辑器的预览舞台，用于按当前配置与尺寸实时预览卡片效果并切换预览底色。 */
import {
  ModuleRenderer,
  provideRuntimeData,
  type GetModuleManifest,
} from '@dt/runtime'
import { DtSegmented } from '@dt/ui'
import { computed } from 'vue'

import { previewBindings } from '@/features/dashboard/previewBindings'
import { createBindingReader } from '@/runtime/bindingReader'

import {
  useSubEditorAppearance,
  type SubEditorAppearance,
} from '@/features/dashboard/useSubEditorAppearance'

const props = defineProps<{
  dashboard?: SubEditorAppearance | null | undefined
  moduleType: string
  config: Record<string, unknown>
  getManifest: GetModuleManifest
  width: number
  height: number
  /** 当前在结构栏选中的数据格下标，未选中格时为 null。 */
  activeCellIndex?: number | null | undefined
}>()

const emit = defineEmits<{ selectCell: [index: number] }>()

const { stage, cardChrome } = useSubEditorAppearance(() => props.dashboard)

const backdrop = defineModel<string>('backdrop', { default: 'screen' })

// 预览底色选项
const BACKDROPS = [
  { value: 'screen', label: '大屏底' },
  { value: 'dark', label: '深色' },
  { value: 'light', label: '浅色' },
]

provideRuntimeData({ readBinding: () => createBindingReader(() => undefined) })

const manifest = computed(() => props.getManifest(props.moduleType))

const bindings = computed(() =>
  previewBindings(manifest.value?.bindings ?? [], manifest.value?.preview),
)

const previewConfig = computed<Record<string, unknown>>(() => ({
  ...props.config,
  autoScroll: false,
}))

const boxStyle = computed(() => ({
  width: `${String(props.width)}px`,
  height: `${String(props.height)}px`,
}))

/**
 * 响应预览画布点击，定位被点击的数据格并通知父级选中。
 * @param event 鼠标点击事件
 */
function onStageClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const cell = target.closest<HTMLElement>('[data-cell-index]')
  if (cell === null) return
  const index = Number(cell.dataset.cellIndex)
  if (Number.isInteger(index) && index >= 0) emit('selectCell', index)
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-2">
    <div
      ref="stage"
      class="ce-stage min-h-0 flex-1 overflow-auto rounded p-6"
      :class="[
        `ce-stage--${backdrop}`,
        {
          'dt-dashboard-stage': dashboard && backdrop === 'screen',
          'text-text-primary': dashboard,
        },
      ]"
      :data-active-cell="activeCellIndex ?? undefined"
      @click.capture="onStageClick"
    >
      <div :style="boxStyle" class="ce-stage__box shrink-0">
        <ModuleRenderer
          class="h-full w-full"
          :module-type="moduleType"
          :card-chrome="cardChrome"
          :config="previewConfig"
          :bindings="bindings"
          :get-manifest="getManifest"
        />
      </div>
    </div>
    <DtSegmented
      v-model="backdrop"
      :options="BACKDROPS"
      aria-label="预览底色"
      size="sm"
    />
  </div>
</template>

<style scoped lang="scss">
.ce-stage {
  display: grid;
  place-items: safe center;
}

.ce-stage__box :deep([data-cell-index]) {
  cursor: pointer;
}

.ce-stage--screen {
  background-color: var(--surface-base);
}

.ce-stage--dark {
  background: var(--fx-const-opaque);
}

.ce-stage--light {
  background: var(--fx-const-lighten);
}
</style>
