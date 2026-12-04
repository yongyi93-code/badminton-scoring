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

/* 在办公室里走：自己的人物用摇杆走，别人的人物跟着网络上的位置走 */
export type PlayerAct = 'wave' | 'dance' | 'jump' | 'sit'
export type PlayerSpot = { x: number; y: number; z: number; yaw: number; moving: boolean; act: PlayerAct | null }
export const PLAYER_ACTS: Record<PlayerAct, number>
export function startPlayer(me: { id: string; name: string; seat?: number | null }): void
export function stopPlayer(overview?: boolean): void
export type PlayerView = 'follow' | 'top'
export function playerView(v?: PlayerView): PlayerView
export function playerZoom(dir: 1 | -1): void
export function playerStick(x: number, y: number): void
export function playerState(): PlayerSpot | null
export function nearSeat(): number | null
export function setPlayers(list: (PlayerSpot & { id: string; name: string })[]): void
export function playerSay(id: string, text: string): void
export function playerEmote(id: string, emoji: string): void
export function playerAct(id: string, act: PlayerAct): void
