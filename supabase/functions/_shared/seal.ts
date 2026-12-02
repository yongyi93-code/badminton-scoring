/* ------------------------------------------------------------------ *
 * 销售部：客户名字和号码在库里只存密文
 *
 *   seal / unseal   AES-GCM，每次随机 12 字节 IV，存成 base64url 的 `iv.ct`
 *   phoneHash       HMAC-SHA256（十六进制）of `office|规范化的号码`：
 *                   同一个办公室里认重复号码用，不用解密
 *
 * 钥匙是函数的 secret SALES_KEY（一串 32+ 字符的随机字符串）。
 * AES 钥匙 = SHA-256(SALES_KEY)；HMAC 直接用 SALES_KEY 的字节。
 * 换了 SALES_KEY 旧的密文就解不开了 —— 别换。
 *
 * 只用 Web Crypto，不 import npm 的东西：vitest 和 Deno 都直接载它。
 * ------------------------------------------------------------------ */

import { normalizePhone } from './sales.ts'

const enc = new TextEncoder()
const dec = new TextDecoder()

function b64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const b = s.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const aesKeys = new Map<string, Promise<CryptoKey>>()
function aesKey(key: string): Promise<CryptoKey> {
  let k = aesKeys.get(key)
  if (!k) {
    k = crypto.subtle
      .digest('SHA-256', enc.encode(key))
      .then((raw) => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']))
    aesKeys.set(key, k)
  }
  return k
}

const hmacKeys = new Map<string, Promise<CryptoKey>>()
function hmacKey(key: string): Promise<CryptoKey> {
  let k = hmacKeys.get(key)
  if (!k) {
    k = crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    hmacKeys.set(key, k)
  }
  return k
}

export async function seal(text: string, key: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(key), enc.encode(text))
  return `${b64url(iv)}.${b64url(new Uint8Array(ct))}`
}

/** 解不开（格式不对、钥匙不对、被改过）就抛错 */
export async function unseal(s: string, key: string): Promise<string> {
  const [iv, ct] = String(s).split('.')
  if (!iv || !ct) throw new Error('密文格式不对')
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64url(iv) },
    await aesKey(key),
    fromB64url(ct),
  )
  return dec.decode(pt)
}

export async function phoneHash(office: string, phone: string, key: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(key), enc.encode(office + '|' + normalizePhone(phone)))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
