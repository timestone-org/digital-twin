/** @fileoverview 距离淡出的必填阈值与叠加透明度说明。 */
import { mount } from '@vue/test-utils'
import { DtHelpTip } from '@dt/ui'
import { expect, it } from 'vitest'

import VisibilityFields from '@/pages/TwinEditor/components/fields/VisibilityFields.vue'

/** 验证淡出总开关与必填阈值提示行为。 */
it('淡出整条开关生效，必填阈值不出现无法关闭的开关', async () => {
  const wrapper = mount(VisibilityFields, {
    props: {
      modelValue: {
        visible: true,
        hideBelow: null,
        hideAbove: null,
        fade: {
          direction: 'above',
          opacity: 0.4,
          at: { ref: 'orbit', value: 45 },
        },
      },
    },
  })
  expect(wrapper.find('[role="switch"][aria-label="淡出阈值"]').exists()).toBe(
    false,
  )
  expect(wrapper.find('[aria-label="淡出阈值 阈值"]').exists()).toBe(true)
  const tip = wrapper
    .findAllComponents(DtHelpTip)
    .find((item) => item.props('label') === '淡出后不透明度说明')
  expect(tip?.props('text')).toContain('相乘')
  await wrapper.get('[role="switch"][aria-label="距离淡出"]').trigger('click')
  expect(wrapper.emitted('update:modelValue')?.[0]?.[0]).toMatchObject({
    fade: null,
  })
})
