/** @fileoverview 对话左栏：加载中不闪「暂无对话记录」；行内改名没改或改成空白时不提交。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { KnowledgeChatSession } from '@dt/contracts'

import ChatSessionItem from '@/pages/KnowledgeChat/components/ChatSessionItem.vue'
import ChatSessionList from '@/pages/KnowledgeChat/components/ChatSessionList.vue'

function sessionOf(id: string, title = ''): KnowledgeChatSession {
  return {
    id,
    user_id: 'u1',
    title,
    base_scope: null,
    is_archived: false,
    row_version: 1,
    last_error: null,
    created_at: '2026-09-02T00:00:00.000Z',
    updated_at: '2026-09-02T00:00:00.000Z',
  }
}

describe('ChatSessionList', () => {
  it('还在取清单时给骨架，不说「暂无对话记录」', () => {
    const wrapper = mount(ChatSessionList, {
      props: { sessions: [], selectedId: null, loading: true },
    })
    expect(wrapper.text()).not.toContain('暂无对话记录')
    expect(wrapper.find('.dt-skeleton').exists()).toBe(true)
  })

  it('取完确实没有才说「暂无对话记录」', () => {
    const wrapper = mount(ChatSessionList, {
      props: { sessions: [], selectedId: null, loading: false },
    })
    expect(wrapper.text()).toContain('暂无对话记录')
  })

  it('支持按标题搜索对话，无匹配时给出空提示', async () => {
    const wrapper = mount(ChatSessionList, {
      props: {
        sessions: [sessionOf('s1', '锅炉巡检'), sessionOf('s2', '冷机能耗')],
        selectedId: null,
      },
    })

    await wrapper.get('[data-test="session-search"]').setValue('冷机')
    expect(wrapper.text()).toContain('冷机能耗')
    expect(wrapper.text()).not.toContain('锅炉巡检')

    await wrapper.get('[data-test="session-search"]').setValue('不存在')
    expect(wrapper.find('[data-test="session-search-empty"]').exists()).toBe(
      true,
    )
  })

  it('支持切换「已归档」筛选，已归档会话不再展示归档按钮', async () => {
    const archived: KnowledgeChatSession = {
      ...sessionOf('s-arc', '旧记录'),
      is_archived: true,
    }
    const wrapper = mount(ChatSessionList, {
      props: {
        sessions: [archived],
        selectedId: null,
        showArchived: true,
      },
    })

    expect(wrapper.find('button[aria-label="归档"]').exists()).toBe(false)
    await wrapper
      .findAll('[data-test="session-archive-filter"] button')
      .find((btn) => btn.text().includes('进行中'))
      ?.trigger('click')
    expect(wrapper.emitted('update:showArchived')).toEqual([[false]])
  })
})

describe('ChatSessionItem 的行内改名', () => {
  async function editTo(text: string | null) {
    const wrapper = mount(ChatSessionItem, {
      props: { session: sessionOf('s1', '锅炉'), active: false },
    })
    await wrapper.find('button[title="锅炉"]').trigger('dblclick')
    const input = wrapper.find('input')
    if (text !== null) await input.setValue(text)
    await input.trigger('blur')
    return wrapper
  }

  it('没改就失焦，不发改名', async () => {
    expect((await editTo(null)).emitted('rename')).toBeUndefined()
  })

  it('改成空白，不发改名', async () => {
    expect((await editTo('   ')).emitted('rename')).toBeUndefined()
  })

  it('真改了才发，且去掉首尾空白', async () => {
    expect((await editTo('  新标题 ')).emitted('rename')).toEqual([['新标题']])
  })
})
