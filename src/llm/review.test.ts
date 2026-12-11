import { describe, expect, it } from 'vitest'
import type { SourceAnswer } from '@/core/review'
import type { Reading } from './reading'
import { buildSource, describeChanges, type ReviewBasis } from './review'

/** Rozvrh bez data platnosti: v úterý přednáška 8–10, ve čtvrtek nejistě přečtený blok „Cv?“. */
function timetable(overrides: Partial<Reading> = {}): Reading {
  const block = {
    weeks: 'every' as const,
    exceptDates: [],
    uncertain: false,
    source: 'řádek 1',
  }
  return {
    documentKind: 'timetable',
    readability: 'good',
    people: 'one',
    legend: '',
    weekParity: 'unstated',
    coverage: [],
    dated: [],
    weekly: [
      { ...block, weekday: 'tue', start: '08:00', end: '10:00', label: 'P', raw: 'Přednáška' },
      {
        ...block,
        weekday: 'thu',
        start: '12:00',
        end: '14:00',
        label: 'Cv',
        raw: 'Cv?',
        uncertain: true,
      },
    ],
    warnings: [],
    ...overrides,
  }
}

/** Hledané období 16.–29. 11. 2026, úterý 17. 11. je státní svátek. */
function basis(reading: Reading = timetable()): ReviewBasis {
  return {
    readings: [reading],
    period: { from: '2026-11-16', to: '2026-11-29' },
    extraWarnings: [],
    notes: [],
  }
}

function datesOf(answers: SourceAnswer[], label: string) {
  return buildSource(basis(), answers)
    .shifts.filter((shift) => shift.label === label)
    .map((shift) => shift.date)
}

describe('doptání: otázky ze čtení', () => {
  it('asks for the period of a timetable without dates, about holidays and uncertain blocks', () => {
    const built = buildSource(basis(), [])
    expect(built.coverage).toEqual([{ from: '2026-11-16', to: '2026-11-29' }])
    expect(built.questions).toEqual([
      { kind: 'period', assumed: { from: '2026-11-16', to: '2026-11-29' } },
      {
        kind: 'holiday',
        holidays: [{ date: '2026-11-17', name: 'Den boje za svobodu a demokracii' }],
      },
      {
        kind: 'shift',
        raw: 'Cv?',
        label: 'Cv',
        start: '12:00',
        end: '14:00',
        firstDate: '2026-11-19',
        count: 2,
      },
      { kind: 'place', count: 4 },
    ])
  })

  it('asks nothing about a dated table read with certainty', () => {
    const table = timetable({
      documentKind: 'table',
      coverage: [{ from: '2026-11-16', to: '2026-11-22' }],
      weekly: [],
      dated: [
        {
          date: '2026-11-18',
          weekday: 'wed',
          start: '06:00',
          end: '14:00',
          label: 'R',
          raw: 'R',
          uncertain: false,
          source: 'B2',
          location: 'Sklad',
        },
      ],
    })
    expect(buildSource(basis(table), []).questions).toEqual([])
  })
})

describe('doptání: upozornění', () => {
  it('says once that the period is missing, not in the model words too', () => {
    const built = buildSource(
      basis(
        timetable({
          warnings: ['Podklad neuvádí období platnosti, coverage ponecháno prázdné.', 'Jiná věc.'],
        }),
      ),
      [],
    )
    expect(built.warnings.filter((warning) => /platnost/i.test(warning))).toEqual([
      'Platnost rozpisu není v podkladu uvedena, počítá se s celým hledaným obdobím.',
    ])
    expect(built.warnings).toContain('Jiná věc.')
  })

  it('keeps model notes about the period when the document states one', () => {
    const stated = timetable({
      coverage: [{ from: '2026-11-16', to: '2026-11-22' }],
      warnings: ['Platnost končí 22. 11.'],
    })
    expect(buildSource(basis(stated), []).warnings).toContain('Platnost končí 22. 11.')
  })

  it('drops notes about the searched period and two subjects at the same time', () => {
    const stated = timetable({
      coverage: [{ from: '2026-11-16', to: '2026-11-22' }],
      warnings: [
        'Platnost rozvrhu končí 20. 12. 2026, hledané období sahá až do 14. 2. 2027.',
        'St 15:00–16:50: ve stejný čas jsou dva předměty (A, B), vrácen jeden blok.',
        'Buňka C3 je špatně čitelná.',
      ],
    })
    const { warnings } = buildSource(basis(stated), [])
    expect(warnings).toContain('Buňka C3 je špatně čitelná.')
    expect(warnings.join(' ')).not.toMatch(/hledané období|stejný čas/)
  })
})

describe('místo bloku', () => {
  it('asks where the blocks without a place are and fills in only the missing places', () => {
    const reading = timetable()
    const partly = {
      ...reading,
      weekly: [{ ...reading.weekly[0], location: 'Q22' }, reading.weekly[1]],
    }
    expect(buildSource(basis(partly), []).questions.at(-1)).toEqual({ kind: 'place', count: 2 })
    const answered = buildSource(basis(partly), [{ kind: 'place', location: 'Brno' }])
    expect(answered.questions.map((question) => question.kind)).not.toContain('place')
    expect(answered.shifts.map((shift) => `${shift.label} ${shift.location}`)).toEqual([
      'P Q22',
      'Cv Brno',
      'P Q22',
      'Cv Brno',
    ])
    const skipped = buildSource(basis(partly), [{ kind: 'skip', questionId: 'place' }])
    expect(skipped.questions.map((question) => question.kind)).not.toContain('place')
  })

  it('does not ask about the place when every block has one', () => {
    const reading = timetable()
    const placed = {
      ...reading,
      weekly: reading.weekly.map((entry) => ({ ...entry, location: 'Q22' })),
    }
    expect(buildSource(basis(placed), []).questions.map((question) => question.kind)).not.toContain(
      'place',
    )
  })

  it('carries the place from the reading to the shifts, and leaves out an empty one', () => {
    const reading = timetable()
    const placed = {
      ...reading,
      weekly: [
        { ...reading.weekly[0], location: ' Q22, Brno – Černá Pole ' },
        { ...reading.weekly[1], location: '' },
      ],
    }
    const shifts = buildSource(basis(placed), []).shifts
    expect(shifts.find((shift) => shift.label === 'P')?.location).toBe('Q22, Brno – Černá Pole')
    expect(shifts.find((shift) => shift.label === 'Cv')).not.toHaveProperty('location')
  })
})

describe('doptání: odpovědi', () => {
  it('re-expands the timetable over the answered period and stops asking', () => {
    const built = buildSource(basis(), [
      { kind: 'period', range: { from: '2026-11-23', to: '2026-12-13' } },
    ])
    expect(built.coverage).toEqual([{ from: '2026-11-23', to: '2026-12-13' }])
    expect(built.shifts.filter((shift) => shift.label === 'P').map((shift) => shift.date)).toEqual([
      '2026-11-24',
      '2026-12-01',
      '2026-12-08',
    ])
    expect(built.questions.map((question) => question.kind)).toEqual(['shift', 'place'])
    expect(built.warnings.join(' ')).not.toMatch(/Platnost rozpisu není/)
  })

  it('drops the timetable on holidays, or accepts them without a warning', () => {
    expect(datesOf([{ kind: 'holiday', applies: false }], 'P')).toEqual(['2026-11-24'])

    const accepted = buildSource(basis(), [{ kind: 'holiday', applies: true }])
    const holiday = accepted.shifts.find((shift) => shift.date === '2026-11-17')!
    expect(holiday.uncertain).toBe(false)
    expect(accepted.warnings.join(' ')).not.toMatch(/státní svátek/)
    expect(accepted.questions.map((question) => question.kind)).toEqual([
      'period',
      'shift',
      'place',
    ])
  })

  it('confirms, removes or retimes every occurrence of an uncertain block', () => {
    const block = { kind: 'shift', raw: 'Cv?', start: '12:00', end: '14:00' } as const
    const confirmed = buildSource(basis(), [{ ...block, change: { type: 'correct' } }])
    expect(confirmed.shifts.filter((shift) => shift.label === 'Cv')).toMatchObject([
      { uncertain: false },
      { uncertain: false },
    ])
    expect(datesOf([{ ...block, change: { type: 'remove' } }], 'Cv')).toEqual([])

    const retimed = buildSource(basis(), [
      { ...block, change: { type: 'time', start: '13:00', end: '14:30' } },
    ])
    expect(retimed.shifts.filter((shift) => shift.label === 'Cv')).toMatchObject([
      { date: '2026-11-19', start: '13:00', end: '14:30', uncertain: false },
      { date: '2026-11-26', start: '13:00', end: '14:30', uncertain: false },
    ])
    expect(retimed.questions.map((question) => question.kind)).toEqual([
      'period',
      'holiday',
      'place',
    ])
  })

  it('leaves the source as read when a question is skipped', () => {
    const built = buildSource(basis(), [{ kind: 'skip', questionId: 'period' }])
    expect(built.coverage).toEqual([{ from: '2026-11-16', to: '2026-11-29' }])
    expect(built.questions.map((question) => question.kind)).toEqual(['holiday', 'shift', 'place'])
  })

  it('removes the blocks on days off but keeps the days known', () => {
    const built = buildSource(basis(), [{ kind: 'days-off', dates: ['2026-11-24', '2026-11-26'] }])
    expect(built.shifts.map((shift) => shift.date)).toEqual(['2026-11-17', '2026-11-19'])
    expect(built.coverage).toEqual([{ from: '2026-11-16', to: '2026-11-29' }])
  })

  it('drops the notes of the model about the missing period once it is answered', () => {
    const reading = timetable({
      warnings: ['Podklad neuvádí období platnosti rozpisu.', 'Buňka C3 je špatně čitelná.'],
    })
    const asRead = buildSource(basis(reading), [])
    expect(asRead.warnings).not.toContain('Podklad neuvádí období platnosti rozpisu.')
    expect(asRead.warnings.join(' ')).toMatch(/Platnost rozpisu není/)

    const answered = buildSource(basis(reading), [
      { kind: 'period', range: { from: '2026-11-16', to: '2026-11-29' } },
    ])
    expect(answered.warnings).toContain('Buňka C3 je špatně čitelná.')
    expect(answered.warnings.join(' ')).not.toMatch(/platnost/i)
  })

  it('lets a later period answer replace an earlier one', () => {
    const built = buildSource(basis(), [
      { kind: 'period', range: { from: '2026-11-23', to: '2026-12-31' } },
      { kind: 'period', range: { from: '2026-11-23', to: '2026-11-29' } },
    ])
    expect(built.coverage).toEqual([{ from: '2026-11-23', to: '2026-11-29' }])
  })
})

describe('popis změn', () => {
  it('says how the period and the shifts change', () => {
    const before = buildSource(basis(), [])
    const after = buildSource(basis(), [
      { kind: 'period', range: { from: '2026-11-16', to: '2026-11-22' } },
      { kind: 'shift', raw: 'Cv?', start: '12:00', end: '14:00', change: { type: 'correct' } },
    ])
    expect(describeChanges(before, after)).toEqual([
      'Platnost: 16. 11. – 29. 11. → 16. 11. – 22. 11.',
      'Ubude směn: 2 (24. 11., 26. 11.)',
      'Potvrdí se nejisté čtení: 1',
    ])
    expect(describeChanges(before, before)).toEqual([])
  })
})
