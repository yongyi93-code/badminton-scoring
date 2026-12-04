import { describe, expect, it } from 'vitest'
import { setLang } from '@/lib/i18n'
import {
  ageText,
  agoText,
  apptAtMs,
  followDay,
  resultLabel,
  salesErrorText,
  telHref,
} from '@/lib/sales'

describe('sales client helpers', () => {
  it('followDay: always the 3rd day from today in MYT (same as the server)', () => {
    expect(followDay(new Date('2026-12-02T23:30:00+08:00').getTime())).toBe('2026-12-05')
    /* 00:30 MYT on the 3rd is still the 2nd in UTC */
    expect(followDay(new Date('2026-12-03T00:30:00+08:00').getTime())).toBe('2026-12-06')
  })

  it('ageText (Chinese UI)', () => {
    expect(ageText(0)).toBe('刚刚')
    expect(ageText(5)).toBe('5 分钟')
    expect(ageText(59)).toBe('59 分钟')
    expect(ageText(60)).toBe('1 小时')
    expect(ageText(120)).toBe('2 小时')
    expect(ageText(1440)).toBe('1 天')
  })

  it('ageText (English UI) has no Chinese in it', () => {
    setLang('en')
    try {
      expect(ageText(0)).toBe('just now')
      expect(ageText(5)).toBe('5 min')
      expect(ageText(60)).toBe('1 h')
      expect(ageText(1440)).toBe('1 day')
      expect(ageText(2880)).toBe('2 days')
      expect(agoText(60)).toBe('1 h ago')
    } finally {
      setLang('zh')
    }
    expect(agoText(60)).toBe('1 小时前')
  })

  it('telHref keeps digits only', () => {
    expect(telHref('+60 12-345 6789')).toBe('tel:60123456789')
  })

  it('resultLabel', () => {
    expect(resultLabel('npu')).toBe('NPU')
    expect(resultLabel('followup')).toBe('FOLLOWUP')
    expect(resultLabel('appt')).toBe('APPT')
    expect(resultLabel('not_interested')).toBe('NOT INTERESTED')
    expect(resultLabel('others')).toBe('OTHERS')
  })

  it('apptAtMs reads date + time as MYT', () => {
    expect(apptAtMs('2026-12-03', '14:30')).toBe(Date.parse('2026-12-03T06:30:00Z'))
    expect(apptAtMs('', '14:30')).toBeNull()
    expect(apptAtMs('2026-12-03', '')).toBeNull()
  })

  it('error codes read in Chinese', () => {
    expect(salesErrorText('taken')).toBe('被抢走了')
    expect(salesErrorText('full')).toBe('你手上已经有 15 个，先报结果或放回')
    expect(salesErrorText('empty')).toBe('池子里没有能给你的号码了')
    expect(salesErrorText('locked')).toBe('已经有其他 agent 约到了，不能再更新')
    expect(salesErrorText('not-seated')).toBe('要先坐下')
    expect(salesErrorText('leader-no-seat')).toBe('领导只管，不坐椅子')
    expect(salesErrorText('not-member')).toBe('你已经不是这间办公室的成员')
    expect(salesErrorText('totally-new')).toContain('totally-new')
  })
})

import { isSalesLeaderHash } from '@/lib/sales'
describe('deep link', () => {
  it('recognises #/sales-leader only', () => {
    expect(isSalesLeaderHash('#/sales-leader')).toBe(true)
    expect(isSalesLeaderHash('#sales-leader')).toBe(true)
    expect(isSalesLeaderHash('#/friends')).toBe(false)
    expect(isSalesLeaderHash('')).toBe(false)
  })
})

import { assignOptions, errorCodeOf, leaderLinkRoute } from '@/lib/sales'
describe('fix round 1', () => {
  it('leaderLinkRoute', () => {
    expect(leaderLinkRoute([{ id: 'a', name: '', role: 'agent' }, { id: 'b', name: '', role: 'leader' }])).toEqual({ name: 'salesLeader', officeId: 'b' })
    expect(leaderLinkRoute([{ id: 'a', name: '', role: 'agent' }])).toEqual({ name: 'offices' })
    expect(leaderLinkRoute(null)).toEqual({ name: 'offices' })
  })
  it('assignOptions puts the leader first', () => {
    const m = [{ uid: 'u1', name: 'A', removed: false }, { uid: 'u2', name: 'B', removed: true }]
    expect(assignOptions(m, 'L', '我自己')).toEqual([{ uid: 'L', name: '我自己' }, { uid: 'u1', name: 'A' }])
    expect(assignOptions(m, null, 'x')).toEqual([{ uid: 'u1', name: 'A' }])
  })
  it('errorCodeOf reads FunctionsHttpError.context (a Response)', async () => {
    const http = { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error: 'taken' }), { status: 409 }) }
    expect(await errorCodeOf(http)).toBe('taken')
    expect(await errorCodeOf({ context: new Response('<html>', { status: 502 }) })).toBe('server')
    expect(await errorCodeOf(new Error('Failed to fetch'))).toBe('network')
  })
})

describe('final fix wave helpers', () => {
  it('countLabel / leaderSeats put today’s numbers over the head', async () => {
    const { countLabel, leaderSeats } = await import('@/lib/sales')
    expect(countLabel('Ali', { took: 3, logged: 2 })).toBe('Ali · 拿3 记2')
    expect(countLabel('Ali', undefined)).toBe('Ali')
    expect(countLabel('Ali', { took: 1, logged: 0 }, true)).toBe('Ali · took 1 · logged 0')
    const seats = [
      { seat: 1, uid: 'u1', name: 'Ali' },
      { seat: 2, uid: null, name: null },
      { seat: 3, uid: 'u3', name: 'Bee' },
    ]
    expect(leaderSeats(seats, { u1: { took: 3, logged: 2 } })).toEqual([
      { seat: 1, name: 'Ali · 拿3 记2', me: false },
      { seat: 2, name: null, me: false },
      { seat: 3, name: 'Bee', me: false },
    ])
  })

  it('poolGrew: silent on the first poll, then only when the count goes up', async () => {
    const { poolGrew } = await import('@/lib/sales')
    expect(poolGrew(null, 3)).toBe(false)
    expect(poolGrew(2, 3)).toBe(true)
    expect(poolGrew(3, 3)).toBe(false)
    expect(poolGrew(3, 1)).toBe(false)
  })
})

import { exportFileName, exportRows, type MineItem } from '@/lib/sales'
import { crc32, xlsxBytes } from '@/lib/xlsx'
describe('Excel download', () => {
  const item = (over: Partial<MineItem> = {}): MineItem => ({
    id: 'a',
    project: 'Tower A',
    status: 'held',
    until: null,
    result: 'followup',
    followOn: '2026-12-05',
    apptAt: null,
    name: 'Ali',
    phone: '0123456789',
    ...over,
  })

  it('rows: header first, phone kept as text, appointment in MYT', () => {
    const rows = exportRows([item(), item({ id: 'b', result: 'appt', followOn: null, apptAt: Date.parse('2026-12-04T07:30:00Z'), status: 'locked' })])
    expect(rows[0]).toEqual(['名字', '电话', '项目', '结果', '跟进日期', '约见时间', '状态'])
    expect(rows[1]).toEqual(['Ali', '0123456789', 'Tower A', 'FOLLOWUP', '2026-12-05', '', '在我手上'])
    expect(rows[2][5]).toBe('2026-12-04 15:30')
    expect(rows[2][6]).toBe('已有其他 agent 约到了')
  })

  it('file names: one lead carries its name; all is by date', () => {
    const now = Date.parse('2026-12-03T20:00:00Z') // 12-04 in MYT
    expect(exportFileName(now)).toBe('leads-2026-12-04.xlsx')
    expect(exportFileName(now, item({ name: 'Ali bin Abu' }))).toBe('lead-Ali_bin_Abu-2026-12-04.xlsx')
  })

  it('crc32 matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })

  it('xlsx: a valid zip with the five parts, text cells escaped, leading 0 kept', () => {
    const bytes = xlsxBytes([['Name', 'Phone'], ['A&B <x>', '0123456789']])
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    /* 读回每一个文件：名字、大小、CRC 都对得上 */
    const files: Record<string, string> = {}
    let at = 0
    while (view.getUint32(at, true) === 0x04034b50) {
      const size = view.getUint32(at + 18, true)
      const nameLen = view.getUint16(at + 26, true)
      const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLen))
      const data = bytes.subarray(at + 30 + nameLen, at + 30 + nameLen + size)
      expect(crc32(data)).toBe(view.getUint32(at + 14, true))
      files[name] = new TextDecoder().decode(data)
      at += 30 + nameLen + size
    }
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
    ])
    const sheet = files['xl/worksheets/sheet1.xml']
    expect(sheet).toContain('A&amp;B &lt;x&gt;')
    expect(sheet).toContain('<c r="B2" t="inlineStr"><is><t xml:space="preserve">0123456789</t></is></c>')
    /* 中央目录的结尾记录在最后 22 个字节 */
    expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50)
    expect(view.getUint16(bytes.length - 22 + 10, true)).toBe(5)
  })
})

import { ptExpiryChoices, ptExpiryOfDate, ptLinkUrl, ptOfficeOf, ptTokenOf } from '@/lib/sales'
describe('part time link', () => {
  const tok = 'Ab_-0123456789abcdefghijklmnopqrstuvwxyzABCD'
  it('reads the token from #/pt/<token> only', () => {
    expect(ptTokenOf(`#/pt/${tok}`)).toBe(tok)
    expect(ptTokenOf(`#pt/${tok}/`)).toBe(tok)
    expect(ptTokenOf('#/pt/short')).toBeNull()
    expect(ptTokenOf(`#/sales-leader`)).toBeNull()
    expect(ptTokenOf(`#/pt/${tok}?x=1`)).toBeNull()
  })
  it('builds the link from the app address, dropping any query', () => {
    expect(ptLinkUrl(tok, 'https://app.example/rally/?_v=3#/sales-leader')).toBe(`https://app.example/rally/#/pt/${tok}`)
  })
  it('knows a part timer by app_metadata only', () => {
    expect(ptOfficeOf({ app_metadata: { sales_parttime: 'office-a' } })).toBe('office-a')
    expect(ptOfficeOf({ app_metadata: {} })).toBeNull()
    expect(ptOfficeOf(null)).toBeNull()
  })
  it('expiry: end of the MYT day, today / 3 / 7 / 30 days, or a picked date', () => {
    const now = new Date('2026-12-04T23:30:00+08:00').getTime()
    const c = ptExpiryChoices(now)
    expect(c.map((x) => x.days)).toEqual([0, 3, 7, 30])
    expect(c[0].at).toBe(new Date('2026-12-04T23:59:59+08:00').getTime())
    expect(c[1].at).toBe(new Date('2026-12-07T23:59:59+08:00').getTime())
    expect(ptExpiryOfDate('2026-12-10')).toBe(new Date('2026-12-10T23:59:59+08:00').getTime())
    expect(ptExpiryOfDate('')).toBeNull()
  })
})

import { apptDefault, takenText } from '@/lib/sales'

describe('APPT default and taken time (Malaysia time)', () => {
  it('APPT starts at the next quarter hour from now', () => {
    /* 2026-12-04 14:33 MYT = 06:33Z */
    expect(apptDefault(Date.parse('2026-12-04T06:33:10Z'))).toEqual({ date: '2026-12-04', time: '14:45' })
    expect(apptDefault(Date.parse('2026-12-04T06:45:00Z'))).toEqual({ date: '2026-12-04', time: '15:00' })
    /* 23:55 MYT rolls to the next day */
    expect(apptDefault(Date.parse('2026-12-04T15:55:00Z'))).toEqual({ date: '2026-12-05', time: '00:00' })
  })
  it('taken time reads MM-DD HH:mm', () => {
    expect(takenText(Date.parse('2026-12-04T06:33:10Z'))).toBe('12-04 14:33')
  })
})
