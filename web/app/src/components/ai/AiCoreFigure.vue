<script setup lang="ts">
/**
 * @fileoverview 灵枢核心图标的 SVG 本体图层：悬浮星芒冠、曲面舱体、
 * 光学面窗、发光双瞳与数字孪生环绕轨道。defs 与动效编排在 AiCoreIcon 中。
 */
const props = defineProps<{
  /** 父件 defs 的 id 前缀（每份实例一个，防同屏串引用）。 */
  uid: string
}>()

/** 指向父件 defs 的 url(#…) 引用。 */
function u(name: string): string {
  return `url(#${props.uid}-${name})`
}
</script>

<template>
  <g class="bot" :filter="u('shadow')">
    <!-- 后景轨道丝带 -->
    <g class="orbit-back">
      <path
        d="M24 148 C48 82 208 66 232 118"
        :stroke="u('orbit')"
        stroke-width="5.5"
        stroke-linecap="round"
        opacity=".28"
      />
    </g>

    <!-- 悬浮星芒顶冠 -->
    <g class="beacon">
      <circle
        class="signal-ring"
        cx="128"
        cy="24"
        r="11"
        stroke="var(--ai-beacon-hi)"
        stroke-width="2.5"
      />
      <path
        class="signal-spark"
        d="M128 8 C130.5 18 134 21.5 144 24 C134 26.5 130.5 30 128 40 C125.5 30 122 26.5 112 24 C122 21.5 125.5 18 128 8 Z"
        fill="var(--ai-beacon-hi)"
        stroke="var(--ai-beacon)"
        stroke-width="2"
      />
    </g>

    <!-- 侧翼传感翼片与曲面舱体 -->
    <g class="shell">
      <rect
        x="33"
        y="106"
        width="16"
        height="44"
        rx="8"
        fill="var(--ai-shell-bot)"
        stroke="var(--ai-rim-mid)"
        stroke-width="3"
      />
      <rect
        x="207"
        y="106"
        width="16"
        height="44"
        rx="8"
        fill="var(--ai-shell-bot)"
        stroke="var(--ai-rim-mid)"
        stroke-width="3"
      />
      <rect
        x="44"
        y="48"
        width="168"
        height="162"
        rx="68"
        :fill="u('shell')"
        :stroke="u('rim')"
        stroke-width="5"
      />
      <path
        class="detail-fine"
        d="M74 64 C96 54 134 52 162 59"
        stroke="var(--ai-gloss)"
        stroke-opacity=".46"
        stroke-width="6"
        stroke-linecap="round"
      />
    </g>

    <!-- 深邃光学面窗与扫光 -->
    <g class="visor">
      <rect
        x="64"
        y="80"
        width="128"
        height="96"
        rx="46"
        :fill="u('visor')"
        stroke="var(--ai-visor-rim)"
        stroke-width="3.5"
      />
      <g :clip-path="u('visorClip')">
        <path
          class="detail-fine"
          d="M78 93 C108 81 148 81 178 93"
          stroke="var(--ai-gloss)"
          stroke-opacity=".16"
          stroke-width="7"
          stroke-linecap="round"
        />
        <rect
          class="shine"
          x="58"
          y="76"
          width="40"
          height="106"
          :fill="u('scan')"
        />
        <path
          class="detail-fine"
          d="M90 169 C114 175 142 175 166 169"
          stroke="var(--ai-visor-rim)"
          stroke-opacity=".28"
          stroke-width="4"
          stroke-linecap="round"
        />
      </g>
    </g>

    <!-- 光学双瞳与状态微表情 -->
    <g class="eyes" :filter="u('eyeGlow')">
      <g class="pupils">
        <rect
          class="eye-left"
          x="86"
          y="105"
          width="26"
          height="38"
          rx="13"
          :fill="u('eye')"
        />
        <rect
          class="eye-right"
          x="144"
          y="105"
          width="26"
          height="38"
          rx="13"
          :fill="u('eye')"
        />
        <circle
          class="detail-fine"
          cx="95"
          cy="116"
          r="4"
          fill="var(--ai-gloss)"
          opacity=".92"
        />
        <circle
          class="detail-fine"
          cx="153"
          cy="116"
          r="4"
          fill="var(--ai-gloss)"
          opacity=".92"
        />
      </g>
    </g>

    <path
      class="mouth"
      d="M116 155 Q128 163 140 155"
      stroke="var(--ai-mouth)"
      stroke-width="4"
      stroke-linecap="round"
    />
    <g class="think-dots">
      <circle
        class="think-dot think-dot--1"
        cx="116"
        cy="157"
        r="3.5"
        fill="var(--ai-mouth)"
      />
      <circle
        class="think-dot think-dot--2"
        cx="128"
        cy="157"
        r="3.5"
        fill="var(--ai-mouth)"
      />
      <circle
        class="think-dot think-dot--3"
        cx="140"
        cy="157"
        r="3.5"
        fill="var(--ai-mouth)"
      />
    </g>

    <!-- 前景环绕轨道与数字星点 -->
    <g class="orbit-front">
      <path
        class="orbit-arc"
        d="M24 148 C56 206 200 202 232 118"
        :stroke="u('orbit')"
        stroke-width="7"
        stroke-linecap="round"
      />
      <circle
        class="orbit-node"
        cx="184"
        cy="170"
        r="6.5"
        fill="var(--ai-beacon-hi)"
        stroke="var(--ai-beacon)"
        stroke-width="2.5"
      />
    </g>
  </g>
</template>
