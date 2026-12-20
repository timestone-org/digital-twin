/** @fileoverview NodePalette 组件的样式分组、缩略图渲染、拖放与搜索契约测试。 */
import { TWIN_2D_BUILTIN_NODE_STYLES } from '@dt/twin2d'
import type { Twin2dNodeStyle } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import NodePalette from '@/pages/Twin2dEditor/components/NodePalette.vue'
import { TWIN_2D_STYLE_DRAG_MIME } from '@/pages/Twin2dEditor/scripts/paletteDrag'

// 自建测试节点样式
const OWN: Twin2dNodeStyle = {
  ...(TWIN_2D_BUILTIN_NODE_STYLES[0] ?? throwMissing()),
  id: 'my-pump',
  name: '我的水泵',
  category: 'pump',
}

// 覆盖内置样式的测试夹具
const OVERRIDE: Twin2dNodeStyle = {
  ...(TWIN_2D_BUILTIN_NODE_STYLES[0] ?? throwMissing()),
  name: '改过的余热',
}

/** 预置样式缺失时抛出错误。 */
function throwMissing(): never {
  throw new Error('预置库是空的')
}

/**
 * 挂载节点样式调色板组件。
 * @param styles 文档中的自定义或覆盖样式列表
 */
function mountPalette(styles: readonly Twin2dNodeStyle[] = []) {
  return mount(NodePalette, { props: { styles } })
}

/** 调色板组件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountPalette>

/**
 * 获取指定样式标识的调色板卡片。
 * @param wrapper 组件挂载包装器
 * @param id 样式标识
 */
function item(wrapper: Wrapper, id: string) {
  return wrapper.get(`[data-test="palette-item-${id}"]`)
}

/**
 * 读取指定样式缩略图的缩放倍率。
 * @param wrapper 组件挂载包装器
 * @param id 样式标识
 */
function zoomOf(wrapper: Wrapper, id: string): number {
  const style = item(wrapper, id).get('.t2p-fit').attributes('style') ?? ''
  const found = /scale\(([\d.]+)\)/.exec(style)
  if (found === null) throw new Error(`${id} 的缩略图没有缩放`)
  return Number(found[1])
}

/**
 * 读取指定预置样式的默认尺寸。
 * @param id 预置样式标识
 */
function sizeOf(id: string): { w: number; h: number } {
  const style = TWIN_2D_BUILTIN_NODE_STYLES.find((one) => one.id === id)
  if (style === undefined) throw new Error(`预置库里没有 ${id}`)
  return style.size
}

/** 验证调色板的预置展示、覆盖合并与分类标签规则。 */
describe('库里有什么', () => {
  /** 验证全部预置样式均被渲染展示。 */
  it('预置库整份都摆得出来', () => {
    const wrapper = mountPalette()

    expect(wrapper.findAll('[data-test^="palette-item-"]')).toHaveLength(
      TWIN_2D_BUILTIN_NODE_STYLES.length,
    )
  })

  /** 验证预置样式按分类以中文标题和固定顺序分组。 */
  it('按 category 分栏，栏名是中文，栏序跟着预置库的次序', () => {
    const wrapper = mountPalette()
    const heads = wrapper.findAll('h3').map((head) => head.text())

    expect(heads).toEqual([
      '热源4',
      '容器2',
      '末端3',
      '换热1',
      '文字1',
      '电路符号8',
    ])
  })

  /** 验证同标识文档样式原地覆盖预置样式且不新增分栏。 */
  it('文档里同 id 的那份顶上去，名字用文档的，位置不动也不另起一栏', () => {
    const wrapper = mountPalette([OVERRIDE])

    expect(item(wrapper, OVERRIDE.id).text()).toContain('改过的余热')
    expect(wrapper.findAll('[data-test^="palette-item-"]')).toHaveLength(
      TWIN_2D_BUILTIN_NODE_STYLES.length,
    )
    expect(wrapper.findAll('h3')).toHaveLength(6)
  })

  /** 验证新增自建分类追加在预置分类之后。 */
  it('自建的接在最后，自成一栏', () => {
    const wrapper = mountPalette([OWN])
    const heads = wrapper.findAll('h3').map((head) => head.text())

    expect(heads[heads.length - 1]).toBe('pump1')
    expect(item(wrapper, 'my-pump').text()).toContain('我的水泵')
  })

  /** 验证自建与覆盖样式展示对应状态标记。 */
  it('自建与覆盖各有可辨的标记，预置库原样那些不标', () => {
    const wrapper = mountPalette([OWN, OVERRIDE])

    expect(item(wrapper, 'my-pump').text()).toContain('自建')
    expect(item(wrapper, OVERRIDE.id).text()).toContain('覆盖内置')
    expect(item(wrapper, 'circuit-resistor').text()).not.toContain('自建')
  })

  /** 验证无名称样式回退显示样式标识。 */
  it('没起名的样式在卡片上退到 id，不至于只剩一张图', () => {
    const wrapper = mountPalette([{ ...OWN, name: '' }])

    expect(item(wrapper, 'my-pump').text()).toContain('my-pump')
    expect(item(wrapper, 'my-pump').attributes('title')).toContain('my-pump ·')
  })

  /** 验证无分类样式归入未分类分组。 */
  it('没有分类名的样式落到「未分类」', () => {
    const wrapper = mountPalette([{ ...OWN, category: '' }])
    const heads = wrapper.findAll('h3').map((head) => head.text())

    expect(heads[heads.length - 1]).toBe('未分类1')
  })
})

/** 验证调色板真实缩略图渲染、快速编辑与缩放规则。 */
describe('缩略图是真画出来的', () => {
  /** 验证样式卡片渲染真实节点缩略图内容。 */
  it('每一项里都是这份样式画出来的节点，不是占位方块', () => {
    const wrapper = mountPalette()
    const box = item(wrapper, 'water-tank').get('.t2-node')

    expect(box.attributes('data-id')).toBe('water-tank')
    expect(box.element.children.length).toBeGreaterThan(0)
  })

  /** 验证点击快速编辑按钮仅抛出 editStyle 事件。 */
  it('点卡片上的快速编辑键抛 editStyle 且不触发新增节点', async () => {
    const wrapper = mountPalette()

    await wrapper.get('[data-test="palette-edit-water-tank"]').trigger('click')

    expect(wrapper.emitted('editStyle')).toEqual([['water-tank']])
    expect(wrapper.emitted('add')).toBeUndefined()
  })

  /** 验证大尺寸样式缩略图按容器等比缩小。 */
  it('大样式按框等比缩小', () => {
    const wrapper = mountPalette()

    expect(zoomOf(wrapper, 'water-tank')).toBeCloseTo(
      46 / sizeOf('water-tank').h,
    )
  })

  /** 验证小尺寸符号缩略图放大倍率受上限约束。 */
  it('小到极点的符号最多放大两倍，不铺满整格', () => {
    const wrapper = mountPalette()

    expect(zoomOf(wrapper, 'circuit-junction')).toBe(2)
  })

  /** 验证缩略图缩放容器尺寸与样式默认尺寸一致。 */
  it('缩放盒量的是样式的缺省尺寸', () => {
    const wrapper = mountPalette()
    const style = item(wrapper, 'water-tank')
      .get('.t2p-fit')
      .attributes('style')

    expect(style).toContain(`width: ${sizeOf('water-tank').w}px`)
    expect(style).toContain(`height: ${sizeOf('water-tank').h}px`)
  })

  /** 验证调色板不重复挂载图标精灵宿主。 */
  it('不挂 sprite 宿主——那是画布壳的活，两处都挂会让 symbol 在文档里重号', () => {
    const wrapper = mountPalette()

    expect(wrapper.find('.t2-sprite').exists()).toBe(false)
  })
})

/** 验证调色板卡片的拖拽载荷与点击新增交互。 */
describe('拖出去与点一下', () => {
  /** 验证样式卡片可拖动并写入自定义 MIME 载荷。 */
  it('每一项都可拖，载荷是样式 id 且走自定义 MIME', () => {
    const wrapper = mountPalette()
    const target = item(wrapper, 'steam-source')
    const written: Record<string, string> = {}
    const transfer = {
      setData: (mime: string, value: string) => {
        written[mime] = value
      },
      effectAllowed: '',
    }
    const event = new Event('dragstart', { bubbles: true })
    Object.defineProperty(event, 'dataTransfer', { value: transfer })

    const element: Element = target.element

    expect(target.attributes('draggable')).toBe('true')
    element.dispatchEvent(event)

    expect(written[TWIN_2D_STYLE_DRAG_MIME]).toBe('steam-source')
    expect(transfer.effectAllowed).toBe('copy')
  })

  /** 验证缺少 dataTransfer 时拖拽开始不抛出异常。 */
  it('拿不到 dataTransfer 时安安静静地不做事', () => {
    const wrapper = mountPalette()
    const element: Element = item(wrapper, 'steam-source').element
    const event = new Event('dragstart', { bubbles: true })
    Object.defineProperty(event, 'dataTransfer', { value: null })

    expect(() => element.dispatchEvent(event)).not.toThrow()
  })

  /** 验证点击样式卡片时抛出对应样式标识的 add 事件。 */
  it('点一下就是「在画布中央加一个」，抛的是样式 id', async () => {
    const wrapper = mountPalette()

    await item(wrapper, 'circuit-diode').trigger('click')

    expect(wrapper.emitted('add')).toEqual([['circuit-diode']])
  })
})

/** 验证调色板按名称、标识和分类名的搜索过滤行为。 */
describe('搜索', () => {
  /** 验证输入名称关键字时仅保留匹配项与所在分类。 */
  it('按名字过滤，其余整栏一起消失', async () => {
    const wrapper = mountPalette()

    await wrapper.get('input[data-test="palette-search"]').setValue('电阻')

    expect(wrapper.findAll('[data-test^="palette-item-"]')).toHaveLength(1)
    expect(item(wrapper, 'circuit-resistor').text()).toContain('电阻')
  })

  /** 验证关键字同时支持匹配样式标识与分类名。 */
  it('按 id 与分类名也搜得到', async () => {
    const wrapper = mountPalette()
    const search = wrapper.get('input[data-test="palette-search"]')

    await search.setValue('circuit-ground')
    expect(wrapper.findAll('[data-test^="palette-item-"]')).toHaveLength(1)

    await search.setValue('电路符号')
    expect(wrapper.findAll('[data-test^="palette-item-"]')).toHaveLength(8)
  })

  /** 验证无匹配项时渲染空状态提示。 */
  it('一个都没匹配上时出空态', async () => {
    const wrapper = mountPalette()

    await wrapper.get('input[data-test="palette-search"]').setValue('没有这种')

    expect(wrapper.find('[data-test="palette-empty"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-test^="palette-item-"]')).toHaveLength(0)
  })
})
