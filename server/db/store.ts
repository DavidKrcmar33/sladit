import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type {
  ActionInvite,
  ActionResource,
  ConfirmedSlot,
  Friend,
  Group,
  InviteLink,
  InvitePreview,
  OwnedPerson,
  PollCandidate,
  SlotResponse,
  SlotResponseRequest,
  User,
  Vote,
} from '@/contract/api'
import {
  DateRangeSchema,
  DayOverrideSchema,
  ParitySchema,
  ShiftSchema,
  SourceFileSchema,
  SourceQuestionSchema,
  type ActionDetails,
  type DayOverride,
  type Shift,
  type Source,
} from '@/core/schema'
import { CALENDAR_CIRCLE } from '@/core/compose'
import { SourceAnswerSchema, type SourceAnswer } from '@/core/review'
import { ReviewBasisSchema, type BuiltSource, type ReviewBasis } from '@/llm/review'
import type { Db } from './db'

/**
 * Všechny dotazy do databáze na jednom místě. Každá metoda, která čte nebo mění data člověka
 * nebo akce, dostává id přihlášeného a do dotazu ho dává jako podmínku. Cizí data tak nejde
 * přečíst ani změnit, ani když by trasa zapomněla na kontrolu.
 *
 * Jediná výjimka je `actionForView`: vrací rozpisy všech účastníků akce, aby server spočítal
 * návrhy. Smí ji volat jen výpočet pohledu (server/view.ts), který ven pustí jen tři stavy dne.
 */

/** Nejvíc členů ve skupině. Pozvánka je odkaz, který se může dostat dál, než měl. */
export const MAX_GROUP_MEMBERS = 50

/** Žádost o přátelství platí 30 dní, pak se už neukazuje. */
const FRIEND_REQUEST_DAYS = 30
/** Nejvíc žádostí o přátelství od jednoho člověka za 24 hodin, proti obtěžování. */
export const MAX_FRIEND_REQUESTS_PER_DAY = 20
const DAY_MS = 24 * 60 * 60 * 1000

/** Nejvíc uložených odpovědí u jednoho podkladu. Starší se zahodí, novější je přepíšou stejně. */
const MAX_ANSWERS = 100

/** Člověk v akci i s rozpisem. Jen pro výpočet na serveru, nikdy se neposílá celý ven. */
export interface ViewPerson extends OwnedPerson {
  ownerId: string
}

const SourceRowSchema = z.object({
  id: z.string(),
  person_id: z.string(),
  circle: z.string(),
  files: z.array(SourceFileSchema),
  coverage: z.array(DateRangeSchema),
  shifts: z.array(ShiftSchema),
  warnings: z.array(z.string()),
  parity: ParitySchema,
  questions: z.array(SourceQuestionSchema).default([]),
  /** Poznámky ke čtení, které vlastník skryl (migrace 010). */
  dismissed_warnings: z.array(z.string()).default([]),
  /** Podklad má uložené čtení, takže se k němu jde doptat (migrace 005). */
  reviewable: z.boolean().default(false),
})

const SOURCE_COLUMNS =
  's.id, s.person_id, s.circle, s.files, s.coverage, s.shifts, s.warnings, s.parity, s.questions, s.dismissed_warnings, s.basis is not null as reviewable'

interface PersonRow {
  id: string
  name: string
  is_self: boolean
}

interface ActionRow {
  id: string
  owner_id: string
  organizer_name: string | null
  my_status: string | null
  name: string
  date_from: string
  date_to: string
  duration_minutes: number
  window_start: string
  window_end: string
  confirmed_date: string | null
  confirmed_start: string | null
  confirmed_end: string | null
  in_my_calendar: boolean | null
  my_slot_response: string | null
  my_reminded_at: Date | string | null
  preferred_start: string | null
  weekend_window_start: string | null
  weekend_window_end: string | null
  min_people: number | null
  location: string | null
  poll_deadline: Date | string | null
}

interface ParticipantRow {
  action_id: string
  id: string
  name: string
  owner_id: string
  is_self: boolean
}

interface InviteRow {
  id: string
  created_at: Date | string
  expires_at: Date | string
}

/** Akce viditelné uživateli: jeho vlastní a ty, kam je pozvaný a pozvánku neodmítl. */
const VISIBLE_ACTION = `(a.owner_id = $1 or exists (
  select 1 from action_invites ai
  where ai.action_id = a.id and ai.user_id = $1 and ai.status in ('invited', 'accepted')))`

const ACTION_COLUMNS = `a.*,
  (select name from people where owner_id = a.owner_id and is_self) as organizer_name,
  (select status from action_invites where action_id = a.id and user_id = $1) as my_status,
  (select slot_response from action_invites where action_id = a.id and user_id = $1) as my_slot_response,
  (select reminded_at from action_invites where action_id = a.id and user_id = $1) as my_reminded_at,
  exists (select 1 from calendar_events ce where ce.action_id = a.id and ce.user_id = $1) as in_my_calendar`

/** Dvojice v tabulce přátel: menší id první. */
function pair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a]
}

function json(value: unknown): string {
  return JSON.stringify(value)
}

/** JSON se seřazenými klíči. Postgres v jsonb pořadí klíčů mění, porovnání na něm nesmí záviset. */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  )
}

function toSource(row: unknown): Source {
  const { id, circle, files, coverage, shifts, warnings, parity, questions, reviewable } =
    SourceRowSchema.parse(row)
  const dismissed = new Set(SourceRowSchema.parse(row).dismissed_warnings)
  return {
    id,
    circle,
    files,
    coverage,
    shifts,
    warnings: warnings.filter((warning) => !dismissed.has(warning)),
    parity,
    ...(reviewable ? { questions } : {}),
  }
}

function isoTime(value: Date | string): string {
  return new Date(value).toISOString()
}

function toInvite(row: InviteRow): InviteLink {
  return { id: row.id, createdAt: isoTime(row.created_at), expiresAt: isoTime(row.expires_at) }
}

function toDetails(row: ActionRow): ActionDetails {
  return {
    name: row.name,
    from: row.date_from,
    to: row.date_to,
    durationMinutes: row.duration_minutes,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    ...(row.preferred_start ? { preferredStart: row.preferred_start } : {}),
    ...(row.weekend_window_start && row.weekend_window_end
      ? { weekendWindowStart: row.weekend_window_start, weekendWindowEnd: row.weekend_window_end }
      : {}),
    ...(row.min_people ? { minPeople: row.min_people } : {}),
    ...(row.location ? { location: row.location } : {}),
  }
}

/** Volitelná pole akce v pořadí sloupců preferred_start, weekend_window_*, min_people, location. */
function extraDetails(details: ActionDetails): (string | number | null)[] {
  return [
    details.preferredStart ?? null,
    details.weekendWindowStart ?? null,
    details.weekendWindowEnd ?? null,
    details.minPeople ?? null,
    details.location || null,
  ]
}

/** Připojený Google Kalendář jednoho uživatele. Token je zašifrovaný (server/crypto.ts). */
export interface CalendarConnection {
  userId: string
  refreshToken: string
  canWrite: boolean
  autoWrite: boolean
  status: 'ok' | 'expired'
  appCalendarId: string | null
  syncedAt: string | null
}

interface CalendarRow {
  user_id: string
  refresh_token: string
  can_write: boolean
  auto_write: boolean
  status: 'ok' | 'expired'
  app_calendar_id: string | null
  synced_at: Date | string | null
}

function toConnection(row: CalendarRow): CalendarConnection {
  return {
    userId: row.user_id,
    refreshToken: row.refresh_token,
    canWrite: row.can_write,
    autoWrite: row.auto_write,
    status: row.status,
    appCalendarId: row.app_calendar_id,
    syncedAt: row.synced_at ? isoTime(row.synced_at) : null,
  }
}

/** Obsazenost z kalendáře jako zdroj rozpisu (okruh, který jen přidává „nemůže“). */
function calendarSource(busy: unknown): Source {
  return {
    id: 'google-kalendar',
    circle: CALENDAR_CIRCLE,
    files: [],
    coverage: [],
    shifts: z.array(ShiftSchema).parse(busy),
    warnings: [],
    parity: { calendar: false, anchors: [] },
  }
}

/** Odpověď na termín z databáze (`not_going`) do tvaru API (`not-going`). Bez odpovědi `pending`. */
function toSlotResponse(value: string | null): SlotResponse {
  if (value === 'going' || value === 'counter') return value
  return value === 'not_going' ? 'not-going' : 'pending'
}

/** Vynuluje odpovědi na termín. Kdo termín navrhl (přijatý protinávrh), ten rovnou jde. */
async function resetSlotResponses(tx: Db, actionId: string, goingUserId: string | null) {
  await tx.query(
    `update action_invites set slot_response = case when user_id = $2 then 'going' end,
       counter_date = null, counter_start = null, counter_end = null
     where action_id = $1`,
    [actionId, goingUserId],
  )
}

function toConfirmed(row: ActionRow): ConfirmedSlot | null {
  return row.confirmed_date && row.confirmed_start && row.confirmed_end
    ? { date: row.confirmed_date, start: row.confirmed_start, end: row.confirmed_end }
    : null
}

/** `now` jsou hodiny aplikace, stejné jako v createApp, aby testy s pevným časem platily i v SQL. */
export function createStore(db: Db, now: () => Date = () => new Date()) {
  /** Doplní lidem zdroje a ruční úpravy. Volající odpovídá za to, že lidi smí vidět. */
  async function withSchedules<T extends PersonRow>(
    rows: T[],
  ): Promise<(T & Pick<OwnedPerson, 'sources' | 'overrides'>)[]> {
    if (rows.length === 0) return []
    const ids = rows.map((row) => row.id)
    const sources = await db.query(
      `select ${SOURCE_COLUMNS} from sources s where s.person_id = any($1) order by s.position`,
      [ids],
    )
    const overrides = await db.query<{ person_id: string; date: string; shifts: unknown }>(
      'select person_id, date, shifts from day_overrides where person_id = any($1) order by date',
      [ids],
    )
    // Obsazenost z připojeného kalendáře. Jen u člověka „sám za sebe“ a jen platná.
    const calendars = await db.query<{ person_id: string; busy: unknown }>(
      `select p.id as person_id, c.busy from calendar_connections c
       join people p on p.owner_id = c.user_id and p.is_self
       where p.id = any($1) and c.status = 'ok' and jsonb_array_length(c.busy) > 0`,
      [ids],
    )
    return rows.map((row) => ({
      ...row,
      sources: [
        ...sources
          .filter((source) => source.person_id === row.id)
          .map((source) => toSource(source)),
        ...calendars
          .filter((calendar) => calendar.person_id === row.id)
          .map((calendar) => calendarSource(calendar.busy)),
      ],
      overrides: overrides
        .filter((override) => override.person_id === row.id)
        .map((override) =>
          DayOverrideSchema.parse({ date: override.date, shifts: override.shifts }),
        ),
    }))
  }

  async function peopleOf(ownerId: string, onlyIds?: string[]): Promise<OwnedPerson[]> {
    const rows = await db.query<PersonRow>(
      onlyIds
        ? 'select id, name, is_self from people where owner_id = $1 and id = any($2) order by is_self desc, position'
        : 'select id, name, is_self from people where owner_id = $1 order by is_self desc, position',
      onlyIds ? [ownerId, onlyIds] : [ownerId],
    )
    return (await withSchedules(rows)).map(({ id, name, is_self, sources, overrides }) => ({
      id,
      name,
      isSelf: is_self,
      sources,
      overrides,
    }))
  }

  async function personOf(ownerId: string, personId: string): Promise<OwnedPerson | null> {
    const [person] = await peopleOf(ownerId, [personId])
    return person ?? null
  }

  /** Účastníci akcí v pořadí: organizátor sám za sebe, pak ti, kdo pozvánku přijali. */
  async function participantsOf(actionIds: string[]): Promise<Map<string, ParticipantRow[]>> {
    const rows = await db.query<ParticipantRow>(
      `select action_id, id, name, owner_id, is_self from (
         select a.id as action_id, p.id, p.name, p.owner_id, p.is_self, 0 as part, 0 as position
         from actions a join people p on p.owner_id = a.owner_id and p.is_self
         where a.id = any($1)
         union all
         select ai.action_id, p.id, p.name, p.owner_id, p.is_self, 1, ai.position
         from action_invites ai join people p on p.owner_id = ai.user_id and p.is_self
         where ai.action_id = any($1) and ai.status = 'accepted'
       ) as participants order by action_id, part, position`,
      [actionIds],
    )
    const byAction = new Map<string, ParticipantRow[]>()
    for (const row of rows)
      byAction.set(row.action_id, [...(byAction.get(row.action_id) ?? []), row])
    return byAction
  }

  async function invitesOf(actionIds: string[]): Promise<Map<string, ActionInvite[]>> {
    const rows = await db.query<{
      action_id: string
      user_id: string
      name: string
      status: string
      slot_response: string | null
      counter_date: string | null
      counter_start: string | null
      counter_end: string | null
      required: boolean
      has_schedule: boolean
    }>(
      `select ai.action_id, ai.user_id, p.name, ai.status, ai.slot_response,
         ai.counter_date, ai.counter_start, ai.counter_end, ai.required,
         (exists (select 1 from sources s where s.person_id = p.id)
           or exists (select 1 from day_overrides o where o.person_id = p.id)) as has_schedule
       from action_invites ai join people p on p.owner_id = ai.user_id and p.is_self
       where ai.action_id = any($1) order by ai.position`,
      [actionIds],
    )
    const byAction = new Map<string, ActionInvite[]>()
    for (const row of rows) {
      const invite: ActionInvite = {
        userId: row.user_id,
        name: row.name,
        status: row.status as ActionInvite['status'],
        slot: toSlotResponse(row.slot_response),
        counter:
          row.counter_date && row.counter_start && row.counter_end
            ? { date: row.counter_date, start: row.counter_start, end: row.counter_end }
            : null,
        required: row.required,
        hasSchedule: row.has_schedule,
      }
      byAction.set(row.action_id, [...(byAction.get(row.action_id) ?? []), invite])
    }
    return byAction
  }

  function toResource(
    viewerId: string,
    row: ActionRow,
    participants: ParticipantRow[],
    invites: ActionInvite[],
    links: InviteLink[] = [],
    candidates: PollCandidate[] = [],
  ): ActionResource {
    const isOrganizer = row.owner_id === viewerId
    const confirmed = toConfirmed(row)
    const accepted = isOrganizer ? false : row.my_status === 'accepted'
    return {
      id: row.id,
      details: toDetails(row),
      participantIds: participants.map((person) => person.id),
      // O lidech, které přihlášený nevlastní, se dozví jen jméno.
      others: participants
        .filter((person) => person.owner_id !== viewerId)
        .map((person) => ({ id: person.id, name: person.name })),
      isOrganizer,
      organizerName: row.organizer_name ?? '',
      myStatus: isOrganizer ? 'organizer' : accepted ? 'accepted' : 'invited',
      invites,
      confirmed,
      mySlot: confirmed && accepted ? toSlotResponse(row.my_slot_response) : null,
      // Domluveno: termín je navržený, na pozvánku nikdo nečeká a kdo ji přijal, ten jde.
      agreed:
        confirmed !== null &&
        invites.every(
          (invite) =>
            invite.status === 'declined' ||
            (invite.status === 'accepted' && invite.slot === 'going'),
        ),
      inMyCalendar: row.in_my_calendar ?? false,
      links: isOrganizer ? links : [],
      poll:
        candidates.length > 0
          ? {
              deadline: row.poll_deadline ? isoTime(row.poll_deadline) : null,
              candidates: candidates.map((candidate) => ({
                ...candidate,
                myVote: candidate.votes.find((vote) => vote.userId === viewerId)?.vote ?? null,
              })),
            }
          : null,
      remindedAt: !isOrganizer && row.my_reminded_at ? isoTime(row.my_reminded_at) : null,
    }
  }

  /** Termíny v hlasování a hlasy. Hlasy vidí všichni účastníci, jsou to jejich odpovědi. */
  async function candidatesOf(actionIds: string[]): Promise<Map<string, PollCandidate[]>> {
    const candidates = await db.query<{
      id: string
      action_id: string
      date: string
      start_time: string
      end_time: string
    }>(
      `select id, action_id, date, start_time, end_time from action_candidates
       where action_id = any($1) order by position`,
      [actionIds],
    )
    const votes = await db.query<{
      candidate_id: string
      user_id: string
      name: string
      vote: Vote
    }>(
      `select v.candidate_id, v.user_id, p.name, v.vote from candidate_votes v
       join people p on p.owner_id = v.user_id and p.is_self
       where v.candidate_id = any($1) order by p.name`,
      [candidates.map((candidate) => candidate.id)],
    )
    const result = new Map<string, PollCandidate[]>()
    for (const candidate of candidates) {
      const item: PollCandidate = {
        id: candidate.id,
        date: candidate.date,
        start: candidate.start_time,
        end: candidate.end_time,
        votes: votes
          .filter((vote) => vote.candidate_id === candidate.id)
          .map((vote) => ({ userId: vote.user_id, name: vote.name, vote: vote.vote })),
        myVote: null,
      }
      result.set(candidate.action_id, [...(result.get(candidate.action_id) ?? []), item])
    }
    return result
  }

  /** Platné odkazy do akcí, které uživatel pořádá. */
  async function linksOf(
    viewerId: string,
    actionIds: string[],
  ): Promise<Map<string, InviteLink[]>> {
    const rows = await db.query<InviteRow & { action_id: string }>(
      `select id, action_id, created_at, expires_at from action_links
       where action_id = any($2) and created_by = $1 and revoked_at is null and expires_at > $3
       order by created_at`,
      [viewerId, actionIds, now().toISOString()],
    )
    const result = new Map<string, InviteLink[]>()
    for (const row of rows) {
      result.set(row.action_id, [...(result.get(row.action_id) ?? []), toInvite(row)])
    }
    return result
  }

  async function actionsOf(viewerId: string, onlyId?: string): Promise<ActionResource[]> {
    const rows = await db.query<ActionRow>(
      onlyId
        ? `select ${ACTION_COLUMNS} from actions a where ${VISIBLE_ACTION} and a.id = $2`
        : `select ${ACTION_COLUMNS} from actions a where ${VISIBLE_ACTION} order by a.position`,
      onlyId ? [viewerId, onlyId] : [viewerId],
    )
    if (rows.length === 0) return []
    const ids = rows.map((row) => row.id)
    const [participants, invites, links, candidates] = await Promise.all([
      participantsOf(ids),
      invitesOf(ids),
      linksOf(viewerId, ids),
      candidatesOf(ids),
    ])
    return rows.map((row) =>
      toResource(
        viewerId,
        row,
        participants.get(row.id) ?? [],
        invites.get(row.id) ?? [],
        links.get(row.id) ?? [],
        candidates.get(row.id) ?? [],
      ),
    )
  }

  async function isMember(tx: Db, userId: string, groupId: string, role?: 'owner') {
    const rows = await tx.query(
      role
        ? "select 1 from memberships where user_id = $1 and group_id = $2 and role = 'owner'"
        : 'select 1 from memberships where user_id = $1 and group_id = $2',
      [userId, groupId],
    )
    return rows.length > 0
  }

  /** Koho smí uživatel pozvat do akce: přátele a lidi ze skupin, kde je sám členem. */
  async function contactsAmong(tx: Db, userId: string, candidates: string[]): Promise<Set<string>> {
    if (candidates.length === 0) return new Set()
    const rows = await tx.query<{ id: string }>(
      `select u.id from users u where u.id = any($2) and u.id <> $1 and (
         exists (select 1 from friendships f
                 where (f.user_a = $1 and f.user_b = u.id) or (f.user_b = $1 and f.user_a = u.id))
         or exists (select 1 from memberships m1 join memberships m2 on m2.group_id = m1.group_id
                    where m1.user_id = $1 and m2.user_id = u.id))`,
      [userId, candidates],
    )
    return new Set(rows.map((row) => row.id))
  }

  /** Pozve lidi do akce. Kdo pozvánku dřív odmítl, dostane ji znovu. */
  async function invite(tx: Db, actionId: string, userIds: string[]) {
    for (const userId of userIds) {
      await tx.query(
        `insert into action_invites (action_id, user_id, status) values ($1, $2, 'invited')
         on conflict (action_id, user_id) do update set status = 'invited', responded_at = null,
           slot_response = null, counter_date = null, counter_start = null, counter_end = null
         where action_invites.status = 'declined'`,
        [actionId, userId],
      )
    }
  }

  /** Odchod ze skupiny. Zakladatel předá skupinu nejstaršímu členovi, poslední člen ji smaže. */
  async function leave(tx: Db, userId: string, groupId: string): Promise<boolean> {
    const [membership] = await tx.query<{ role: string }>(
      'delete from memberships where user_id = $1 and group_id = $2 returning role',
      [userId, groupId],
    )
    if (!membership) return false
    if (membership.role === 'owner') {
      const [next] = await tx.query(
        `update memberships set role = 'owner'
         where (group_id, user_id) = (select group_id, user_id from memberships where group_id = $1 order by position limit 1)
         returning user_id`,
        [groupId],
      )
      if (!next) await tx.query('delete from groups where id = $1', [groupId])
    }
    return true
  }

  async function groupsOf(userId: string, now: Date, onlyId?: string): Promise<Group[]> {
    const groups = await db.query<{ id: string; name: string; role: string }>(
      `select g.id, g.name, m.role from groups g join memberships m on m.group_id = g.id
       where m.user_id = $1 ${onlyId ? 'and g.id = $2' : ''} order by g.position`,
      onlyId ? [userId, onlyId] : [userId],
    )
    if (groups.length === 0) return []
    const ids = groups.map((group) => group.id)
    const members = await db.query<{
      group_id: string
      user_id: string
      role: string
      name: string
      email: string
    }>(
      `select m.group_id, m.user_id, m.role, p.name, u.email from memberships m
       join people p on p.owner_id = m.user_id and p.is_self
       join users u on u.id = m.user_id
       where m.group_id = any($1) order by m.position`,
      [ids],
    )
    // Pozvánky vidí jen zakladatel.
    const owned = groups.filter((group) => group.role === 'owner').map((group) => group.id)
    const invites = await db.query<InviteRow & { group_id: string }>(
      `select id, group_id, created_at, expires_at from invites
       where group_id = any($1) and revoked_at is null and expires_at > $2 order by created_at`,
      [owned, now.toISOString()],
    )
    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      isOwner: group.role === 'owner',
      members: members
        .filter((member) => member.group_id === group.id)
        .map((member) => ({
          userId: member.user_id,
          name: member.name,
          email: member.email,
          isOwner: member.role === 'owner',
          isYou: member.user_id === userId,
        })),
      invites: invites.filter((item) => item.group_id === group.id).map((item) => toInvite(item)),
    }))
  }

  async function friendsOf(userId: string, now: Date) {
    const since = new Date(now.getTime() - FRIEND_REQUEST_DAYS * DAY_MS).toISOString()
    const friends = await db.query<Friend>(
      `select p.owner_id as "userId", p.name, u.email from friendships f
       join people p on p.is_self and p.owner_id = case when f.user_a = $1 then f.user_b else f.user_a end
       join users u on u.id = p.owner_id
       where f.user_a = $1 or f.user_b = $1 order by p.name`,
      [userId],
    )
    const invites = await db.query<InviteRow>(
      `select id, created_at, expires_at from friend_invites
       where created_by = $1 and revoked_at is null and expires_at > $2 order by created_at`,
      [userId, now.toISOString()],
    )
    // Žádosti pro můj e-mail, kromě lidí, se kterými už přátelé jsme (třeba přes odkaz).
    const incoming = await db.query<{
      id: string
      from_name: string
      from_email: string
      created_at: Date | string
    }>(
      `select r.id, p.name as from_name, u.email as from_email, r.created_at
       from friend_requests r
       join users me on me.id = $1
       join users u on u.id = r.from_user
       join people p on p.owner_id = r.from_user and p.is_self
       where r.to_email = lower(me.email) and r.created_at > $2
         and not exists (select 1 from friendships f
                         where (f.user_a = $1 and f.user_b = r.from_user)
                            or (f.user_b = $1 and f.user_a = r.from_user))
       order by r.created_at`,
      [userId, since],
    )
    const outgoing = await db.query<{ id: string; to_email: string; created_at: Date | string }>(
      `select id, to_email, created_at from friend_requests
       where from_user = $1 and created_at > $2 order by created_at`,
      [userId, since],
    )
    return {
      friends,
      invites: invites.map((row) => toInvite(row)),
      incoming: incoming.map((row) => ({
        id: row.id,
        fromName: row.from_name,
        fromEmail: row.from_email,
        createdAt: isoTime(row.created_at),
      })),
      outgoing: outgoing.map((row) => ({
        id: row.id,
        email: row.to_email,
        createdAt: isoTime(row.created_at),
      })),
    }
  }

  return {
    db,

    // Účty a relace

    /** Najde nebo založí uživatele podle účtu Google. Nový uživatel dostane i člověka sám za sebe. */
    async upsertUser(googleSub: string, email: string, name: string): Promise<User> {
      return db.transaction(async (tx) => {
        const [existing] = await tx.query<User>(
          'update users set email = $2, name = $3 where google_sub = $1 returning id, email, name',
          [googleSub, email, name],
        )
        if (existing) return existing
        const user = { id: randomUUID(), email, name }
        await tx.query('insert into users (id, google_sub, email, name) values ($1, $2, $3, $4)', [
          user.id,
          googleSub,
          email,
          name,
        ])
        await tx.query(
          'insert into people (id, owner_id, is_self, name) values ($1, $2, true, $3)',
          [randomUUID(), user.id, name],
        )
        return user
      })
    },

    async createSession(userId: string, tokenHash: string, expiresAt: Date) {
      await db.query('insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)', [
        tokenHash,
        userId,
        expiresAt.toISOString(),
      ])
    },

    /** Uživatel podle relace. Platnost se porovná s hodinami serveru (v testech pevnými). */
    async userBySession(tokenHash: string, now: Date): Promise<User | null> {
      const [user] = await db.query<User>(
        'select u.id, u.email, u.name from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > $2',
        [tokenHash, now.toISOString()],
      )
      return user ?? null
    },

    async deleteSession(tokenHash: string) {
      await db.query('delete from sessions where token_hash = $1', [tokenHash])
    },

    /**
     * Smaže účet a kaskádou všechna jeho data: lidi, zdroje, úpravy, akce, relace, členství.
     * Skupiny, které založil, předá dalším členům.
     */
    async deleteUser(userId: string) {
      await db.transaction(async (tx) => {
        const groups = await tx.query<{ group_id: string }>(
          'select group_id from memberships where user_id = $1',
          [userId],
        )
        for (const group of groups) await leave(tx, userId, group.group_id)
        await tx.query('delete from users where id = $1', [userId])
      })
    },

    async saveOauthState(state: string, verifier: string, purpose: string, userId: string | null) {
      await db.query("delete from oauth_states where created_at < now() - interval '15 minutes'")
      await db.query(
        'insert into oauth_states (state, verifier, purpose, user_id) values ($1, $2, $3, $4)',
        [state, verifier, purpose, userId],
      )
    },

    /** Vrátí a hned smaže rozpracované přihlášení. Každý stav jde použít jen jednou. */
    async takeOauthState(state: string) {
      const [row] = await db.query<{ verifier: string; purpose: string; user_id: string | null }>(
        "delete from oauth_states where state = $1 and created_at > now() - interval '15 minutes' returning verifier, purpose, user_id",
        [state],
      )
      return row ?? null
    },

    // Rozpis

    peopleOf,
    personOf,

    async renamePerson(ownerId: string, personId: string, name: string): Promise<boolean> {
      const rows = await db.query(
        'update people set name = $3 where owner_id = $1 and id = $2 returning id',
        [ownerId, personId, name],
      )
      return rows.length > 0
    },

    /** Uloží přečtený podklad. Se strukturálním čtením (`basis`) se k němu jde později doptat. */
    async addSource(
      ownerId: string,
      personId: string,
      source: Source,
      basis: ReviewBasis | null = null,
    ): Promise<boolean> {
      const rows = await db.query(
        `insert into sources (id, person_id, circle, files, coverage, shifts, warnings, parity, basis, questions)
         select $3, p.id, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb
         from people p where p.owner_id = $1 and p.id = $2
         returning id`,
        [
          ownerId,
          personId,
          source.id,
          source.circle,
          json(source.files),
          json(source.coverage),
          json(source.shifts),
          json(source.warnings),
          json(source.parity),
          basis ? json(basis) : null,
          json(source.questions ?? []),
        ],
      )
      return rows.length > 0
    },

    /** Podklad i se čtením a dosavadními odpověďmi, pro doptání. Jen vlastníkův. */
    async sourceReview(
      ownerId: string,
      personId: string,
      sourceId: string,
    ): Promise<{ source: Source; basis: ReviewBasis | null; answers: SourceAnswer[] } | null> {
      const [row] = await db.query<{ basis: unknown; answers: unknown }>(
        `select ${SOURCE_COLUMNS}, s.basis, s.answers
         from sources s join people p on p.id = s.person_id
         where p.owner_id = $1 and s.person_id = $2 and s.id = $3`,
        [ownerId, personId, sourceId],
      )
      if (!row) return null
      return {
        source: toSource(row),
        basis: row.basis ? ReviewBasisSchema.parse(row.basis) : null,
        answers: z.array(SourceAnswerSchema).parse(row.answers),
      }
    },

    /**
     * Přepočítá všechny podklady s doptáním podle současného kódu (při startu serveru). Oprava
     * přepočtu se tak projeví i u podkladů, na které už člověk všechno zodpověděl.
     * Vrátí, kolik podkladů se změnilo.
     */
    async rebuildReviewedSources(
      build: (basis: ReviewBasis, answers: SourceAnswer[]) => BuiltSource,
    ): Promise<number> {
      const rows = await db.query<{
        id: string
        basis: unknown
        answers: unknown
        coverage: unknown
        shifts: unknown
        warnings: unknown
        questions: unknown
      }>(
        'select id, basis, answers, coverage, shifts, warnings, questions from sources where basis is not null',
      )
      let changed = 0
      for (const row of rows) {
        const basis = ReviewBasisSchema.safeParse(row.basis)
        const answers = z.array(SourceAnswerSchema).safeParse(row.answers)
        if (!basis.success || !answers.success) continue
        const built = build(basis.data, answers.data)
        const next = [built.coverage, built.shifts, built.warnings, built.questions]
        const stored = [row.coverage, row.shifts, row.warnings, row.questions]
        if (stableJson(next) === stableJson(stored)) continue
        await db.query(
          `update sources set coverage = $2::jsonb, shifts = $3::jsonb, warnings = $4::jsonb,
             questions = $5::jsonb where id = $1`,
          [row.id, ...next.map(json)],
        )
        changed += 1
      }
      return changed
    },

    /**
     * Přidá odpovědi a uloží přepočtený podklad. Přepočet běží v transakci se zamčeným řádkem,
     * takže dvě odpovědi naráz se nepřepíšou.
     */
    async answerSource(
      ownerId: string,
      personId: string,
      sourceId: string,
      added: SourceAnswer[],
      build: (basis: ReviewBasis, answers: SourceAnswer[]) => BuiltSource,
    ): Promise<'saved' | 'missing' | 'not-reviewable'> {
      return db.transaction(async (tx) => {
        const [row] = await tx.query<{ basis: unknown; answers: unknown }>(
          `select s.basis, s.answers from sources s join people p on p.id = s.person_id
           where p.owner_id = $1 and s.person_id = $2 and s.id = $3 for update of s`,
          [ownerId, personId, sourceId],
        )
        if (!row) return 'missing' as const
        if (!row.basis) return 'not-reviewable' as const
        const answers = [...z.array(SourceAnswerSchema).parse(row.answers), ...added].slice(
          -MAX_ANSWERS,
        )
        const built = build(ReviewBasisSchema.parse(row.basis), answers)
        await tx.query(
          `update sources set coverage = $2::jsonb, shifts = $3::jsonb, warnings = $4::jsonb,
             questions = $5::jsonb, answers = $6::jsonb
           where id = $1`,
          [
            sourceId,
            json(built.coverage),
            json(built.shifts),
            json(built.warnings),
            json(built.questions),
            json(answers),
          ],
        )
        return 'saved' as const
      })
    },

    async updateSource(
      ownerId: string,
      personId: string,
      sourceId: string,
      update: (source: Source) => Source,
    ): Promise<boolean> {
      return db.transaction(async (tx) => {
        const [row] = await tx.query(
          `select ${SOURCE_COLUMNS}
           from sources s join people p on p.id = s.person_id
           where p.owner_id = $1 and s.person_id = $2 and s.id = $3 for update`,
          [ownerId, personId, sourceId],
        )
        if (!row) return false
        const next = update(toSource(row))
        await tx.query('update sources set circle = $2, parity = $3::jsonb where id = $1', [
          sourceId,
          next.circle,
          json(next.parity),
        ])
        return true
      })
    },

    /** Skryje poznámku ke čtení. Zůstane skrytá i po přepočtu podkladu. */
    async dismissWarning(
      ownerId: string,
      personId: string,
      sourceId: string,
      warning: string,
    ): Promise<boolean> {
      const rows = await db.query(
        `update sources s set dismissed_warnings = s.dismissed_warnings || jsonb_build_array($4::text)
         from people p
         where p.id = s.person_id and p.owner_id = $1 and s.person_id = $2 and s.id = $3
           and not s.dismissed_warnings ? $4
         returning s.id`,
        [ownerId, personId, sourceId, warning],
      )
      return rows.length > 0
    },

    async deleteSource(ownerId: string, personId: string, sourceId: string): Promise<boolean> {
      const rows = await db.query(
        `delete from sources s using people p
         where p.id = s.person_id and p.owner_id = $1 and s.person_id = $2 and s.id = $3
         returning s.id`,
        [ownerId, personId, sourceId],
      )
      return rows.length > 0
    },

    async setOverride(ownerId: string, personId: string, override: DayOverride): Promise<boolean> {
      const rows = await db.query(
        `insert into day_overrides (person_id, date, shifts)
         select p.id, $3, $4::jsonb from people p where p.owner_id = $1 and p.id = $2
         on conflict (person_id, date) do update set shifts = excluded.shifts
         returning date`,
        [ownerId, personId, override.date, json(override.shifts satisfies Shift[])],
      )
      return rows.length > 0
    },

    async deleteOverride(ownerId: string, personId: string, date: string): Promise<boolean> {
      const rows = await db.query(
        `delete from day_overrides d using people p
         where p.id = d.person_id and p.owner_id = $1 and d.person_id = $2 and d.date = $3
         returning d.date`,
        [ownerId, personId, date],
      )
      return rows.length > 0
    },

    // Akce

    actionsOf,

    /** Akce, kterou uživatel vidí: vlastní, nebo ta, kam je pozvaný. */
    async actionOf(viewerId: string, actionId: string): Promise<ActionResource | null> {
      const [action] = await actionsOf(viewerId, actionId)
      return action ?? null
    },

    /**
     * Akce i s rozpisy všech účastníků, pokud ji uživatel vidí. Jen pro výpočet pohledu
     * (server/view.ts), rozpisy cizích lidí se nesmí poslat ven.
     */
    async actionForView(
      viewerId: string,
      actionId: string,
    ): Promise<{ action: ActionResource; people: ViewPerson[] } | null> {
      const [row] = await db.query<ActionRow>(
        `select ${ACTION_COLUMNS} from actions a where ${VISIBLE_ACTION} and a.id = $2`,
        [viewerId, actionId],
      )
      if (!row) return null
      const [participantMap, inviteMap] = await Promise.all([
        participantsOf([row.id]),
        invitesOf([row.id]),
      ])
      const participants = participantMap.get(row.id) ?? []
      const people = await withSchedules(participants)
      return {
        action: toResource(viewerId, row, participants, inviteMap.get(row.id) ?? []),
        people: people.map(({ id, name, is_self, owner_id, sources, overrides }) => ({
          id,
          name,
          isSelf: is_self,
          ownerId: owner_id,
          sources,
          overrides,
        })),
      }
    },

    /**
     * Založí akci a rovnou pozve vybrané lidi. Pozvat jde jen přátele a lidi ze skupin,
     * kde je organizátor členem. Organizátor se akce účastní vždy.
     */
    async createAction(
      ownerId: string,
      details: ActionDetails,
      inviteUserIds: string[] = [],
    ): Promise<ActionResource | 'not-contact'> {
      const id = await db.transaction(async (tx) => {
        const wanted = [...new Set(inviteUserIds)].filter((userId) => userId !== ownerId)
        const allowed = await contactsAmong(tx, ownerId, wanted)
        if (wanted.some((userId) => !allowed.has(userId))) return null
        const actionId = randomUUID()
        await tx.query(
          `insert into actions (id, owner_id, name, date_from, date_to, duration_minutes, window_start, window_end,
             preferred_start, weekend_window_start, weekend_window_end, min_people, location)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            actionId,
            ownerId,
            details.name,
            details.from,
            details.to,
            details.durationMinutes,
            details.windowStart,
            details.windowEnd,
            ...extraDetails(details),
          ],
        )
        await invite(tx, actionId, wanted)
        return actionId
      })
      if (!id) return 'not-contact'
      const [action] = await actionsOf(ownerId, id)
      return action!
    },

    /** Změní parametry. Potvrzený termín zmizí, když se změní období, délka nebo denní okno. */
    async updateAction(
      ownerId: string,
      actionId: string,
      details: ActionDetails,
    ): Promise<boolean> {
      const rows = await db.query(
        `update actions set
           confirmed_date = case when (date_from, date_to, duration_minutes, window_start, window_end)
             = ($4, $5, $6, $7, $8) then confirmed_date end,
           confirmed_start = case when (date_from, date_to, duration_minutes, window_start, window_end)
             = ($4, $5, $6, $7, $8) then confirmed_start end,
           confirmed_end = case when (date_from, date_to, duration_minutes, window_start, window_end)
             = ($4, $5, $6, $7, $8) then confirmed_end end,
           name = $3, date_from = $4, date_to = $5, duration_minutes = $6,
           window_start = $7, window_end = $8,
           preferred_start = $9, weekend_window_start = $10, weekend_window_end = $11, min_people = $12,
           location = $13
         where owner_id = $1 and id = $2 returning id, confirmed_date`,
        [
          ownerId,
          actionId,
          details.name,
          details.from,
          details.to,
          details.durationMinutes,
          details.windowStart,
          details.windowEnd,
          ...extraDetails(details),
        ],
      )
      // Zmizel-li termín, zmizí i odpovědi na něj.
      if (rows[0] && !rows[0].confirmed_date) await resetSlotResponses(db, actionId, null)
      return rows.length > 0
    },

    async deleteAction(ownerId: string, actionId: string): Promise<boolean> {
      const rows = await db.query(
        'delete from actions where owner_id = $1 and id = $2 returning id',
        [ownerId, actionId],
      )
      return rows.length > 0
    },

    /** Pozve další lidi. Smí jen organizátor a jen přátele a lidi ze svých skupin. */
    async inviteToAction(
      ownerId: string,
      actionId: string,
      userIds: string[],
    ): Promise<'ok' | 'not-found' | 'not-contact'> {
      return db.transaction(async (tx) => {
        const [action] = await tx.query('select id from actions where owner_id = $1 and id = $2', [
          ownerId,
          actionId,
        ])
        if (!action) return 'not-found'
        const wanted = [...new Set(userIds)].filter((userId) => userId !== ownerId)
        const allowed = await contactsAmong(tx, ownerId, wanted)
        if (wanted.some((userId) => !allowed.has(userId))) return 'not-contact'
        await invite(tx, actionId, wanted)
        return 'ok'
      })
    },

    /** Organizátor zruší pozvánku nebo odebere účastníka. */
    async cancelInvite(ownerId: string, actionId: string, userId: string): Promise<boolean> {
      const rows = await db.query(
        `delete from action_invites ai using actions a
         where a.id = ai.action_id and a.owner_id = $1 and ai.action_id = $2 and ai.user_id = $3
         returning ai.user_id`,
        [ownerId, actionId, userId],
      )
      return rows.length > 0
    },

    /** Pozvaný přijme, nebo odmítne. Přijatou pozvánku jde později odmítnout (odchod z akce). */
    async respondToAction(userId: string, actionId: string, accept: boolean): Promise<boolean> {
      const rows = await db.query(
        `update action_invites set status = $3, responded_at = now()
         where action_id = $2 and user_id = $1 and status in ('invited', 'accepted')
         returning action_id`,
        [userId, actionId, accept ? 'accepted' : 'declined'],
      )
      return rows.length > 0
    },

    /**
     * Navrhne termín, nebo ho zruší (null). Smí jen organizátor. Odpovědi na dřívější termín
     * se vynulují: kdo šel na jiný den, na nový se musí vyjádřit znovu.
     */
    async confirmAction(
      ownerId: string,
      actionId: string,
      slot: ConfirmedSlot | null,
    ): Promise<boolean> {
      return db.transaction(async (tx) => {
        const rows = await tx.query(
          `update actions set confirmed_date = $3, confirmed_start = $4, confirmed_end = $5
           where owner_id = $1 and id = $2 returning id`,
          [ownerId, actionId, slot?.date ?? null, slot?.start ?? null, slot?.end ?? null],
        )
        if (rows.length === 0) return false
        await resetSlotResponses(tx, actionId, null)
        // Navržený termín ukončí hlasování, o termínu už je rozhodnuto.
        if (slot) {
          await tx.query('update actions set poll_deadline = null where id = $1', [actionId])
          await tx.query('delete from action_candidates where action_id = $1', [actionId])
        }
        return true
      })
    },

    // Odhady doby cesty mezi místy (klíč dvojice z src/llm/travel.ts)

    /** Uložené odhady pro dané dvojice. Null minuty = místo nejde poznat. */
    async travelTimes(keys: string[]): Promise<Map<string, number | null>> {
      if (keys.length === 0) return new Map()
      const rows = await db.query<{ pair_key: string; minutes: number | null }>(
        'select pair_key, minutes from travel_times where pair_key = any($1)',
        [keys],
      )
      return new Map(rows.map((row) => [row.pair_key, row.minutes]))
    },

    async saveTravelTimes(estimates: { key: string; minutes: number | null }[]): Promise<void> {
      for (const estimate of estimates) {
        await db.query(
          `insert into travel_times (pair_key, minutes) values ($1, $2)
           on conflict (pair_key) do update set minutes = $2, created_at = now()`,
          [estimate.key, estimate.minutes],
        )
      }
    },

    // Nezbytní účastníci a prosba o rozpis

    /** Organizátor označí pozvaného jako nezbytného (bez něj se termín nenavrhne). */
    async setRequired(
      ownerId: string,
      actionId: string,
      userId: string,
      required: boolean,
    ): Promise<boolean> {
      const rows = await db.query(
        `update action_invites ai set required = $4 from actions a
         where a.id = ai.action_id and a.owner_id = $1 and ai.action_id = $2 and ai.user_id = $3
         returning ai.user_id`,
        [ownerId, actionId, userId, required],
      )
      return rows.length > 0
    },

    /**
     * Organizátor poprosí účastníka o rozpis. Účastník to uvidí jako upozornění v aplikaci.
     * Nejvýš jednou za 12 hodin, aby se z toho nestalo otravování.
     */
    async remind(
      ownerId: string,
      actionId: string,
      userId: string,
      now: Date,
    ): Promise<'ok' | 'not-found' | 'too-soon'> {
      const [row] = await db.query<{ reminded_at: Date | string | null }>(
        `select ai.reminded_at from action_invites ai join actions a on a.id = ai.action_id
         where a.owner_id = $1 and ai.action_id = $2 and ai.user_id = $3 and ai.status <> 'declined'`,
        [ownerId, actionId, userId],
      )
      if (!row) return 'not-found'
      if (row.reminded_at && now.getTime() - new Date(row.reminded_at).getTime() < 12 * 3600_000) {
        return 'too-soon'
      }
      await db.query(
        'update action_invites set reminded_at = $3 where action_id = $1 and user_id = $2',
        [actionId, userId, now.toISOString()],
      )
      return 'ok'
    },

    // Hlasování o termínu

    /**
     * Spustí hlasování o 1–3 termínech (předchozí nahradí). Navržený termín a odpovědi na něj
     * zmizí: o termínu se teď hlasuje.
     */
    async createPoll(
      ownerId: string,
      actionId: string,
      slots: ConfirmedSlot[],
      deadline: string | null,
    ): Promise<boolean> {
      return db.transaction(async (tx) => {
        const rows = await tx.query(
          `update actions set poll_deadline = $3,
             confirmed_date = null, confirmed_start = null, confirmed_end = null
           where owner_id = $1 and id = $2 returning id`,
          [ownerId, actionId, deadline],
        )
        if (rows.length === 0) return false
        await resetSlotResponses(tx, actionId, null)
        await tx.query('delete from action_candidates where action_id = $1', [actionId])
        for (const slot of slots) {
          await tx.query(
            `insert into action_candidates (id, action_id, date, start_time, end_time)
             values ($1, $2, $3, $4, $5)`,
            [randomUUID(), actionId, slot.date, slot.start, slot.end],
          )
        }
        return true
      })
    },

    /** Odebere z hlasování termíny, které po úpravě akce do ní nepasují. */
    async removeCandidates(actionId: string, candidateIds: string[]): Promise<void> {
      if (candidateIds.length === 0) return
      await db.query('delete from action_candidates where action_id = $1 and id = any($2)', [
        actionId,
        candidateIds,
      ])
    },

    async deletePoll(ownerId: string, actionId: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        const rows = await tx.query(
          'update actions set poll_deadline = null where owner_id = $1 and id = $2 returning id',
          [ownerId, actionId],
        )
        if (rows.length === 0) return false
        await tx.query('delete from action_candidates where action_id = $1', [actionId])
        return true
      })
    },

    /** Hlasy účastníka. Hlasovat smí jen ten, kdo pozvánku přijal, a jen o termínech akce. */
    async vote(
      userId: string,
      actionId: string,
      votes: { candidateId: string; vote: Vote }[],
    ): Promise<boolean> {
      return db.transaction(async (tx) => {
        const [participant] = await tx.query(
          `select 1 from action_invites where action_id = $1 and user_id = $2 and status = 'accepted'`,
          [actionId, userId],
        )
        if (!participant) return false
        const candidates = await tx.query<{ id: string }>(
          'select id from action_candidates where action_id = $1',
          [actionId],
        )
        const valid = new Set(candidates.map((candidate) => candidate.id))
        if (votes.some((item) => !valid.has(item.candidateId))) return false
        for (const item of votes) {
          await tx.query(
            `insert into candidate_votes (candidate_id, user_id, vote) values ($1, $2, $3)
             on conflict (candidate_id, user_id) do update set vote = $3, voted_at = now()`,
            [item.candidateId, userId, item.vote],
          )
        }
        return true
      })
    },

    /**
     * Organizátor vybere termín z hlasování. Stane se navrženým termínem, kdo hlasoval „můžu“,
     * ten rovnou jde, ostatní odpoví jako u navrženého termínu. Hlasování skončí.
     */
    async choosePoll(
      ownerId: string,
      actionId: string,
      candidateId: string,
    ): Promise<ConfirmedSlot | null> {
      return db.transaction(async (tx) => {
        const [candidate] = await tx.query<{ date: string; start_time: string; end_time: string }>(
          `select c.date, c.start_time, c.end_time from action_candidates c
           join actions a on a.id = c.action_id
           where c.id = $3 and c.action_id = $2 and a.owner_id = $1`,
          [ownerId, actionId, candidateId],
        )
        if (!candidate) return null
        const slot = { date: candidate.date, start: candidate.start_time, end: candidate.end_time }
        await tx.query(
          `update actions set confirmed_date = $2, confirmed_start = $3, confirmed_end = $4,
             poll_deadline = null where id = $1`,
          [actionId, slot.date, slot.start, slot.end],
        )
        await resetSlotResponses(tx, actionId, null)
        await tx.query(
          `update action_invites ai set slot_response = 'going'
           from candidate_votes v
           where v.candidate_id = $2 and v.user_id = ai.user_id and v.vote = 'yes'
             and ai.action_id = $1 and ai.status = 'accepted'`,
          [actionId, candidateId],
        )
        await tx.query('delete from action_candidates where action_id = $1', [actionId])
        return slot
      })
    },

    /** Odpověď účastníka na navržený termín. Jen kdo pozvánku přijal a jen když termín je. */
    async respondToSlot(
      userId: string,
      actionId: string,
      request: SlotResponseRequest,
    ): Promise<boolean> {
      const counter = request.response === 'counter' ? request.counter : null
      const rows = await db.query(
        `update action_invites ai set slot_response = $3,
           counter_date = $4, counter_start = $5, counter_end = $6
         from actions a
         where a.id = ai.action_id and ai.action_id = $2 and ai.user_id = $1
           and ai.status = 'accepted' and a.confirmed_date is not null
         returning ai.user_id`,
        [
          userId,
          actionId,
          request.response === 'not-going' ? 'not_going' : request.response,
          counter?.date ?? null,
          counter?.start ?? null,
          counter?.end ?? null,
        ],
      )
      return rows.length > 0
    },

    /**
     * Organizátor přijme protinávrh účastníka: z jeho termínu je nový navržený termín,
     * odpovědi se vynulují a navrhovatel rovnou jde.
     */
    async adoptCounter(
      ownerId: string,
      actionId: string,
      userId: string,
    ): Promise<ConfirmedSlot | null> {
      return db.transaction(async (tx) => {
        const [row] = await tx.query<{ date: string; start: string; end: string }>(
          `select ai.counter_date as date, ai.counter_start as start, ai.counter_end as end
           from action_invites ai join actions a on a.id = ai.action_id
           where a.owner_id = $1 and ai.action_id = $2 and ai.user_id = $3
             and ai.status = 'accepted' and ai.slot_response = 'counter'
           for update of a`,
          [ownerId, actionId, userId],
        )
        if (!row) return null
        await tx.query(
          `update actions set confirmed_date = $2, confirmed_start = $3, confirmed_end = $4
           where id = $1`,
          [actionId, row.date, row.start, row.end],
        )
        await resetSlotResponses(tx, actionId, userId)
        return row
      })
    },

    // Přátelé

    friendsOf,

    async createFriendInvite(
      userId: string,
      tokenHash: string,
      expiresAt: Date,
    ): Promise<InviteLink> {
      const [row] = await db.query<InviteRow>(
        `insert into friend_invites (id, token_hash, created_by, expires_at)
         values ($1, $2, $3, $4) returning id, created_at, expires_at`,
        [randomUUID(), tokenHash, userId, expiresAt.toISOString()],
      )
      return toInvite(row)
    },

    async revokeFriendInvite(userId: string, inviteId: string): Promise<boolean> {
      const rows = await db.query(
        `update friend_invites set revoked_at = now()
         where id = $2 and created_by = $1 and revoked_at is null returning id`,
        [userId, inviteId],
      )
      return rows.length > 0
    },

    /**
     * Žádost o přátelství podle e-mailu. Kdo ten e-mail má, odesílatel se nedozví: pro e-mail
     * s účtem i bez něj je výsledek `sent`. Výjimkou jsou lidé, které už zná: s přáteli je
     * `friends` a když mi dotyčný už sám žádost poslal, rovnou jsme přátelé (`accepted`).
     */
    async sendFriendRequest(
      userId: string,
      email: string,
      now: Date,
    ): Promise<'sent' | 'accepted' | 'friends' | 'self' | 'limit'> {
      const since = new Date(now.getTime() - FRIEND_REQUEST_DAYS * DAY_MS).toISOString()
      return db.transaction(async (tx) => {
        const [me] = await tx.query<{ email: string }>(
          'select lower(email) as email from users where id = $1',
          [userId],
        )
        if (!me || me.email === email) return 'self' as const
        const [target] = await tx.query<{ id: string }>(
          'select id from users where lower(email) = $1',
          [email],
        )
        if (target) {
          const [a, b] = pair(userId, target.id)
          const friends = await tx.query(
            'select 1 from friendships where user_a = $1 and user_b = $2',
            [a, b],
          )
          if (friends.length > 0) return 'friends' as const
          const reverse = await tx.query(
            `delete from friend_requests where from_user = $1 and to_email = $2 and created_at > $3
             returning id`,
            [target.id, me.email, since],
          )
          if (reverse.length > 0) {
            await tx.query(
              'insert into friendships (user_a, user_b) values ($1, $2) on conflict do nothing',
              [a, b],
            )
            return 'accepted' as const
          }
        }
        const [sentToday] = await tx.query<{ count: number | string }>(
          'select count(*) as count from friend_requests where from_user = $1 and created_at > $2',
          [userId, new Date(now.getTime() - DAY_MS).toISOString()],
        )
        if (Number(sentToday?.count ?? 0) >= MAX_FRIEND_REQUESTS_PER_DAY) return 'limit' as const
        // Opakovaná žádost na stejný e-mail jen prodlouží platnost.
        await tx.query(
          `insert into friend_requests (id, from_user, to_email, created_at) values ($1, $2, $3, $4)
           on conflict (from_user, to_email) do update set created_at = excluded.created_at`,
          [randomUUID(), userId, email, now.toISOString()],
        )
        return 'sent' as const
      })
    },

    /** Přijme žádost poslanou na můj e-mail. Vrátí id nového přítele, nebo null. */
    async acceptFriendRequest(
      userId: string,
      requestId: string,
      now: Date,
    ): Promise<string | null> {
      const since = new Date(now.getTime() - FRIEND_REQUEST_DAYS * DAY_MS).toISOString()
      return db.transaction(async (tx) => {
        const [request] = await tx.query<{ from_user: string }>(
          `delete from friend_requests r using users me
           where r.id = $2 and me.id = $1 and r.to_email = lower(me.email) and r.created_at > $3
           returning r.from_user`,
          [userId, requestId, since],
        )
        if (!request) return null
        const [a, b] = pair(userId, request.from_user)
        await tx.query(
          'insert into friendships (user_a, user_b) values ($1, $2) on conflict do nothing',
          [a, b],
        )
        return request.from_user
      })
    },

    /** Odmítne žádost poslanou mně, nebo zruší žádost, kterou jsem poslal já. */
    async deleteFriendRequest(userId: string, requestId: string): Promise<boolean> {
      const rows = await db.query(
        `delete from friend_requests r using users me
         where r.id = $2 and me.id = $1 and (r.from_user = $1 or r.to_email = lower(me.email))
         returning r.id`,
        [userId, requestId],
      )
      return rows.length > 0
    },

    /** Zruší přátelství z obou stran. Akce, kam se už pozvali, zůstávají. */
    async removeFriend(userId: string, friendId: string): Promise<boolean> {
      const [a, b] = pair(userId, friendId)
      const rows = await db.query(
        'delete from friendships where user_a = $1 and user_b = $2 returning user_a',
        [a, b],
      )
      return rows.length > 0
    },

    // Skupiny

    groupsOf,

    async groupOf(userId: string, groupId: string, now: Date): Promise<Group | null> {
      const [group] = await groupsOf(userId, now, groupId)
      return group ?? null
    },

    /** Založí skupinu. Kdo ji založí, je její zakladatel. */
    async createGroup(userId: string, name: string): Promise<string> {
      return db.transaction(async (tx) => {
        const id = randomUUID()
        await tx.query('insert into groups (id, name) values ($1, $2)', [id, name])
        await tx.query(
          "insert into memberships (group_id, user_id, role) values ($1, $2, 'owner')",
          [id, userId],
        )
        return id
      })
    },

    /** Smaže skupinu. Akce zůstávají, skupina je jen seznam lidí. Smí jen zakladatel. */
    async deleteGroup(ownerId: string, groupId: string): Promise<boolean> {
      return db.transaction(async (tx) => {
        if (!(await isMember(tx, ownerId, groupId, 'owner'))) return false
        await tx.query('delete from groups where id = $1', [groupId])
        return true
      })
    },

    async leaveGroup(userId: string, groupId: string): Promise<boolean> {
      return db.transaction((tx) => leave(tx, userId, groupId))
    },

    /**
     * Zakladatel přidá do skupiny přítele rovnou, bez odkazu. Kdo už členem je, zůstane.
     * Přidat jde jen vlastní přátele, ne kohokoli podle id.
     */
    async addMember(
      ownerId: string,
      groupId: string,
      userId: string,
    ): Promise<'added' | 'not-owner' | 'not-friend' | 'full'> {
      return db.transaction(async (tx) => {
        if (!(await isMember(tx, ownerId, groupId, 'owner'))) return 'not-owner' as const
        const [a, b] = pair(ownerId, userId)
        const friends = await tx.query(
          'select 1 from friendships where user_a = $1 and user_b = $2',
          [a, b],
        )
        if (ownerId === userId || friends.length === 0) return 'not-friend' as const
        if (await isMember(tx, userId, groupId)) return 'added' as const
        const [count] = await tx.query<{ count: number | string }>(
          'select count(*) as count from memberships where group_id = $1',
          [groupId],
        )
        if (Number(count?.count ?? 0) >= MAX_GROUP_MEMBERS) return 'full' as const
        await tx.query(
          "insert into memberships (group_id, user_id, role) values ($1, $2, 'member')",
          [groupId, userId],
        )
        return 'added' as const
      })
    },

    /** Zakladatel odebere člena. Sám sebe odebrat nemůže, na to je odchod. */
    async removeMember(ownerId: string, groupId: string, userId: string): Promise<boolean> {
      if (ownerId === userId) return false
      return db.transaction(async (tx) => {
        if (!(await isMember(tx, ownerId, groupId, 'owner'))) return false
        return leave(tx, userId, groupId)
      })
    },

    /** Uloží otisk nové pozvánky do skupiny. Smí jen zakladatel. */
    async createInvite(
      ownerId: string,
      groupId: string,
      tokenHash: string,
      expiresAt: Date,
    ): Promise<InviteLink | null> {
      return db.transaction(async (tx) => {
        if (!(await isMember(tx, ownerId, groupId, 'owner'))) return null
        const [row] = await tx.query<InviteRow>(
          `insert into invites (id, token_hash, group_id, created_by, expires_at)
           values ($1, $2, $3, $4, $5) returning id, created_at, expires_at`,
          [randomUUID(), tokenHash, groupId, ownerId, expiresAt.toISOString()],
        )
        return toInvite(row)
      })
    },

    async revokeInvite(ownerId: string, groupId: string, inviteId: string): Promise<boolean> {
      const rows = await db.query(
        `update invites set revoked_at = now()
         where id = $3 and group_id = $2 and revoked_at is null
           and exists (select 1 from memberships where user_id = $1 and group_id = $2 and role = 'owner')
         returning id`,
        [ownerId, groupId, inviteId],
      )
      return rows.length > 0
    },

    // Odkazy s pozvánkou: do skupiny, nebo do přátel

    /** Co pozvaný uvidí před přijetím. Neplatný, zrušený nebo vypršelý odkaz vrátí null. */
    async invitePreview(
      userId: string,
      tokenHash: string,
      now: Date,
    ): Promise<InvitePreview | null> {
      const [group] = await db.query<{
        group_id: string
        group_name: string
        owner_name: string | null
        member_count: number | string
        is_member: boolean
      }>(
        `select g.id as group_id, g.name as group_name,
           (select p.name from memberships m join people p on p.owner_id = m.user_id and p.is_self
            where m.group_id = g.id and m.role = 'owner') as owner_name,
           (select count(*) from memberships m where m.group_id = g.id) as member_count,
           exists (select 1 from memberships m where m.group_id = g.id and m.user_id = $3) as is_member
         from invites i join groups g on g.id = i.group_id
         where i.token_hash = $1 and i.revoked_at is null and i.expires_at > $2`,
        [tokenHash, now.toISOString(), userId],
      )
      if (group) {
        return {
          kind: 'group',
          groupId: group.group_id,
          groupName: group.group_name,
          ownerName: group.owner_name ?? '',
          memberCount: Number(group.member_count),
          isMember: group.is_member,
        }
      }
      const [action] = await db.query<{
        action_id: string
        action_name: string
        organizer_id: string
        organizer_name: string | null
        date_from: string
        date_to: string
        is_participant: boolean
      }>(
        `select a.id as action_id, a.name as action_name, a.owner_id as organizer_id,
           (select name from people where owner_id = a.owner_id and is_self) as organizer_name,
           a.date_from, a.date_to,
           exists (select 1 from action_invites ai
                   where ai.action_id = a.id and ai.user_id = $3 and ai.status = 'accepted') as is_participant
         from action_links l join actions a on a.id = l.action_id
         where l.token_hash = $1 and l.revoked_at is null and l.expires_at > $2`,
        [tokenHash, now.toISOString(), userId],
      )
      if (action) {
        return {
          kind: 'action',
          actionId: action.action_id,
          actionName: action.action_name,
          organizerName: action.organizer_name ?? '',
          from: action.date_from,
          to: action.date_to,
          isParticipant: action.is_participant,
          isSelf: action.organizer_id === userId,
        }
      }
      const [friend] = await db.query<{ created_by: string; from_name: string | null }>(
        `select fi.created_by,
           (select name from people where owner_id = fi.created_by and is_self) as from_name
         from friend_invites fi
         where fi.token_hash = $1 and fi.revoked_at is null and fi.expires_at > $2`,
        [tokenHash, now.toISOString()],
      )
      if (!friend) return null
      const [a, b] = pair(userId, friend.created_by)
      const existing = await db.query(
        'select 1 from friendships where user_a = $1 and user_b = $2',
        [a, b],
      )
      return {
        kind: 'friend',
        fromName: friend.from_name ?? '',
        isFriend: existing.length > 0,
        isSelf: friend.created_by === userId,
      }
    },

    /** Přijme odkaz: přidá do skupiny, nebo do přátel. Vrací výsledek, nebo důvod odmítnutí. */
    async acceptInvite(
      userId: string,
      tokenHash: string,
      now: Date,
    ): Promise<
      | { kind: 'group'; groupId: string }
      | { kind: 'friend'; friendId: string }
      | { kind: 'action'; actionId: string }
      | 'invalid'
      | 'full'
      | 'self'
    > {
      return db.transaction(async (tx) => {
        const [group] = await tx.query<{ group_id: string }>(
          `select group_id from invites
           where token_hash = $1 and revoked_at is null and expires_at > $2 for update`,
          [tokenHash, now.toISOString()],
        )
        if (group) {
          if (await isMember(tx, userId, group.group_id)) {
            return { kind: 'group' as const, groupId: group.group_id }
          }
          const [count] = await tx.query<{ count: number | string }>(
            'select count(*) as count from memberships where group_id = $1',
            [group.group_id],
          )
          if (Number(count?.count ?? 0) >= MAX_GROUP_MEMBERS) return 'full' as const
          await tx.query(
            "insert into memberships (group_id, user_id, role) values ($1, $2, 'member')",
            [group.group_id, userId],
          )
          return { kind: 'group' as const, groupId: group.group_id }
        }
        // Odkaz do akce: přátelství s organizátorem a přijatá pozvánka v jednom kroku.
        // Souhlas se sdílením „může, nemůže, nevíme“ dal člověk v okně pozvánky.
        const [link] = await tx.query<{ action_id: string; created_by: string }>(
          `select action_id, created_by from action_links
           where token_hash = $1 and revoked_at is null and expires_at > $2`,
          [tokenHash, now.toISOString()],
        )
        if (link) {
          if (link.created_by === userId) return 'self' as const
          const [a, b] = pair(userId, link.created_by)
          await tx.query(
            'insert into friendships (user_a, user_b) values ($1, $2) on conflict do nothing',
            [a, b],
          )
          await tx.query(
            `insert into action_invites (action_id, user_id, status, responded_at)
             values ($1, $2, 'accepted', now())
             on conflict (action_id, user_id) do update set status = 'accepted', responded_at = now(),
               slot_response = null, counter_date = null, counter_start = null, counter_end = null
             where action_invites.status <> 'accepted'`,
            [link.action_id, userId],
          )
          return { kind: 'action' as const, actionId: link.action_id }
        }
        const [friend] = await tx.query<{ created_by: string }>(
          `select created_by from friend_invites
           where token_hash = $1 and revoked_at is null and expires_at > $2`,
          [tokenHash, now.toISOString()],
        )
        if (!friend) return 'invalid' as const
        if (friend.created_by === userId) return 'self' as const
        const [a, b] = pair(userId, friend.created_by)
        await tx.query(
          'insert into friendships (user_a, user_b) values ($1, $2) on conflict do nothing',
          [a, b],
        )
        return { kind: 'friend' as const, friendId: friend.created_by }
      })
    },

    // Odkaz rovnou do akce

    /** Uloží otisk nového odkazu do akce. Smí jen organizátor. */
    async createActionLink(
      ownerId: string,
      actionId: string,
      tokenHash: string,
      expiresAt: Date,
    ): Promise<InviteLink | null> {
      return db.transaction(async (tx) => {
        const [action] = await tx.query('select id from actions where owner_id = $1 and id = $2', [
          ownerId,
          actionId,
        ])
        if (!action) return null
        const [row] = await tx.query<InviteRow>(
          `insert into action_links (id, token_hash, action_id, created_by, expires_at)
           values ($1, $2, $3, $4, $5) returning id, created_at, expires_at`,
          [randomUUID(), tokenHash, actionId, ownerId, expiresAt.toISOString()],
        )
        return toInvite(row)
      })
    },

    async revokeActionLink(ownerId: string, actionId: string, linkId: string): Promise<boolean> {
      const rows = await db.query(
        `update action_links set revoked_at = now()
         where id = $3 and action_id = $2 and created_by = $1 and revoked_at is null returning id`,
        [ownerId, actionId, linkId],
      )
      return rows.length > 0
    },

    /** Přítel podle id, pokud jím opravdu je. */
    async friendOf(userId: string, friendId: string): Promise<Friend | null> {
      const [a, b] = pair(userId, friendId)
      const [row] = await db.query<Friend>(
        `select p.owner_id as "userId", p.name, u.email from friendships f
         join people p on p.owner_id = $3 and p.is_self
         join users u on u.id = p.owner_id
         where f.user_a = $1 and f.user_b = $2`,
        [a, b, friendId],
      )
      return row ?? null
    },

    // Google Kalendář

    async calendarConnection(userId: string): Promise<CalendarConnection | null> {
      const [row] = await db.query<CalendarRow>(
        'select * from calendar_connections where user_id = $1',
        [userId],
      )
      return row ? toConnection(row) : null
    },

    async calendarConnections(userIds: string[]): Promise<CalendarConnection[]> {
      const rows = await db.query<CalendarRow>(
        'select * from calendar_connections where user_id = any($1)',
        [userIds],
      )
      return rows.map(toConnection)
    },

    /** Uloží nové připojení. Při opětovném připojení zůstane volba zápisu i kalendář Sladit. */
    async saveCalendarConnection(userId: string, refreshToken: string, canWrite: boolean) {
      await db.query(
        `insert into calendar_connections (user_id, refresh_token, can_write)
         values ($1, $2, $3)
         on conflict (user_id) do update set refresh_token = excluded.refresh_token,
           can_write = excluded.can_write, status = 'ok', synced_at = null`,
        [userId, refreshToken, canWrite],
      )
    },

    async updateCalendar(
      userId: string,
      change: {
        autoWrite?: boolean
        status?: 'ok' | 'expired'
        busy?: Shift[]
        syncedAt?: Date
        appCalendarId?: string | null
      },
    ) {
      await db.query(
        `update calendar_connections set
           auto_write = coalesce($2, auto_write),
           status = coalesce($3, status),
           busy = coalesce($4::jsonb, busy),
           synced_at = coalesce($5, synced_at),
           app_calendar_id = case when $6 then $7 else app_calendar_id end
         where user_id = $1`,
        [
          userId,
          change.autoWrite ?? null,
          change.status ?? null,
          change.busy ? json(change.busy) : null,
          change.syncedAt?.toISOString() ?? null,
          change.appCalendarId !== undefined,
          change.appCalendarId ?? null,
        ],
      )
    },

    async deleteCalendarConnection(userId: string) {
      await db.query('delete from calendar_connections where user_id = $1', [userId])
      await db.query('delete from calendar_events where user_id = $1', [userId])
    },

    async calendarEvents(
      actionId: string,
    ): Promise<{ userId: string; calendarId: string; eventId: string }[]> {
      return db.query(
        `select user_id as "userId", calendar_id as "calendarId", event_id as "eventId"
         from calendar_events where action_id = $1`,
        [actionId],
      )
    },

    async saveCalendarEvent(userId: string, actionId: string, calendarId: string, eventId: string) {
      await db.query(
        `insert into calendar_events (user_id, action_id, calendar_id, event_id) values ($1, $2, $3, $4)
         on conflict (user_id, action_id) do update set calendar_id = excluded.calendar_id, event_id = excluded.event_id`,
        [userId, actionId, calendarId, eventId],
      )
    },

    async deleteCalendarEvent(userId: string, actionId: string) {
      await db.query('delete from calendar_events where user_id = $1 and action_id = $2', [
        userId,
        actionId,
      ])
    },

    /** Kdo na navržený termín jde: organizátor a účastníci, kteří odpověděli „jdu“. */
    async goingUserIds(actionId: string): Promise<string[]> {
      const rows = await db.query<{ user_id: string }>(
        `select owner_id as user_id from actions where id = $1 and confirmed_date is not null
         union all
         select ai.user_id from action_invites ai join actions a on a.id = ai.action_id
         where ai.action_id = $1 and ai.status = 'accepted' and ai.slot_response = 'going'
           and a.confirmed_date is not null`,
        [actionId],
      )
      return rows.map((row) => row.user_id)
    },

    /** Uživatelé, kteří se akce účastní: organizátor a ti, kdo pozvánku přijali. */
    async participantUserIds(actionId: string): Promise<string[]> {
      const rows = await db.query<{ user_id: string }>(
        `select owner_id as user_id from actions where id = $1
         union all
         select user_id from action_invites where action_id = $1 and status = 'accepted'`,
        [actionId],
      )
      return rows.map((row) => row.user_id)
    },

    // Převzetí dat z prohlížeče

    /** Založí akce z prohlížeče. Jen jejich parametry, lidi z nich se nepřevezmou. */
    async importActions(ownerId: string, actions: { details: ActionDetails }[]): Promise<number> {
      return db.transaction(async (tx) => {
        for (const { details } of actions) {
          await tx.query(
            `insert into actions (id, owner_id, name, date_from, date_to, duration_minutes, window_start, window_end)
             values ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              randomUUID(),
              ownerId,
              details.name,
              details.from,
              details.to,
              details.durationMinutes,
              details.windowStart,
              details.windowEnd,
            ],
          )
        }
        return actions.length
      })
    },

    // Limity čtení

    /**
     * Započte jedno čtení, pokud se vejde do limitů. Počítá se předem, i když čtení selže,
     * jinak by šlo limit obejít podklady, které model odmítne.
     */
    async reserveReading(
      userId: string,
      day: string,
      perUser: number,
      total: number,
    ): Promise<'ok' | 'user' | 'total'> {
      return db.transaction(async (tx) => {
        // Zámek řádku limitu celkem: dvě čtení najednou nesmí obě projít přes strop.
        await tx.query("select pg_advisory_xact_lock(hashtext('read_usage'))")
        const [all] = await tx.query<{ sum: number | string | null }>(
          'select sum(count) as sum from read_usage where day = $1',
          [day],
        )
        if (Number(all?.sum ?? 0) >= total) return 'total'
        const [mine] = await tx.query<{ count: number }>(
          'select count from read_usage where user_id = $1 and day = $2',
          [userId, day],
        )
        if ((mine?.count ?? 0) >= perUser) return 'user'
        await tx.query(
          `insert into read_usage (user_id, day, count) values ($1, $2, 1)
           on conflict (user_id, day) do update set count = read_usage.count + 1`,
          [userId, day],
        )
        return 'ok'
      })
    },
  }
}

export type Store = ReturnType<typeof createStore>
