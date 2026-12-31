/** @fileoverview 消息条宿主与提示方法的展示：四种语义、标题、显示时长与堆叠清空。 */
import { onUnmounted } from 'vue'
import type { Meta, StoryObj } from '@storybook/vue3-vite'
import { DtButton, DtToastHost, useToast } from '../src'

const meta = {
  title: '反馈/DtToastHost 消息条',
  component: DtToastHost,
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          '瞬时反馈（写操作成功 / 失败、会话过期）的渲染宿主，' +
          '**全应用挂一次**，业务侧用 `useToast()` 入队即可。' +
          '`error` 默认 6 秒、其余 3.5 秒——失败要读完，成功一眼扫过就行；' +
          '`duration: 0` 表示不自动消失，必须用户手动关。' +
          '⚠ 队列是模块级单例：定时器句柄会被存下来，手动关掉时一并清掉，' +
          '不然组件卸载后还有待触发的回调。' +
          '就地的校验与失败原因用 DtNotice，别用它。',
      },
    },
  },
} satisfies Meta<typeof DtToastHost>

export default meta
/** 当前组件故事类型定义。 */
type Story = StoryObj<typeof meta>

/** 四种语义类型的消息条展示。 */
export const 四种语义: Story = {
  render: () => ({
    components: { DtButton, DtToastHost },
    /** 获取消息提示控制实例并在卸载时清空队列。 */
    setup() {
      const toast = useToast()
      onUnmounted(() => toast.clear())
      return { toast }
    },
    template: `
      <div class="sb-col">
        <div class="sb-row">
          <DtButton intent="info" @click="toast.info('边缘网关已接入，正在同步点位表')">info</DtButton>
          <DtButton intent="success" @click="toast.success('配置已保存')">success</DtButton>
          <DtButton intent="warning" @click="toast.warning('有 3 个点位的数据类型与设备侧不一致')">warning</DtButton>
          <DtButton intent="danger" @click="toast.error('下发失败：设备拒绝写入（BadUserAccessDenied）')">error</DtButton>
        </div>
        <p class="sb-note">error 默认停 6 秒，其余 3.5 秒。</p>
        <DtToastHost />
      </div>
    `,
  }),
}

/** 带标题与正文的消息条展示。 */
export const 带标题: Story = {
  render: () => ({
    components: { DtButton, DtToastHost },
    /** 获取消息提示控制实例并在卸载时清空队列。 */
    setup() {
      const toast = useToast()
      onUnmounted(() => toast.clear())
      return { toast }
    },
    template: `
      <div class="sb-col">
        <div class="sb-row">
          <DtButton @click="toast.success('12 个点位已写入', { title: '批量下发完成' })">
            带标题的成功
          </DtButton>
          <DtButton
            intent="danger"
            @click="toast.error('证书已于 2026-07-30 过期，请更换后重试', { title: '连接失败' })"
          >带标题的失败</DtButton>
        </div>
        <DtToastHost />
      </div>
    `,
  }),
}

/** 不同停留时长与常驻消息条展示。 */
export const 时长: Story = {
  render: () => ({
    components: { DtButton, DtToastHost },
    /** 获取消息提示控制实例并在卸载时清空队列。 */
    setup() {
      const toast = useToast()
      onUnmounted(() => toast.clear())
      return { toast }
    },
    template: `
      <div class="sb-col">
        <div class="sb-row">
          <DtButton variant="outline" intent="neutral" @click="toast.info('1 秒就走', { duration: 1000 })">
            1 秒
          </DtButton>
          <DtButton variant="outline" intent="neutral" @click="toast.info('停 10 秒', { duration: 10000 })">
            10 秒
          </DtButton>
          <DtButton variant="outline" intent="neutral" @click="toast.warning('要你自己关掉', { duration: 0 })">
            不自动消失
          </DtButton>
        </div>
        <DtToastHost />
      </div>
    `,
  }),
}

/** 多条消息堆叠与清空队列展示。 */
export const 堆叠与清空: Story = {
  render: () => ({
    components: { DtButton, DtToastHost },
    /** 获取消息提示控制实例并注册批量触发与卸载清理。 */
    setup() {
      const toast = useToast()
      /** 连续推入四条不同语义的示例消息。 */
      function pushMany(): void {
        toast.info('① 正在校验证书')
        toast.success('② 证书有效')
        toast.warning('③ 有 2 个点位不可写')
        toast.error('④ 通道 CH-04 无响应')
      }
      onUnmounted(() => toast.clear())
      return { toast, pushMany }
    },
    template: `
      <div class="sb-col">
        <div class="sb-row">
          <DtButton @click="pushMany">一次推 4 条</DtButton>
          <DtButton variant="outline" intent="neutral" @click="toast.clear()">全部清空</DtButton>
        </div>
        <p class="sb-note">每条右侧都有关闭键；关掉时对应的定时器会一并清掉。</p>
        <DtToastHost />
      </div>
    `,
  }),
}
