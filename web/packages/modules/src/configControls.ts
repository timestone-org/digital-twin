/**
 * @fileoverview 配置字段类型到控件组件的注册表，供属性面板动态查表渲染。
 */
import type { ConfigFieldType } from '@dt/contracts'
import { CONFIG_FIELD_TYPES } from '@dt/contracts'
import type { Component } from 'vue'

const controls = new Map<ConfigFieldType, Component>()

/**
 * 注册配置字段类型对应的控件组件；重复注册时覆盖旧组件。
 * @param type 配置字段类型
 * @param control 对应的控件组件
 */
export function registerConfigControl(
  type: ConfigFieldType,
  control: Component,
): void {
  controls.set(type, control)
}

/**
 * 获取指定配置字段类型对应的控件组件。
 * @param type 配置字段类型
 */
export function getConfigControl(type: ConfigFieldType): Component | undefined {
  return controls.get(type)
}

/** 返回按注册顺序排列的已注册字段类型列表。 */
export function listConfigControls(): readonly ConfigFieldType[] {
  return [...controls.keys()]
}

/** 返回尚未注册控件组件的配置字段类型列表。 */
export function missingConfigControls(): readonly ConfigFieldType[] {
  return CONFIG_FIELD_TYPES.filter((type) => !controls.has(type))
}

/** 清空配置控件注册表，用于测试隔离。 */
export function __resetConfigControls(): void {
  controls.clear()
}
