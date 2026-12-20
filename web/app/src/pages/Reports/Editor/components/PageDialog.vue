<script setup lang="ts">
/** @fileoverview Word 纸张、字体、页边距、页眉页脚占位符与水印完整配置。 */
import { useFormDirty } from '@/composables/useFormDirty'
import { computed, ref, watch } from 'vue'
import {
  DtButton,
  DtCheckbox,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
} from '@dt/ui'
import type { ReportPage } from '@dt/contracts'
import {
  FONT_FAMILY_OPTIONS,
  FONT_SIZE_RANGE,
  HEADER_FOOTER_TOKENS,
  MARGIN_RANGE,
  PAPER_HEIGHT_RANGE,
  PAPER_WIDTH_RANGE,
  WATERMARK_FONT_RANGE,
  WATERMARK_ROTATION_RANGE,
  boundedError,
  boundedNumber,
  marginsFitPaperError,
} from '../scripts/pageForm'

const props = defineProps<{ modelValue: boolean; page: ReportPage }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  save: [page: ReportPage]
}>()

const size = ref('A4')
const orientation = ref<'portrait' | 'landscape'>('portrait')
const widthCm = ref('21')
const heightCm = ref('29.7')
const fontFamily = ref('宋体')
const fontSize = ref('12')
const header = ref('')
const footer = ref('')
const watermark = ref('')
const watermarkFontSize = ref('48')
const watermarkRotation = ref('-45')
const toc = ref(false)
const margins = ref({
  top: '2.54',
  bottom: '2.54',
  left: '3.18',
  right: '3.18',
})
const layoutError = ref('')

const dirty = useFormDirty(
  [
    size,
    orientation,
    widthCm,
    heightCm,
    fontFamily,
    fontSize,
    header,
    footer,
    watermark,
    watermarkFontSize,
    watermarkRotation,
    toc,
    margins,
  ],
  () => props.modelValue,
)

/** 是否点过「应用」：点之前不提前亮红。 */
const isSubmitted = ref(false)
// 纸张规格下拉选项
const PAPER_OPTIONS = [
  { value: 'A4', label: 'A4（21 × 29.7 cm）' },
  { value: 'A3', label: 'A3（29.7 × 42 cm）' },
  { value: 'Letter', label: 'Letter（21.59 × 27.94 cm）' },
  { value: 'Legal', label: 'Legal（21.59 × 35.56 cm）' },
  { value: 'custom', label: '自定义纸张尺寸' },
]

const fontOptions = computed(() => {
  const current = fontFamily.value.trim()
  if (!current || FONT_FAMILY_OPTIONS.some((item) => item.value === current)) {
    return FONT_FAMILY_OPTIONS
  }
  return [...FONT_FAMILY_OPTIONS, { value: current, label: current }]
})

const fontSizeError = computed(() =>
  isSubmitted.value ? boundedError(fontSize.value, FONT_SIZE_RANGE) : '',
)
const widthError = computed(() =>
  isSubmitted.value && size.value === 'custom'
    ? boundedError(widthCm.value, PAPER_WIDTH_RANGE)
    : '',
)
const heightError = computed(() =>
  isSubmitted.value && size.value === 'custom'
    ? boundedError(heightCm.value, PAPER_HEIGHT_RANGE)
    : '',
)
const wmFontError = computed(() =>
  isSubmitted.value && watermark.value.trim()
    ? boundedError(watermarkFontSize.value, WATERMARK_FONT_RANGE)
    : '',
)
const wmRotateError = computed(() =>
  isSubmitted.value && watermark.value.trim()
    ? boundedError(watermarkRotation.value, WATERMARK_ROTATION_RANGE)
    : '',
)

/** 计算指定方向页边距的校验提示。 @param key 边距方向键 */
function marginError(key: (typeof sides)[number]['key']): string {
  return isSubmitted.value ? boundedError(margins.value[key], MARGIN_RANGE) : ''
}

const sides = [
  { key: 'top', label: '上' },
  { key: 'bottom', label: '下' },
  { key: 'left', label: '左' },
  { key: 'right', label: '右' },
] as const

/** 从页面配置回填水印表单字段。 */
function hydrateWatermarkFromPage(): void {
  const wm = props.page.watermark
  watermark.value = wm?.text ?? ''
  watermarkFontSize.value = String(wm?.font_size_pt ?? 48)
  watermarkRotation.value = String(wm?.rotation ?? -45)
}

/** 从当前页面配置回填整份表单。 */
function hydrateFormFromPage(): void {
  const page = props.page
  isSubmitted.value = false
  layoutError.value = ''
  size.value = page.size ?? 'A4'
  orientation.value =
    page.orientation === 'landscape' ? 'landscape' : 'portrait'
  widthCm.value = String(page.width_cm ?? 21)
  heightCm.value = String(page.height_cm ?? 29.7)
  fontFamily.value = page.font_family ?? '宋体'
  fontSize.value = String(page.font_size_pt ?? 12)
  header.value = page.header ?? ''
  footer.value = page.footer ?? ''
  toc.value = page.is_toc_enabled ?? false
  hydrateWatermarkFromPage()
  resetMargins()
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) hydrateFormFromPage()
  },
)

/** 将四周边距重置为页面配置值。 */
function resetMargins(): void {
  for (const side of sides) {
    margins.value[side.key] = String(
      props.page.margins_cm?.[side.key] ??
        (side.key === 'left' || side.key === 'right' ? 3.18 : 2.54),
    )
  }
}

/** 设置纸张排版方向。 @param value 方向取值 */
function setOrientation(value: string): void {
  orientation.value = value === 'landscape' ? 'landscape' : 'portrait'
}

/** 向页眉末尾追加动态字段占位符。 @param token 占位符文本 */
function appendHeaderToken(token: string): void {
  header.value = header.value ? `${header.value} ${token}` : token
}

/** 向页脚末尾追加动态字段占位符。 @param token 占位符文本 */
function appendFooterToken(token: string): void {
  footer.value = footer.value ? `${footer.value} ${token}` : token
}

/** 解析并校验四周边距数值。 */
function parsedMargins(): {
  top: number
  bottom: number
  left: number
  right: number
} | null {
  /** 解析指定方向的边距数值。 @param key 边距方向键 */
  const margin = (key: (typeof sides)[number]['key']) =>
    boundedNumber(margins.value[key], MARGIN_RANGE)
  const top = margin('top')
  const bottom = margin('bottom')
  const left = margin('left')
  const right = margin('right')
  if (top === null || bottom === null || left === null || right === null)
    return null
  return { top, bottom, left, right }
}

const VALID_PAPERS = new Set(['A4', 'A3', 'Letter', 'Legal', 'custom']) // 允许的纸张规格集合

/** 将当前纸张输入收敛为受支持的规格。 */
function resolvePaperChoice(): 'A4' | 'A3' | 'Letter' | 'Legal' | 'custom' {
  return VALID_PAPERS.has(size.value)
    ? (size.value as 'A4' | 'A3' | 'Letter' | 'Legal' | 'custom')
    : 'A4'
}

/** 解析并校验水印参数。 */
function parseWatermarkInput(): {
  text: string
  fontSize: number
  rotation: number
} | null {
  const trimmed = watermark.value.trim()
  if (!trimmed) return { text: '', fontSize: 48, rotation: -45 }
  const wmSize = boundedNumber(watermarkFontSize.value, WATERMARK_FONT_RANGE)
  const wmRot = boundedNumber(watermarkRotation.value, WATERMARK_ROTATION_RANGE)
  if (wmSize === null || wmRot === null) return null
  return { text: trimmed, fontSize: wmSize, rotation: wmRot }
}

/** 解析并校验自定义纸张宽高。 */
function parseCustomDimensions(): { width: number; height: number } | null {
  if (size.value !== 'custom') return { width: 21, height: 29.7 }
  const customW = boundedNumber(widthCm.value, PAPER_WIDTH_RANGE)
  const customH = boundedNumber(heightCm.value, PAPER_HEIGHT_RANGE)
  if (customW === null || customH === null) return null
  return { width: customW, height: customH }
}

/** 校验并提交页面与版式配置。 */
function save(): void {
  isSubmitted.value = true
  layoutError.value = ''
  const font = boundedNumber(fontSize.value, FONT_SIZE_RANGE)
  const parsed = parsedMargins()
  const dims = parseCustomDimensions()
  const wm = parseWatermarkInput()
  if (font === null || parsed === null || dims === null || wm === null) return
  const paper = resolvePaperChoice()
  const fitError = marginsFitPaperError(
    paper,
    orientation.value,
    dims.width,
    dims.height,
    parsed,
  )
  const trimmedWm = wm.text
  const customW = dims.width
  const customH = dims.height
  const wmSize = wm.fontSize
  const wmRot = wm.rotation
  if (fitError) {
    layoutError.value = fitError
    return
  }
  const basePage: ReportPage = { ...props.page }
  delete basePage.width_cm
  delete basePage.height_cm
  emit('save', {
    ...basePage,
    size: paper,
    ...(paper === 'custom' ? { width_cm: customW, height_cm: customH } : {}),
    orientation: orientation.value,
    font_family: fontFamily.value.trim() || '宋体',
    font_size_pt: font,
    header: header.value,
    footer: footer.value,
    is_toc_enabled: toc.value,
    watermark: trimmedWm
      ? {
          text: trimmedWm,
          font_size_pt: wmSize,
          rotation: wmRot,
        }
      : null,
    margins_cm: parsed,
  })
  emit('update:modelValue', false)
}
</script>

<template>
  <DtModal
    width="48rem"
    :dirty="dirty.isDirty.value"
    :model-value="modelValue"
    title="页面与版式设置"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="dt-form-grid">
      <DtNotice v-if="layoutError" class="dt-form-grid__wide" intent="danger">
        {{ layoutError }}
      </DtNotice>
      <DtSelect
        v-model="size"
        label="纸张"
        size="sm"
        :options="PAPER_OPTIONS"
      />
      <DtSelect
        :model-value="orientation"
        label="方向"
        size="sm"
        :options="[
          { value: 'portrait', label: '纵向（常规报告）' },
          { value: 'landscape', label: '横向（宽表格/多列推荐）' },
        ]"
        @update:model-value="setOrientation"
      />
      <template v-if="size === 'custom'">
        <DtInput
          v-model="widthCm"
          label="自定义宽度（厘米）"
          size="sm"
          :error="widthError"
        />
        <DtInput
          v-model="heightCm"
          label="自定义高度（厘米）"
          size="sm"
          :error="heightError"
        />
      </template>
      <DtSelect
        v-model="fontFamily"
        label="正文字体"
        size="sm"
        :options="fontOptions"
      />
      <DtInput
        v-model="fontSize"
        label="正文字号（磅）"
        :error="fontSizeError"
        size="sm"
      />
      <div class="dt-form-grid dt-form-grid__wide">
        <DtInput
          v-for="side in sides"
          :key="side.key"
          v-model="margins[side.key]"
          :label="`${side.label}边距（厘米）`"
          :error="marginError(side.key)"
          size="sm"
        />
      </div>
      <div class="dt-form-grid__wide flex flex-col gap-1.5">
        <DtInput
          v-model="header"
          label="页眉"
          size="sm"
          placeholder="例如 能源运行月报 · {{period}}"
        />
        <div class="flex flex-wrap items-center gap-1">
          <span class="text-xs text-text-secondary">插入动态字段：</span>
          <DtButton
            v-for="item in HEADER_FOOTER_TOKENS"
            :key="`h-${item.token}`"
            size="xs"
            variant="ghost"
            @click="appendHeaderToken(item.token)"
          >
            + {{ item.label }}
          </DtButton>
        </div>
      </div>
      <div class="dt-form-grid__wide flex flex-col gap-1.5">
        <DtInput
          v-model="footer"
          label="页脚"
          size="sm"
          placeholder="例如 第 {{page}} 页 / 共 {{total_pages}} 页"
        />
        <div class="flex flex-wrap items-center gap-1">
          <span class="text-xs text-text-secondary">插入动态字段：</span>
          <DtButton
            v-for="item in HEADER_FOOTER_TOKENS"
            :key="`f-${item.token}`"
            size="xs"
            variant="ghost"
            @click="appendFooterToken(item.token)"
          >
            + {{ item.label }}
          </DtButton>
        </div>
      </div>
      <DtInput
        v-model="watermark"
        class="dt-form-grid__wide"
        label="水印文字"
        size="sm"
        hint="留空则清除水印"
        placeholder="例如 内部资料 · 严禁外传"
      />
      <template v-if="watermark.trim()">
        <DtInput
          v-model="watermarkFontSize"
          label="水印字号（磅，8–100）"
          size="sm"
          :error="wmFontError"
        />
        <DtInput
          v-model="watermarkRotation"
          label="水印旋转角（度，-90–90）"
          size="sm"
          :error="wmRotateError"
        />
      </template>
      <DtCheckbox
        v-model="toc"
        class="dt-form-grid__wide"
        label="在文首自动生成目录（也可在正文任意位置使用快捷栏插入目录块）"
      />
    </div>
    <template #footer>
      <DtButton size="sm" icon="check" @click="save">应用</DtButton>
    </template>
  </DtModal>
</template>
