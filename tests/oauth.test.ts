import { describe, expect, it } from 'vitest'
import { enabledProviders, inAppBrowser } from '@/lib/oauth'
import { looksLikeAuthCallback, looksLikeRecovery } from '@/lib/supabase'

describe('一键登录', () => {
  it('只显示后台开了的', () => {
    expect(enabledProviders({ external: { google: true, apple: false, email: true } })).toEqual(['google'])
    expect(enabledProviders({ external: { google: true, apple: true } })).toEqual(['google', 'apple'])
    expect(enabledProviders(null)).toEqual([])
    expect(enabledProviders({})).toEqual([])
  })

  it('认得出 WhatsApp / Facebook / 微信 的内嵌浏览器', () => {
    expect(inAppBrowser('Mozilla/5.0 (iPhone) AppleWebKit Mobile/15E148 WhatsApp/2.24')).toBe(true)
    expect(inAppBrowser('Mozilla/5.0 (iPhone) [FBAN/FBIOS;FBAV/400.0]')).toBe(true)
    expect(inAppBrowser('Mozilla/5.0 (Linux; Android 14; wv) MicroMessenger/8.0')).toBe(true)
    expect(inAppBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Mobile Safari/604.1')).toBe(false)
    expect(inAppBrowser('Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36')).toBe(false)
  })

  it('Google / Apple 跳回来的地址会被当成登录回调，但不是重设密码', () => {
    const back = 'https://rally.example/?code=abc123'
    expect(looksLikeAuthCallback(back)).toBe(true)
    expect(looksLikeRecovery(back)).toBe(false)
  })
})
