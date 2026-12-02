import * as office from './scene.js'
import './scene.css'

/* ------------------------------------------------------------------ *
 * 销售室舞台的懒加载入口：three.js + 办公室场景都在这一块里，
 * 只有打开销售室才下载（见 vite.config.ts 的 office3d 分块）。
 *
 * remote: 没有办公室服务端 —— 不要老板的照片、视频、英雄立绘，不打 /api。
 * 场景的状态是模块级的，同一时间只能有一个舞台；dispose 之后可以再 init。
 * ------------------------------------------------------------------ */

export type Office = typeof office

export function mountOffice(stage: HTMLElement, labels: HTMLElement): Office {
  try {
    office.init(stage, labels, { remote: true })
    office.focusRoom('workspace')
  } catch (e) {
    office.dispose()
    throw e
  }
  return office
}
