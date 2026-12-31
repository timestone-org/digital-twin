/** @fileoverview PortList 引脚列表编辑组件单元测试，验证增删、ID 草稿校验、方向朝向、落点切换与引脚符号契约。 */
import { TWIN_2D_PORT_DIRS, TWIN_2D_PORT_SIDES } from '@dt/twin2d'
import type { Twin2dPort } from '@dt/twin2d'
import type { DtSelectOption } from '@dt/contracts'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PortList from '@/pages/Twin2dEditor/components/fields/PortList.vue'

/**
 * 构造示例引脚配置。
 * @param over 覆盖默认字段的取值
 */
function port(over: Partial<Twin2dPort> = {}): Twin2dPort {
  return {
    id: 'p1',
    name: '1',
    at: { kind: 'perim', t: 0 },
    dir: 'both',
    side: 'auto',
    showName: false,
    marker: null,
    ...over,
  }
}

/**
 * 挂载 PortList 测试实例。
 * @param rows 初始引脚列表
 * @param usage 各引脚被引用的连线数量
 */
function mountList(
  rows: readonly Twin2dPort[],
  usage?: Readonly<Record<string, number>>,
) {
  return mount(PortList, {
    props:
      usage === undefined ? { modelValue: rows } : { modelValue: rows, usage },
  })
}

/** PortList 挂载封装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 读取最近一次回写的引脚列表。
 * @param wrapper 组件挂载封装
 */
function lastWrite(wrapper: Wrapper): readonly Twin2dPort[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有写回引脚表')
  return events[events.length - 1]?.[0] as readonly Twin2dPort[]
}

/**
 * 按可见标签查找对应的下拉组件。
 * @param wrapper 组件挂载封装
 * @param label 下拉标签文本
 */
function selectBy(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('label') === label)
  if (found === undefined) throw new Error(`没有标着「${label}」的下拉`)
  return found
}

/** 验证引脚列表的空态、新增与删除交互。 */
describe('增删', () => {
  /** 验证空列表渲染空态提示与新增按钮。 */
  it('一个引脚都没有时给空态与新增键', () => {
    const wrapper = mountList([])

    expect(wrapper.find('[data-test="port-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="port-add"]').exists()).toBe(true)
  })

  /** 验证新增引脚追加至末尾并生成唯一 ID。 */
  it('新增一个落在末尾，id 不与已有的重名', async () => {
    const wrapper = mountList([port({ id: 'port-aaaaaa' })])

    await wrapper.find('[data-test="port-add"]').trigger('click')
    const rows = lastWrite(wrapper)

    expect(rows).toHaveLength(2)
    expect(rows[1]?.id).not.toBe('port-aaaaaa')
    expect(rows[1]?.id).not.toBe('')
  })

  /** 验证新引脚默认落在周长起点且出线朝向自动。 */
  it('新引脚落在周长起点、朝向待解析', async () => {
    const wrapper = mountList([])

    await wrapper.find('[data-test="port-add"]').trigger('click')

    expect(lastWrite(wrapper)[0]).toMatchObject({
      at: { kind: 'perim', t: 0 },
      side: 'auto',
      marker: null,
    })
  })

  /** 验证删除操作仅移除目标引脚。 */
  it('删除只删被点名的那一个', async () => {
    const wrapper = mountList([port(), port({ id: 'p2' })])

    await wrapper.find('[data-test="port-remove-p1"]').trigger('click')

    expect(lastWrite(wrapper).map((row) => row.id)).toEqual(['p2'])
  })
})

/** 验证引脚 ID 修改草稿、失焦提交、冲突校验与引用提示。 */
describe('改 id', () => {
  /** 验证输入引脚 ID 期间不直接回写文档。 */
  it('逐键只写草稿，一个字都不写回文档', async () => {
    const wrapper = mountList([port()])

    await wrapper.find('[data-test="port-id-p1"]').setValue('vcc')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证失焦时提交去除首尾空白后的引脚 ID。 */
  it('失焦才落，落下去的是去过空白的那一版', async () => {
    const wrapper = mountList([port()])
    const box = wrapper.find('[data-test="port-id-p1"]')

    await box.setValue('  vcc  ')
    await box.trigger('focusout')

    expect(lastWrite(wrapper)[0]?.id).toBe('vcc')
  })

  /** 验证重名 ID 展示错误提示且失焦不提交。 */
  it('改成另一个引脚已经占着的 id 时落不下去且当场标红', async () => {
    const wrapper = mountList([port(), port({ id: 'p2' })])
    const box = wrapper.find('[data-test="port-id-p1"]')

    await box.setValue('p2')
    expect(wrapper.text()).toContain('引脚 ID 已被占用')

    await box.trigger('focusout')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证空白 ID 展示错误提示且失焦不提交。 */
  it('改成空的时候落不下去且当场标红', async () => {
    const wrapper = mountList([port()])
    const box = wrapper.find('[data-test="port-id-p1"]')

    await box.setValue('   ')
    expect(wrapper.text()).toContain('挂不上连线')

    await box.trigger('focusout')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证有连线引用时显示引用数量。 */
  it('旁边写着现在有几条连线挂着', () => {
    expect(mountList([port()], { p1: 3 }).text()).toContain('有 3 条连线')
  })

  /** 验证无连线引用时显示安全改名提示。 */
  it('一条都没挂时明说改 id 是安全的', () => {
    expect(mountList([port()], { p1: 0 }).text()).toContain('暂无连线引用')
  })

  /** 验证未提供引用统计时展示通用说明。 */
  it('不给引用数时只给一句通用提示', () => {
    expect(mountList([port()]).text()).toContain('连线按 ID 引用引脚')
  })
})

/** 验证引脚方向、出线朝向、名称与显示开关。 */
describe('方向与朝向', () => {
  /** 验证方向下拉包含全部枚举项。 */
  it('方向四档一档不少', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([port()]),
      '方向',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_PORT_DIRS,
    ])
  })

  /** 验证出线朝向下拉包含全部枚举项。 */
  it('出线朝向五档一档不少，含自动那一档', () => {
    const options: readonly DtSelectOption[] = selectBy(
      mountList([port()]),
      '出线朝向',
    ).props('options')

    expect(options.map((option) => option.value)).toEqual([
      ...TWIN_2D_PORT_SIDES,
    ])
  })

  /** 验证切换方向与朝向独立写回并忽略未知值。 */
  it('换方向与换朝向各写各的，认不出的取值不写回', () => {
    const wrapper = mountList([port()])

    selectBy(wrapper, '方向').vm.$emit('update:modelValue', 'in')
    expect(lastWrite(wrapper)[0]).toMatchObject({ dir: 'in' })

    selectBy(wrapper, '出线朝向').vm.$emit('update:modelValue', 'nope')
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1)
  })

  /** 验证引脚名逐键原样写回并保留空白。 */
  it('引脚名逐键写回且不去空白', async () => {
    const wrapper = mountList([port()])

    await wrapper.find('[data-test="port-name-p1"]').setValue('GND ')

    expect(lastWrite(wrapper)[0]?.name).toBe('GND ')
  })

  /** 验证切换显示引脚名开关触发回写。 */
  it('显示引脚名是一个开关', async () => {
    const wrapper = mountList([port()])

    await wrapper.find('[data-test="port-show-name-p1"] input').setValue(true)

    expect(lastWrite(wrapper)[0]?.showName).toBe(true)
  })
})

/** 验证引脚落点模式切换与坐标编辑。 */
describe('落点两档', () => {
  /** 验证周长落点仅显示位置输入框。 */
  it('周长那一档只摆一个位置格', () => {
    const wrapper = mountList([port()])

    expect(wrapper.find('[data-test="port-t-p1"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="port-x-p1"]').exists()).toBe(false)
  })

  /** 验证切换到盒内坐标落点时默认置于中心。 */
  it('换到盒内坐标那一档落在正中', () => {
    const wrapper = mountList([port()])

    selectBy(wrapper, '落点').vm.$emit('update:modelValue', 'xy')

    expect(lastWrite(wrapper)[0]?.at).toEqual({ kind: 'xy', x: 0.5, y: 0.5 })
  })

  /** 验证切换回周长落点时默认位于起点。 */
  it('换回周长那一档落在起点', () => {
    const wrapper = mountList([port({ at: { kind: 'xy', x: 0.2, y: 0.4 } })])

    selectBy(wrapper, '落点').vm.$emit('update:modelValue', 'perim')

    expect(lastWrite(wrapper)[0]?.at).toEqual({ kind: 'perim', t: 0 })
  })

  /** 验证未知落点模式不触发回写。 */
  it('认不出的落点档不写回', () => {
    const wrapper = mountList([port()])

    selectBy(wrapper, '落点').vm.$emit('update:modelValue', 'nope')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证盒内坐标两轴数值各自写回。 */
  it('盒内坐标两轴各写各的', async () => {
    const wrapper = mountList([port({ at: { kind: 'xy', x: 0.2, y: 0.4 } })])

    await wrapper.find('[data-test="port-y-p1"]').setValue('0.9')

    expect(lastWrite(wrapper)[0]?.at).toEqual({ kind: 'xy', x: 0.2, y: 0.9 })
  })

  /** 验证修改周长位置触发回写。 */
  it('周长位置写回', async () => {
    const wrapper = mountList([port()])

    await wrapper.find('[data-test="port-t-p1"]').setValue('0.25')

    expect(lastWrite(wrapper)[0]?.at).toEqual({ kind: 'perim', t: 0.25 })
  })
})

/** 验证引脚符号开关与子字段修改。 */
describe('引脚符号', () => {
  /** 验证未启用符号时不渲染符号编辑区域。 */
  it('没有符号时不摆符号那一段', () => {
    expect(mountList([port()]).find('[data-test="pin-length"]').exists()).toBe(
      false,
    )
  })

  /** 验证启用引脚符号时携带可见默认描边与几何配置。 */
  it('开了就带一遍看得见的描边与一段几何', async () => {
    const wrapper = mountList([port()])

    await wrapper.find('[data-test="port-marker-p1"] input').setValue(true)
    const marker = lastWrite(wrapper)[0]?.marker

    expect(marker?.strokes[0]?.width).toBeGreaterThan(0)
    expect(marker?.shape.kind).toBe('line')
    expect(marker?.length).toBeGreaterThan(0)
  })

  /** 验证关闭引脚符号时回写 null。 */
  it('关掉就是没有符号', async () => {
    const wrapper = mountList([
      port({
        marker: {
          shape: { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
          strokes: [],
          fill: { kind: 'none' },
          length: 8,
        },
      }),
    ])

    await wrapper.find('[data-test="port-marker-p1"] input').setValue(false)

    expect(lastWrite(wrapper)[0]?.marker).toBeNull()
  })

  /** 验证修改引脚符号仅影响当前目标引脚。 */
  it('改符号只改这一条引脚', async () => {
    const wrapper = mountList([
      port(),
      port({
        id: 'p2',
        marker: {
          shape: { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 },
          strokes: [],
          fill: { kind: 'none' },
          length: 8,
        },
      }),
    ])

    await wrapper
      .find('[data-test="port-row-p2"] [data-test="pin-length"]')
      .setValue('12')
    const rows = lastWrite(wrapper)

    expect(rows[1]?.marker?.length).toBe(12)
    expect(rows[0]?.marker).toBeNull()
  })
})
