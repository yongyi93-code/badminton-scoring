/*
 * scene.js 的类型（scene.js 是从办公室那边生成的，别手改；这份是手写的，跟着它的导出走）。
 * 只写销售室用到的几个。
 */

/** 一个 AI 员工的状态：办公室服务端给 { state, task }，销售室只给状态字符串 */
export type SceneAgent = { state?: string; task?: string } | string

export type SceneState = {
  agents?: Record<string, SceneAgent>
  chat?: { id: string; from: string; to?: string; text: string }[]
}

export type SeatedHuman = { seat: number; name: string; me: boolean }

export const SALES_SEATS: { seat: number; x: number; z: number; p: [number, number]; face: number }[]

export function init(container: HTMLElement, labels: HTMLElement, opts?: { remote?: boolean; full?: boolean }): void
export function update(state: SceneState): void
export function focusRoom(key: string): void
export function setHumans(seated: SeatedHuman[]): void
export function dispose(): void
