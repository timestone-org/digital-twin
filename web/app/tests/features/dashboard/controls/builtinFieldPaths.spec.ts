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

/** 配置路径中的单个字段步骤。 */
interface Step {
  field: ConfigField
  siblings: readonly ConfigField[]
}

/**
 * 递归展开配置模式中的所有字段路径。
 * @param schema 当前层配置字段定义
 * @param chain 已累积的上级字段路径
 */
function paths(schema: readonly ConfigField[], chain: Step[] = []): Step[][] {
  return schema.flatMap((field) => {
    const steps = [...chain, { field, siblings: schema }]
    return [steps, ...paths(field.fields ?? field.itemSchema ?? [], steps)]
  })
}

/**
 * 满足到达当前编辑路径所需的全部显示条件。
 * @param step 目标字段步骤
 * @param values 当前层配置值对象
 * @param root 模块根配置值对象
 * @param schema 模块根配置字段定义
 */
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

/**
 * 构造满足目标路径可见性的配置样本并校验可见性。
 * @param steps 目标字段完整路径
 */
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

/**
 * 挂载指定配置字段控件。
 * @param field 目标配置字段定义
 * @param value 字段当前值
 * @param root 可选的模块根配置上下文
 */
function mountField(field: ConfigField, value: unknown, root?: ConfigFormRoot) {
  return mount(ConfigFieldControl, {
    props: { field, value },
    global: {
      stubs: { AssetPickerDialog: true },
      provide: root ? { [CONFIG_FORM_ROOT]: computed(() => root) } : {},
    },
  })
}

/** 配置字段控件挂载包装器类型。 */
type Control = ReturnType<typeof mountField>

/**
 * 在控件树中定位与目标字段定义对应的子控件。
 * @param wrapper 根控件包装器
 * @param field 目标配置字段定义
 */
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

/**
 * 为数值类字段生成不同于默认值的样本。
 * @param field 目标配置字段定义
 */
function sampleNumber(field: ConfigField): number {
  const min = field.min ?? 0
  return field.default === min ? min + (field.step ?? 1) : min
}

/**
 * 为目标字段生成可切换的测试输入值。
 * @param field 目标配置字段定义
 */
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

/**
 * 获取字段控件内部对应的底层输入组件。
 * @param control 目标字段控件包装器
 * @param field 目标配置字段定义
 */
function fieldInput(control: ReturnType<typeof target>, field: ConfigField) {
  const widget = Object.entries(inputs).find(
    ([type]) => type === field.type,
  )?.[1]
  if (!widget) throw new Error('缺少输入验证：' + field.type)
  return control.getComponent(widget)
}

/**
 * 验证数组字段的新增与删除行更新行为。
 * @param field 目标数组字段定义
 */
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

/**
 * 校验单条字段路径的条件可达性、写入结果与回显一致性。
 * @param steps 目标字段完整路径
 */
async function check(steps: Step[]): Promise<void> {
  const field = steps.at(-1)?.field
  const first = steps[0]
  if (!first || !field) throw new Error('字段路径为空')
  const root = first.field
  const config = fixture(steps)
  if (field.type === 'array') return checkArray(field)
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

/** 验证所有内置模块清单字段的表单读写契约。 */
describe('模块清单逐字段表单读写', () => {
  beforeEach(() => {
    vi.spyOn(reportsApi, 'listReportChoices').mockResolvedValue([])
  })
  afterEach(() => vi.restoreAllMocks())

  /** 验证指定模块清单下全部字段路径的条件、输入与回显。 */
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
