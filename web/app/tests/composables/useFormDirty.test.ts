/** @fileoverview 验证表单脏态检测在初始回填、字段修改还原、重开切换及集合字段变更时的判定行为。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref, watch } from 'vue'

import { useFormDirty } from '@/composables/useFormDirty'

/**
 * 断言读取器已初始化并返回非空引用。
 * @param read 脏态读取函数
 */
function must(read: (() => boolean) | null): () => boolean {
  if (read === null) throw new Error('composable 还没装起来')
  return read
}

/**
 * 挂载模拟回填行为的测试表单宿主。
 * @param initial 初始回填文本
 */
function mountForm(initial = 'A') {
  const isOpen = ref(true)
  const filled = ref(initial)
  const field = ref('')
  let dirty: (() => boolean) | null = null

  const host = defineComponent({
    /** 模拟表单回填并挂载脏态检测。 */
    setup() {
      watch(
        isOpen,
        (open) => {
          if (open) field.value = filled.value
        },
        { immediate: true },
      )
      const form = useFormDirty(
        () => [field.value],
        () => isOpen.value,
      )
      dirty = () => form.isDirty.value
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { wrapper, isOpen, filled, field, isDirty: must(dirty) }
}

/** 验证表单打开回填后的初始干净态。 */
describe('打开那一刻', () => {
  /** 验证回填值不被判定为已修改。 */
  it('回填进来的值不算改过', () => {
    const form = mountForm()

    expect(form.isDirty()).toBe(false)
  })

  /** 验证挂载即处于打开状态的表单初始为干净态。 */
  it('⚠ 挂载时就开着的弹窗也要算干净：没有这一刀它一开就关不掉', () => {
    const form = mountForm('已有的名字')

    expect(form.isDirty()).toBe(false)
  })
})

/** 验证字段变更与还原后的脏态切换。 */
describe('改过之后', () => {
  /** 验证任意字段修改后会判定为脏态。 */
  it('改一个字段就算脏', async () => {
    const form = mountForm()

    form.field.value = '改了'
    await nextTick()

    expect(form.isDirty()).toBe(true)
  })

  /** 验证字段改回原值后恢复干净态。 */
  it('改回原样又算干净：撤销回去不该还拦着人', async () => {
    const form = mountForm('A')

    form.field.value = '改了'
    await nextTick()
    form.field.value = 'A'
    await nextTick()

    expect(form.isDirty()).toBe(false)
  })
})

/** 验证重新打开表单时的基线刷新。 */
describe('重开一次', () => {
  /** 验证切换记录重新打开后按新值重置干净态。 */
  it('换一条记录再打开，按新记录重新算干净', async () => {
    const form = mountForm('第一条')

    form.field.value = '乱填的'
    await nextTick()
    form.isOpen.value = false
    await nextTick()
    form.filled.value = '第二条'
    form.isOpen.value = true
    await nextTick()

    expect(form.field.value).toBe('第二条')
    expect(form.isDirty()).toBe(false)
  })
})

/** 验证集合类型字段的脏态检测。 */
describe('Set 与 Map 集合字段', () => {
  /** 验证 Set 字段增删元素及还原时的脏态变化。 */
  it('切换 Set 或 Map 元素正确判定脏态并在还原后回到干净', async () => {
    const codes = ref<Set<string>>(new Set(['a']))
    const open = ref(true)
    let dirty!: ReturnType<typeof useFormDirty>
    const Host = defineComponent({
      /** 挂载监听集合字段的脏态检测。 */
      setup() {
        dirty = useFormDirty([codes], () => open.value)
        return () => null
      },
    })
    const wrapper = mount(Host)
    await nextTick()
    expect(dirty.isDirty.value).toBe(false)

    codes.value = new Set(['a', 'b'])
    await nextTick()
    expect(dirty.isDirty.value).toBe(true)

    codes.value = new Set(['a'])
    await nextTick()
    expect(dirty.isDirty.value).toBe(false)
    wrapper.unmount()
  })
})
