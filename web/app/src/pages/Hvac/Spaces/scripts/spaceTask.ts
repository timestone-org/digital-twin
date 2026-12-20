/** @fileoverview 车间与房间新建、重命名任务的统一模型与提交入口。 */

import type { Room, Workshop } from '@dt/contracts'

import * as hvac from '@/api/hvac'

/** 车间或房间的创建与重命名任务描述。 */
export type SpaceTask =
  | { kind: 'workshop-create' }
  | { kind: 'workshop-rename'; workshop: Workshop }
  | { kind: 'room-create'; workshopId: string }
  | { kind: 'room-rename'; room: Room }

/** 名称弹窗展示所需的文案与初值。 */
interface TaskCopy {
  title: string
  description: string
  initial: string
  done: string
}

/**
 * 获取指定任务对应的弹窗标题、说明、初值与完成提示。
 * @param task 空间维护任务
 */
export function copyOf(task: SpaceTask): TaskCopy {
  if (task.kind === 'workshop-create') {
    return {
      title: '新建车间',
      description: '车间名全场唯一',
      initial: '',
      done: '车间已创建',
    }
  }
  if (task.kind === 'workshop-rename') {
    return {
      title: '重命名车间',
      description: '车间名全场唯一',
      initial: task.workshop.name,
      done: '车间已更新',
    }
  }
  if (task.kind === 'room-create') {
    return {
      title: '新建房间',
      description: '房间名称在所属车间内必须唯一，不同车间可使用相同名称。',
      initial: '',
      done: '房间已创建',
    }
  }
  return {
    title: '重命名房间',
    description: '房间名只在本车间内唯一',
    initial: task.room.name,
    done: '房间已更新',
  }
}

/**
 * 提交车间或房间的新建、重命名请求。
 * @param task 空间维护任务
 * @param name 目标名称
 */
export async function submitTask(
  task: SpaceTask,
  name: string,
): Promise<string | undefined> {
  if (task.kind === 'workshop-create') {
    return (await hvac.createWorkshop(name)).id
  }
  if (task.kind === 'workshop-rename') {
    await hvac.updateWorkshop(task.workshop.id, name)
    return
  }
  if (task.kind === 'room-create') {
    return (await hvac.createRoom({ workshop_id: task.workshopId, name })).id
  }
  await hvac.updateRoom(task.room.id, { name })
}
