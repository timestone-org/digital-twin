/**
 * @fileoverview 透传属性拆分工具，将 class 与 style 分派至外壳并保留其余原生属性。
 */
import { computed, useAttrs } from 'vue'
import type { ComputedRef, StyleValue } from 'vue'

/** 支持的 class 取值类型。 */
export type ClassValue =
  string | undefined | Record<string, boolean | undefined> | ClassValue[]

/** 拆分后的外壳样式与原生属性集合。 */
export interface HostAttrs {
  /** 应用于组件外壳的 class。 */
  hostClass: ComputedRef<ClassValue>
  /** 应用于组件外壳的行内样式。 */
  hostStyle: ComputedRef<StyleValue | undefined>
  /** 透传给内部原生元素的其余属性。 */
  nativeAttrs: ComputedRef<Record<string, unknown>>
}

/**
 * 将未知输入收敛为合法的 class 取值。
 * @param value 原始 class 属性值
 */
function toClassValue(value: unknown): ClassValue {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(toClassValue)
  if (typeof value === 'object' && value !== null) {
    const record: Record<string, boolean | undefined> = {}
    for (const [key, flag] of Object.entries(value)) {
      record[key] = flag === true
    }
    return record
  }
  return undefined
}

/**
 * 将未知输入收敛为合法的行内样式值。
 * @param value 原始 style 属性值
 */
function toStyleValue(value: unknown): StyleValue | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record: Record<string, string> = {}
    for (const [key, cell] of Object.entries(value)) {
      if (typeof cell === 'string') record[key] = cell
      else if (typeof cell === 'number') record[key] = String(cell)
    }
    return record
  }
  return undefined
}

/** 将透传属性拆分为外壳 class/style 与内部原生属性。 */
export function useHostAttrs(): HostAttrs {
  const attrs = useAttrs()
  return {
    hostClass: computed(() => toClassValue(attrs.class)),
    hostStyle: computed(() => toStyleValue(attrs.style)),
    nativeAttrs: computed(() => {
      const rest: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(attrs)) {
        if (key !== 'class' && key !== 'style') rest[key] = value
      }
      return rest
    }),
  }
}
