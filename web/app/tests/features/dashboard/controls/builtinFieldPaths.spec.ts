/** @fileoverview 逐项检查内置配置字段的条件可达性，以及真实控件的写入和回显。 */
import { mount } from '@vue/test-utils'
import { computed, toRaw } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as reportsApi from '@/api/reports'
import type { ConfigField } from '@dt/contracts'
import {
  configDefaults,
  listModules,
  registerBuiltinModules,
} from '@dt/modules'
import {
  DtColorInput,
  DtInput,
  DtNumberInput,
  DtSelect,
  DtSlider,
  DtSwitch,
  DtTextarea,
} from '@dt/ui'
import { installConfigControls } from '@/features/dashboard/configControls'
import {
  CONFIG_FORM_ROOT,
  formGroups,
  type ConfigFormRoot,
} from '@/features/dashboard/configForm'
import { readConfigAt, writeConfigAt } from '@/features/dashboard/configPath'
import ConfigFieldControl from '@/features/dashboard/controls/ConfigFieldControl.vue'
import { optionKey } from '@/features/dashboard/controls/coerce'

interface Step {
  field: ConfigField
  siblings: readonly ConfigField[]
}

function paths(schema: readonly ConfigField[], chain: Step[] = []): Step[][] {
  return schema.flatMap((field) => {
    const steps = [...chain, { field, siblings: schema }]
    return [steps, ...paths(field.fields ?? field.itemSchema ?? [], steps)]
  })
}

/** 设置控制项以到达当前编辑路径，区分行内条件与模块根条件。 */
function enable(
  step: Step,
  values: Record<string, unknown>,
  root: Record<string, unknown>,
  schema: readonly ConfigField[],
): void {
  let state = values
  let siblings = step.siblings
  let when = step.field.when
  const seen = new Set<ConfigField>()
  while (when) {
    if (when.scope === 'root') {
      state = root
      siblings = schema
    }
    const parent = siblings.find((field) => field.key === when?.key)
    if (!parent || seen.has(parent))
      throw new Error('无效的配置条件：' + when.key)
    seen.add(parent)
    state[when.key] = when.in[0]
    when = parent.when
  }
}

function fixture(steps: Step[]): Record<string, unknown> {
  const schema = steps[0]?.siblings ?? []
  const root = configDefaults(schema)
  let values = root
  for (const [index, step] of steps.entries()) {
    enable(step, values, root, schema)
    const visible = formGroups(step.siblings, values, {
      schema,
      configs: [root],
    })
    expect(visible.flatMap((group) => group.fields)).toContain(step.field)
    const next = steps[index + 1]
    if (!next) continue
    const child = configDefaults(next.siblings)
    values[step.field.key] = step.field.type === 'array' ? [child] : child
    values = child
  }
  return root
}

function mountField(field: ConfigField, value: unknown, root?: ConfigFormRoot) {
  return mount(ConfigFieldControl, {
    props: { field, value },
    global: {
      stubs: { AssetPickerDialog: true },
      provide: root ? { [CONFIG_FORM_ROOT]: computed(() => root) } : {},
    },
  })
}

type Control = ReturnType<typeof mountField>

function target(wrapper: Control, field: ConfigField) {
  if (toRaw(wrapper.props('field')) === field) return wrapper
  const nested = wrapper
    .findAllComponents(ConfigFieldControl)
    .find((control) => toRaw(control.props('field')) === field)
  if (!nested) throw new Error('嵌套表单缺少 ' + field.key)
  return nested
}

/** 各种配置控件对接的输入组件。 */
const inputs = {
  number: DtNumberInput,
  range: DtSlider,
  enum: DtSelect,
  boolean: DtSwitch,
  string: DtInput,
  textarea: DtTextarea,
  json: DtTextarea,
  image: DtInput,
  color: DtColorInput,
  'report-template': DtSelect,
}

function sampleNumber(field: ConfigField): number {
  const min = field.min ?? 0
  return field.default === min ? min + (field.step ?? 1) : min
}

function sample(field: ConfigField): unknown {
  if (field.type === 'enum') {
    const choice = field.options?.find((item) => item.value !== field.default)
    if (!choice) throw new Error('枚举没有可切换选项：' + field.key)
    return choice.value
  }
  if (field.type === 'number' || field.type === 'range')
    return sampleNumber(field)
  if (field.type === 'json') return { features: [] }
  if (field.type === 'boolean') return field.default !== true
  return field.type === 'color' ? '#1285aa' : 'sample-01'
}

function fieldInput(control: ReturnType<typeof target>, field: ConfigField) {
  const widget = Object.entries(inputs).find(
    ([type]) => type === field.type,
  )?.[1]
  if (!widget) throw new Error('缺少输入验证：' + field.type)
  return control.getComponent(widget)
}

/** 依次新增、回读、删除一行，核对原有项目及顺序。 */
async function checkArray(field: ConfigField): Promise<void> {
  const rows: unknown[] = Array.from(
    { length: field.minItems ?? 0 },
    (_, position) => ({ note: String(position) }),
  )
  const wrapper = mountField(field, rows)
  try {
    await wrapper.get('button[aria-label="新增一行"]').trigger('click')
    const added = wrapper.emitted('update')?.at(-1)
    expect(added).toEqual([[...rows, {}], false])
    await wrapper.setProps({ value: added?.[0] })
    const buttons = wrapper.findAll('button[aria-label="删除数据行"]')
    expect(buttons).toHaveLength(rows.length + 1)
    await buttons.at(-1)?.trigger('click')
    expect(wrapper.emitted('update')?.at(-1)).toEqual([rows, false])
  } finally {
    wrapper.unmount()
  }
}

async function check(steps: Step[]): Promise<void> {
  const field = steps.at(-1)?.field
  const first = steps[0]
  if (!first || !field) throw new Error('字段路径为空')
  const root = first.field
  const config = fixture(steps)
  if (field.type === 'array') return checkArray(field)
  // 结构化对象由子字段验证整包写入；孪生文档由专用编辑器契约验证。
  if (field.type === 'object') return
  const wrapper = mountField(root, config[root.key], {
    schema: first.siblings,
    configs: [config],
  })
  try {
    const next = sample(field)
    const display =
      field.type === 'json'
        ? JSON.stringify(next, null, 2)
        : field.type === 'enum'
          ? optionKey(next)
          : next
    fieldInput(target(wrapper, field), field).vm.$emit(
      'update:modelValue',
      display,
    )
    const payload = wrapper.emitted('update')?.at(-1)?.[0]
    const path = steps.flatMap(({ field: item }, index) =>
      item.type === 'array' && index < steps.length - 1
        ? [item.key, 0]
        : [item.key],
    )
    const expected = writeConfigAt(config, path, next)
    expect({ ...config, [root.key]: payload }).toEqual(expected)
    const restored: unknown = JSON.parse(JSON.stringify(expected))
    await wrapper.setProps({ value: readConfigAt(restored, [root.key]) })
    expect(
      fieldInput(target(wrapper, field), field).props('modelValue'),
    ).toEqual(display)
  } finally {
    wrapper.unmount()
  }
}

registerBuiltinModules()
installConfigControls()

describe('模块清单逐字段表单读写', () => {
  beforeEach(() => {
    vi.spyOn(reportsApi, 'listReportChoices').mockResolvedValue([])
  })
  afterEach(() => vi.restoreAllMocks())

  it.each(listModules())(
    '$type 的条件、输入、嵌套路径和回显',
    async (manifest) => {
      const all = paths(manifest.configSchema)
      expect(all.length).toBeGreaterThan(0)
      for (const steps of all) {
        const path = steps.map((step) => step.field.key).join('.')
        await expect(check(steps), path).resolves.toBeUndefined()
      }
    },
  )
})
