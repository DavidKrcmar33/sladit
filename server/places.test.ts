import { describe, expect, it, vi } from 'vitest'
import type { ActionResource, OwnedPerson } from '@/contract/api'
import { CALENDAR_CIRCLE } from '@/core/compose'
import type { Proposal, SourceContent } from '@/core/schema'
import { browser, testServer } from './testing'

/**
 * Místa: místo akce, místa bloků z podkladu a z Google Kalendáře a doba cesty mezi nimi.
 * Kdo má schůzku v Praze do 13:00, nestihne pivo v Brně ve 14:00.
 */

const details = {
  name: 'Pivo',
  from: '2026-11-24',
  to: '2026-11-24',
  durationMinutes: 120,
  windowStart: '12:00',
  windowEnd: '20:00',
}

function content(shifts: SourceContent['shifts']): SourceContent {
  return {
    circle: 'Práce',
    coverage: [{ from: '2026-11-16', to: '2026-12-06' }],
    shifts,
    warnings: [],
    parity: { calendar: false, anchors: [] },
  }
}

/** Evina schůzka v Praze, jinak volno. Anna má volno celé. */
const meeting = {
  date: '2026-11-24',
  start: '12:00',
  end: '13:00',
  label: 'Schůzka',
  raw: '',
  uncertain: false,
  location: 'Praha',
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

async function read(user: ReturnType<typeof browser>, text: string) {
  const { people } = await json<{ people: OwnedPerson[] }>(await user.get('/api/people'))
  return json<{ person: OwnedPerson }>(
    await user.send('POST', `/api/people/${people[0].id}/readings`, {
      from: '2026-11-23',
      to: '2026-11-29',
      files: [{ id: 'f', name: 'rozpis.txt', kind: 'text' }],
      parts: [{ part: { text }, notes: [] }],
    }),
  )
}

async function setup(location: string | undefined) {
  const estimateTravel = vi.fn(async (pairs: { from: string; to: string }[]) =>
    pairs.map((pair) => ({ ...pair, minutes: pair.from === 'Praha' ? 150 : null })),
  )
  const server = await testServer(
    {},
    async ({ sources }) =>
      JSON.stringify(sources).includes('Praha') ? content([meeting]) : content([]),
    () => new Date('2026-11-19T12:00:00Z'),
    undefined,
    undefined,
    estimateTravel,
  )
  const anna = browser(server.app)
  const eva = browser(server.app)
  await anna.login('anna@example.com', 'Anna')
  await eva.login('eva@example.com', 'Eva')
  const { url } = await json<{ url: string }>(await anna.send('POST', '/api/friends/invites'))
  await eva.send('POST', `/api/invites/${new URL(url).pathname.split('/').at(-1)}/accept`)
  const evaId = (await json<{ user: { id: string } }>(await eva.get('/api/me'))).user.id
  await read(anna, 'volno')
  const evaRead = await read(eva, 'schůzka Praha')
  const { action } = await json<{ action: ActionResource }>(
    await anna.send('POST', '/api/actions', {
      details: { ...details, ...(location ? { location } : {}) },
      inviteUserIds: [evaId],
    }),
  )
  await eva.send('POST', `/api/actions/${action.id}/response`, { accept: true })
  const slotsOf = async () =>
    (await json<{ slots: Proposal[] }>(await anna.get(`/api/actions/${action.id}/days/2026-11-24`)))
      .slots
  const evaPerson = action.others[0]?.id
  return { ...server, anna, eva, action, slotsOf, estimateTravel, evaRead, evaPerson }
}

describe('místa a cesta', () => {
  it('keeps the place of a block for its owner and of the action for everyone', async () => {
    const { evaRead, action, eva } = await setup('Brno, Zelňák')
    expect(evaRead.person.sources[0].shifts[0].location).toBe('Praha')
    expect(action.details.location).toBe('Brno, Zelňák')
    const actions = await json<{ actions: ActionResource[] }>(await eva.get('/api/actions'))
    expect(actions.actions[0].details.location).toBe('Brno, Zelňák')
  })

  it('does not let someone come from a meeting in another city in time', async () => {
    const { anna, action, slotsOf, estimateTravel } = await setup('Brno, Zelňák')
    const slots = await slotsOf()
    const count = (start: string) => slots.find((slot) => slot.start === start)!.available.length
    // Schůzka končí ve 13:00, cesta z Prahy trvá 150 minut: až od 15:30 můžou oba.
    expect(count('14:00')).toBe(1)
    expect(count('15:00')).toBe(1)
    expect(count('15:30')).toBe(2)
    expect(estimateTravel).toHaveBeenCalledTimes(1)
    expect(estimateTravel.mock.calls[0][0]).toEqual([{ from: 'Praha', to: 'Brno, Zelňák' }])

    // Odhad je uložený, podruhé se model neptá. Návrhy z pohledu počítají stejně.
    const view = await json<{ view: { proposals: Proposal[] } }>(
      await anna.get(`/api/actions/${action.id}/view`),
    )
    expect(view.view.proposals[0]).toMatchObject({ start: '15:30' })
    // Kde Eva je, Anna nevidí: ven jde jen „může / nemůže“.
    expect(JSON.stringify(view)).not.toContain('Praha')
    expect(JSON.stringify(slots)).not.toContain('Praha')
    expect(estimateTravel).toHaveBeenCalledTimes(1)
  })

  it('uses the default buffer without a place of the action', async () => {
    const { slotsOf, estimateTravel } = await setup(undefined)
    const slots = await slotsOf()
    expect(slots.find((slot) => slot.start === '14:00')!.available).toHaveLength(2)
    expect(estimateTravel).not.toHaveBeenCalled()
  })

  it('takes places of events from Google Calendar, without their titles', async () => {
    const { eva, calendar } = await setup('Brno, Zelňák')
    calendar.busy.set('eva@example.com', [
      { start: '2026-11-25T09:00:00Z', end: '2026-11-25T10:00:00Z', location: 'Ostrava' },
    ])
    const start = await eva.get('/api/calendar/connect')
    const consent = new URL(start.headers.get('location')!)
    const approve = await eva.request(
      `/api/auth/fake-google/calendar/approve?${new URLSearchParams({
        state: consent.searchParams.get('state')!,
        login_hint: consent.searchParams.get('login_hint')!,
      })}`,
    )
    const callback = new URL(approve.headers.get('location')!)
    await eva.request(`${callback.pathname}${callback.search}`)
    const { people } = await json<{ people: OwnedPerson[] }>(await eva.get('/api/people'))
    const fromCalendar = people[0].sources.find((source) => source.circle === CALENDAR_CIRCLE)
    expect(fromCalendar?.shifts).toEqual([
      expect.objectContaining({
        start: '10:00',
        end: '11:00',
        label: 'Kalendář',
        location: 'Ostrava',
      }),
    ])
  })
})
