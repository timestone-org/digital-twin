<script setup lang="ts">
/**
 * @fileoverview 素材的大图预览台：图片与图标画原件，三维模型交给可交互的查看器。
 *
 * ⚠ 三维查看器是**异步组件**：它静态依赖整个 three，同步引进来会让素材页
 * 每次打开都先下几百 KB，而多数时候用户看的只是一张图。
 * ⚠ 底板是棋盘格而不是纯色：透明的 PNG 与 SVG 在纯色底上看不出哪里是透明的，
 * 用户会以为素材本身带了一块白底。
 */
import { assetUrl, modelEffectUrl } from '@dt/contracts'
import { DtEmpty, DtSpinner } from '@dt/ui'
import { computed, defineAsyncComponent, ref, watch } from 'vue'

import type { Asset } from '@/api/assets'
import { ASSET_BASE_URL } from '@/config/app'

const AssetModelViewer = defineAsyncComponent({
  loader: () => import('./AssetModelViewer.vue'),
  loadingComponent: DtSpinner,
})

const props = defineProps<{
  asset: Asset
  previewEffect?: { id: string; checksum: string } | null
}>()

const failed = ref(false)
const dimensions = ref('')

const src = computed(
  () =>
    assetUrl(ASSET_BASE_URL, props.asset.kind, props.asset.ref) +
    (props.asset.kind === 'model'
      ? `?v=${encodeURIComponent(props.asset.checksum)}`
      : ''),
)
const effectSrc = computed(() => {
  if (props.asset.kind !== 'model' || props.previewEffect == null) return ''
  const base = modelEffectUrl(
    ASSET_BASE_URL,
    props.asset.ref,
    props.previewEffect.id,
  )
  return base === ''
    ? ''
    : `${base}?v=${encodeURIComponent(props.previewEffect.checksum)}`
})
const isModel = computed(() => props.asset.kind === 'model')

// 换一个素材时把上一个的失败态清掉，否则它会跟着传染到下一个身上
watch(
  () => src.value,
  () => {
    failed.value = false
    dimensions.value = ''
  },
)

/** 读取原件在浏览器解码后的尺寸。 @param event 图像加载事件 */
function showDimensions(event: Event): void {
  const image = event.currentTarget
  if (!(image instanceof HTMLImageElement)) return
  if (image.naturalWidth > 0 && image.naturalHeight > 0) {
    dimensions.value = `${image.naturalWidth} × ${image.naturalHeight} px`
  }
}
</script>

<template>
  <div class="dt-asset-stage" :class="{ 'is-model': isModel }">
    <!-- ⚠ `:key` 挂素材 id：不换 key 的话切到另一个模型时 Vue 会复用同一个
         查看器实例，而它的场景是在 onMounted 里装的——画面停在上一个模型上 -->
    <AssetModelViewer
      v-if="isModel"
      :key="src"
      :url="src"
      :effect-url="effectSrc"
    />
    <DtEmpty
      v-else-if="failed"
      icon="image"
      title="文件预览失败"
      hint="素材信息仍保留，请检查原文件是否损坏或已删除。"
    />
    <img
      v-else
      :src="src"
      :alt="asset.name"
      class="dt-asset-stage__image"
      @load="showDimensions"
      @error="failed = true"
    />
    <span
      v-if="!isModel && !failed && dimensions"
      class="dt-asset-stage__dimensions"
    >
      {{ dimensions }}
    </span>
  </div>
</template>

<style scoped lang="scss">
.dt-asset-stage {
  position: relative;
  display: flex;
  // ⚠ 别再抬高：预览、改名、元信息三段加起来已经顶到一屏，抬一档正文就只能靠滚
  min-height: 16rem;
  max-height: 22rem;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  // 棋盘格：两层 45° 渐变错开半格，透明区域才看得出来
  background-color: var(--surface-sunken);
  background-image:
    linear-gradient(
      45deg,
      var(--border-subtle) 25%,
      transparent 25% 75%,
      var(--border-subtle) 75%
    ),
    linear-gradient(
      45deg,
      var(--border-subtle) 25%,
      transparent 25% 75%,
      var(--border-subtle) 75%
    );
  background-position:
    0 0,
    8px 8px;
  background-size: 16px 16px;

  // 模型自己铺满整块，棋盘格与内边距都让开
  &.is-model {
    padding: 0;
    background-image: none;
  }

  &__image {
    max-width: 100%;
    max-height: 20rem;
    object-fit: contain;
  }

  &__dimensions {
    position: absolute;
    right: 8px;
    bottom: 8px;
    padding: 4px 8px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-overlay);
    color: var(--text-primary);
    font-size: var(--font-size-caption);
    font-variant-numeric: tabular-nums;
  }
}
</style>
