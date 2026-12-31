/** @fileoverview 将各配置字段类型对应的表单控件组件注册到模块控件分发表。 */
import type { ConfigFieldType } from '@dt/contracts'
import { CONFIG_FIELD_TYPES } from '@dt/contracts'
import { registerConfigControl } from '@dt/modules'
import type { Component } from 'vue'

import ArrayControl from './controls/ArrayControl.vue'
import BooleanControl from './controls/BooleanControl.vue'
import ColorControl from './controls/ColorControl.vue'
import DashboardRefControl from './controls/DashboardRefControl.vue'
import EnumControl from './controls/EnumControl.vue'
import FontControl from './controls/FontControl.vue'
import ImageControl from './controls/ImageControl.vue'
import JsonControl from './controls/JsonControl.vue'
import NumberControl from './controls/NumberControl.vue'
import ObjectControl from './controls/ObjectControl.vue'
import RangeControl from './controls/RangeControl.vue'
import ReportTemplateControl from './controls/ReportTemplateControl.vue'
import StringControl from './controls/StringControl.vue'
import StyleControl from './controls/StyleControl.vue'
import TextareaControl from './controls/TextareaControl.vue'

// 配置字段类型到控件组件的映射表
const CONTROLS: Record<ConfigFieldType, Component> = {
  string: StringControl,
  textarea: TextareaControl,
  number: NumberControl,
  boolean: BooleanControl,
  enum: EnumControl,
  color: ColorControl,
  range: RangeControl,
  array: ArrayControl,
  object: ObjectControl,
  font: FontControl,
  style: StyleControl,
  image: ImageControl,
  json: JsonControl,
  'dashboard-ref': DashboardRefControl,
  'report-template': ReportTemplateControl,
}

/** 幂等注册全部配置字段控件。 */
export function installConfigControls(): void {
  for (const type of CONFIG_FIELD_TYPES) {
    registerConfigControl(type, CONTROLS[type])
  }
}
