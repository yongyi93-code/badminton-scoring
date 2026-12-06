import { useMemo, useState } from 'react'
import { useT } from '@/lib/i18n'
import { activeSessionOf, useApp } from '@/store/useApp'
import { Button, Field, Segmented, Sheet, cx, inputClass } from '@/components/ui'
import type { Gender } from '@/types'

/* ------------------------------------------------------------------ *
 * 加一个没装 App 的人
 *
 * 球员库拿掉之后，装了 App 的人各自注册、各自建自己、自己加入球局，
 * 没有人需要「翻一遍所有人」。但一晚上总有一两个临时来的客人 ——
 * 不给这条路，那场球就记不了分。
 *
 * 关键是「以前来过的」那一段：不给它，每周都会新建一个同名的人，
 * 他的 MMR 每次从零开始，球馆排行也会挂着一串重名的影子。
 * 这不是把球员库偷偷放回来 —— 这里只有无主的客人（装了 App 的人
 * 有自己的账号，永远不会出现在这），而且只在开局这一步出现。
 *
 * -------------------------------------------------------------------
 * 例外：开局的人可以直接拉球群里有账号的人
 *
 * 「装了 App 的人自己点进来」在现场常常太慢：阿明在路上，说一句
 * 「帮我加一下」，等他到了排场已经排过两轮。所以开局的人（只有他）
 * 多一段「球群里的人」，点一下就进名单，不用对方同意、不走审批。
 * 正在别的进行中球局里的人点不了 —— 一个人同一时间只能在一场里。
 * ------------------------------------------------------------------ */

export function AddGuest({
  open,
  onClose,
  exclude,
  onPick,
  members = false,
  sessionId,
}: {
  open: boolean
  onClose: () => void
  /** 已经在这场里的人，别再列出来 */
  exclude: string[]
  onPick: (playerId: string) => void
  /**
   * 开局的人才传 true：多出「球群里的人」那一段，可以直接拉有账号的人。
   * 选中的人同样走 onPick，由调用方决定怎么加（开局后用 hostAdd）。
   */
  members?: boolean
  /** 这一场的 id。认「他在别的局里」时要把这一场本身排除掉 */
  sessionId?: string
}) {
  const t = useT()
  const players = useApp((s) => s.players)
  const matches = useApp((s) => s.matches)
  const addPlayer = useApp((s) => s.addPlayer)
  const sessions = useApp((s) => s.sessions)
  const meId = useApp((s) => s.meId)
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [gender, setGender] = useState<Gender>('-')

  /** 无主 = 没人用账号认领过 = 没装 App 的客人 */
  const guests = useMemo(() => {
    const lastSeen = new Map<string, number>()
    for (const m of matches) {
      const at = m.endedAt ?? m.startedAt ?? 0
      for (const id of [...m.teamA, ...m.teamB]) {
        if (at > (lastSeen.get(id) ?? 0)) lastSeen.set(id, at)
      }
    }
    return players
      .filter((p) => !p.archived && !p.ownerId && !exclude.includes(p.id))
      .sort(
        (a, b) =>
          (lastSeen.get(b.id) ?? 0) - (lastSeen.get(a.id) ?? 0) ||
          b.createdAt - a.createdAt,
      )
  }, [players, matches, exclude])

  /*
   * 球群里有账号的人。最近跟我一起打过的排前面 —— 要拉的多半是熟人。
   * 别的局里正打着的也列出来（灰的，写着在哪），免得人以为他不在群里。
   */
  const accounts = useMemo(() => {
    if (!members) return []
    const lastWithMe = new Map<string, number>()
    for (const m of matches) {
      const all = [...m.teamA, ...m.teamB]
      if (!meId || !all.includes(meId)) continue
      const at = m.endedAt ?? m.startedAt ?? 0
      for (const id of all) if (at > (lastWithMe.get(id) ?? 0)) lastWithMe.set(id, at)
    }
    const q = query.trim().toLowerCase()
    return players
      .filter(
        (p) =>
          !p.archived &&
          !!p.ownerId &&
          !exclude.includes(p.id) &&
          (!q || p.name.toLowerCase().includes(q)),
      )
      .map((p) => {
        const busy = activeSessionOf(
          sessions.filter((x) => x.id !== sessionId),
          p.id,
        )
        return { p, busy }
      })
      .sort(
        (a, b) =>
          Number(!!a.busy) - Number(!!b.busy) ||
          (lastWithMe.get(b.p.id) ?? 0) - (lastWithMe.get(a.p.id) ?? 0) ||
          a.p.name.localeCompare(b.p.name),
      )
  }, [members, players, matches, sessions, sessionId, exclude, meId, query])

  const trimmed = name.trim()
  /* 重名的客人分不出谁是谁，挡在这里 —— 加完才发现有两个阿明就晚了 */
  const dupe = guests.some((p) => p.name === trimmed)

  function create() {
    if (!trimmed || dupe) return
    onPick(addPlayer(trimmed, gender).id)
    setName('')
    setGender('-')
    onClose()
  }

  return (
    <Sheet open={open} onClose={onClose} title={t('加一个人', 'Add someone')}>
      <div className="space-y-4">
        {members && (
          <div className="space-y-2">
            <p className="text-label font-semibold">{t('球群里的人', 'People in the club')}</p>
            <p className="text-ink-500 text-caption">
              {t(
                '你是开局的人，可以直接把他们加进来，不用等对方点、也不用审批。',
                'You started this session, so you can add them straight in — no need for them to tap or be approved.',
              )}
            </p>
            <input
              className={inputClass}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('搜名字', 'Search by name')}
            />
            {accounts.length === 0 ? (
              <p className="text-ink-500 text-caption">
                {query.trim()
                  ? t('没有这个名字的人。', 'Nobody by that name.')
                  : t('球群里有账号的人都已经在这一场了。', 'Everyone in the club with an account is already here.')}
              </p>
            ) : (
              <div className="max-h-[36vh] space-y-2 overflow-y-auto">
                {accounts.map(({ p, busy }) => (
                  <button
                    key={p.id}
                    disabled={!!busy}
                    onClick={() => {
                      onPick(p.id)
                      setQuery('')
                    }}
                    className={cx(
                      'border-line flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left',
                      busy ? 'opacity-50' : 'hover:bg-fill',
                    )}
                  >
                    <span className="min-w-0 truncate font-semibold">{p.name}</span>
                    <span className={cx('shrink-0 text-label', busy ? 'text-ink-500' : 'text-brand-600')}>
                      {busy
                        ? t(`在「${busy.venue || '别的局'}」里`, `At ${busy.venue || 'another session'}`)
                        : t('直接加', 'Add')}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {members && (
          <p className="border-line text-label border-t pt-4 font-semibold">
            {t('没装 App 的人', 'Someone without the app')}
          </p>
        )}

        <p className="text-ink-500 text-caption">
          {members
            ? t(
                '临时来的客人、不想装 App 的老球友，在这里填名字加进来。',
                'A guest, or a regular who would rather not install the app — add them by name here.',
              )
            : t(
                '装了 App 的球友自己就能加进来 —— 这里加的是没装的：临时来的客人、不想装的老球友。',
                'People with the app join by themselves. Add someone here only if they do not have it — a guest, or a regular who would rather not install it.',
              )}
        </p>

        <Field label={t('名字', 'Name')}>
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('例如 阿明', 'e.g. Alvin')}
            onKeyDown={(e) => e.key === 'Enter' && create()}
          />
        </Field>
        {dupe && (
          <p className="text-warning-600 text-caption">
            {t(
              '已经有一个同名的客人了 —— 在下面点他，别再建一个，不然战绩会分成两份',
              'A guest with that name already exists — tap them below instead, or their record gets split in two',
            )}
          </p>
        )}

        <Field
          label={t('性别', 'Gender')}
          hint={t('混双排场要用；不填也能打，只是排混双时会跳过他', 'Used for mixed doubles; leave it blank and mixed rounds skip them')}
        >
          <Segmented
            value={gender}
            onChange={setGender}
            options={[
              { value: 'M', label: t('男', 'Male') },
              { value: 'F', label: t('女', 'Female') },
              { value: '-', label: t('不填', 'Skip') },
            ]}
          />
        </Field>

        <Button variant="primary" block onClick={create} disabled={!trimmed || dupe}>
          {t('加进来', 'Add')}
        </Button>

        {guests.length > 0 && (
          <div className="border-line border-t pt-4">
            <p className="text-ink-500 mb-2 text-label">
              {t('以前来过的', 'Been here before')}
            </p>
            <div className="max-h-[40vh] space-y-2 overflow-y-auto">
              {guests.map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    onPick(p.id)
                    onClose()
                  }}
                  className="border-line hover:bg-fill flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left"
                >
                  <span className="truncate font-semibold">{p.name}</span>
                  <span className="text-brand-600 shrink-0 text-label">
                    {t('加进来', 'Add')}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Sheet>
  )
}
