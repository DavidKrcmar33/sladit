<script setup lang="ts">
import { nextTick, reactive, ref, useTemplateRef, watch } from 'vue'
import { addDays } from '@/core/time'
import type { NewActionErrors, NewActionInput } from '@/core/newAction'
import type { Group } from '@/contract/api'
import type { DateString } from '@/core/schema'
import type { Contact } from '@/session'
import { formatDuration } from '@/ui/format'
import InvitePicker from './InvitePicker.vue'
import UiButton from './UiButton.vue'
import UiDialog from './UiDialog.vue'
import UiIcon from './UiIcon.vue'

const props = defineProps<{
  canDelete?: boolean
  busy?: boolean
  errors: NewActionErrors
  /** Hodnoty upravované akce. Bez nich se zakládá nová. */
  initial?: NewActionInput
  /** Koho jde pozvat (jen u nové akce). */
  contacts?: Contact[]
  groups?: Group[]
  /** Předvybraní pozvaní, třeba celá skupina. */
  initialInvitees?: string[]
  /**
   * Akce z jedné věty: AI vrátí parametry do formuláře, nebo zprávu, proč to nešlo.
   * Bez ní (ukázka, úprava akce) pole pro větu není.
   */
  draft?: (text: string) => Promise<{ details: NewActionInput | null; reply: string }>
}>()
const emit = defineEmits<{
  submit: [input: NewActionInput, inviteUserIds: string[]]
  close: []
  delete: []
}>()

const confirmingDelete = ref(false)
const confirmation = useTemplateRef<HTMLElement>('confirmation')
watch(confirmingDelete, async (open) => {
  if (!open) return
  await nextTick()
  confirmation.value?.querySelector('button')?.focus()
})

const invitees = ref<string[]>([...(props.initialInvitees ?? [])])

const DURATION_OPTIONS = Array.from({ length: 16 }, (_, index) => (index + 1) * 30)
const DEFAULT_PERIOD_DAYS = 7

function localToday(): DateString {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

const today = localToday()

// Akce z jedné věty
const sentence = ref('')
const drafting = ref(false)
const draftReply = ref<{ ok: boolean; text: string } | null>(null)

async function fillFromSentence() {
  if (!props.draft || drafting.value || sentence.value.trim().length < 3) return
  drafting.value = true
  draftReply.value = null
  const result = await props.draft(sentence.value.trim())
  drafting.value = false
  if (result.details) Object.assign(input, result.details)
  draftReply.value = { ok: result.details !== null, text: result.reply }
}

const isEditing = props.initial !== undefined

// Další možnosti: ideální začátek, víkendové okno a nejmenší počet lidí. Prázdné = bez nich.
const preferred = ref(props.initial?.preferredStart ?? '')
const weekend = ref(props.initial?.weekendWindowStart !== undefined)
const weekendStart = ref(props.initial?.weekendWindowStart ?? '10:00')
const weekendEnd = ref(props.initial?.weekendWindowEnd ?? '22:00')
const minPeople = ref<number | ''>(props.initial?.minPeople ?? '')
const showMore = ref(
  Boolean(
    props.initial?.preferredStart || props.initial?.weekendWindowStart || props.initial?.minPeople,
  ),
)

/** Formulář i s dalšími možnostmi. Prázdné pole volbu vynechá. */
function submitted(): NewActionInput {
  const { name, from, to, durationMinutes, windowStart, windowEnd } = input
  const base = {
    name,
    from,
    to,
    durationMinutes,
    windowStart,
    windowEnd,
    ...(input.location?.trim() ? { location: input.location.trim() } : {}),
  }
  return {
    ...base,
    ...(preferred.value ? { preferredStart: preferred.value } : {}),
    ...(weekend.value
      ? { weekendWindowStart: weekendStart.value, weekendWindowEnd: weekendEnd.value }
      : {}),
    ...(minPeople.value !== '' && minPeople.value > 0
      ? { minPeople: Number(minPeople.value) }
      : {}),
  }
}

const input = reactive<NewActionInput>(
  props.initial
    ? { ...props.initial }
    : {
        name: '',
        from: today,
        to: addDays(today, DEFAULT_PERIOD_DAYS - 1),
        durationMinutes: 180,
        windowStart: '16:00',
        windowEnd: '23:00',
      },
)
</script>

<template>
  <UiDialog
    :title="confirmingDelete ? 'Smazat akci' : isEditing ? 'Upravit akci' : 'Nová akce'"
    @close="emit('close')"
  >
    <form
      v-if="!confirmingDelete"
      class="flex flex-col gap-4"
      novalidate
      @submit.prevent="emit('submit', submitted(), invitees)"
    >
      <div
        v-if="draft && !isEditing"
        class="flex flex-col gap-2 rounded-lg border border-line bg-panel p-3"
      >
        <label for="action-sentence" class="font-medium">Popiš akci vlastními slovy</label>
        <textarea
          id="action-sentence"
          v-model="sentence"
          rows="2"
          maxlength="500"
          placeholder="třeba „pivo s klukama příští týden večer, tak na 3 hodiny“"
          class="field-input h-auto resize-none py-2"
          @keydown.enter.exact.prevent="fillFromSentence"
        />
        <div class="flex flex-wrap items-center gap-2">
          <UiButton :disabled="drafting || sentence.trim().length < 3" @click="fillFromSentence">
            {{ drafting ? 'Vyplňuji…' : 'Vyplnit podle věty' }}
          </UiButton>
          <span class="text-xs text-muted">AI vyplní formulář, ty ho zkontroluješ.</span>
        </div>
        <p
          v-if="draftReply"
          :role="draftReply.ok ? 'status' : 'alert'"
          :class="draftReply.ok ? 'text-accent-dark' : 'font-medium text-warn'"
        >
          {{ draftReply.text }}
        </p>
      </div>

      <div class="flex flex-col gap-1.5">
        <label for="action-name" class="font-medium">Název</label>
        <input id="action-name" v-model="input.name" class="field-input" autocomplete="off" />
        <p v-if="errors.name" class="text-xs text-warn">{{ errors.name }}</p>
      </div>

      <div class="flex flex-col gap-1.5">
        <label for="action-location" class="font-medium">Místo (nepovinné)</label>
        <input
          id="action-location"
          v-model="input.location"
          class="field-input"
          maxlength="120"
          autocomplete="off"
          placeholder="třeba Brno, Zelňák"
        />
        <p class="text-xs text-muted">
          Podle místa aplikace pozná, kdo to z jiného města nestihne.
        </p>
        <p v-if="errors.location" class="text-xs text-warn">{{ errors.location }}</p>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="flex flex-col gap-1.5">
          <label for="action-from" class="font-medium">Od</label>
          <input id="action-from" v-model="input.from" type="date" class="field-input" />
          <p v-if="errors.from" class="text-xs text-warn">{{ errors.from }}</p>
        </div>
        <div class="flex flex-col gap-1.5">
          <label for="action-to" class="font-medium">Do</label>
          <input id="action-to" v-model="input.to" type="date" class="field-input" />
          <p v-if="errors.to" class="text-xs text-warn">{{ errors.to }}</p>
        </div>
      </div>

      <div class="flex flex-col gap-1.5">
        <label for="action-duration" class="font-medium">Délka akce</label>
        <select id="action-duration" v-model.number="input.durationMinutes" class="field-input">
          <option v-for="minutes in DURATION_OPTIONS" :key="minutes" :value="minutes">
            {{ formatDuration(minutes) }}
          </option>
        </select>
        <p v-if="errors.durationMinutes" class="text-xs text-warn">{{ errors.durationMinutes }}</p>
      </div>

      <fieldset class="flex flex-col gap-1.5">
        <legend class="mb-1.5 font-medium">Kdy během dne</legend>
        <div class="grid grid-cols-2 gap-3">
          <input
            v-model="input.windowStart"
            aria-label="Nejdřív od"
            type="time"
            step="1800"
            class="field-input"
          />
          <input
            v-model="input.windowEnd"
            aria-label="Nejpozději do"
            type="time"
            step="1800"
            class="field-input"
          />
        </div>
        <p v-if="errors.windowEnd" class="text-xs text-warn">{{ errors.windowEnd }}</p>
      </fieldset>

      <details
        :open="showMore"
        class="rounded-lg border border-line"
        @toggle="showMore = ($event.target as HTMLDetailsElement).open"
      >
        <summary class="cursor-pointer px-3 py-2 font-medium">Další možnosti</summary>
        <div class="flex flex-col gap-4 border-t border-line p-3">
          <label class="flex flex-col gap-1.5">
            <span class="font-medium">Ideálně začít v</span>
            <input v-model="preferred" type="time" step="1800" class="field-input" />
            <span class="text-xs text-muted">
              Ze dne se navrhne čas nejblíž tomuhle. Bez něj co nejdřív.
            </span>
          </label>
          <div class="flex flex-col gap-1.5">
            <label class="flex items-center gap-2 font-medium">
              <input v-model="weekend" type="checkbox" class="size-4 accent-accent" />
              O víkendu jiné okno
            </label>
            <div v-if="weekend" class="grid grid-cols-2 gap-3">
              <input
                v-model="weekendStart"
                aria-label="O víkendu nejdřív od"
                type="time"
                step="1800"
                class="field-input"
              />
              <input
                v-model="weekendEnd"
                aria-label="O víkendu nejpozději do"
                type="time"
                step="1800"
                class="field-input"
              />
            </div>
            <p v-if="errors.weekendWindowEnd" class="text-xs text-warn">
              {{ errors.weekendWindowEnd }}
            </p>
          </div>
          <label class="flex flex-col gap-1.5">
            <span class="font-medium">Aspoň kolik lidí musí moct</span>
            <input
              v-model.number="minPeople"
              type="number"
              min="1"
              max="50"
              inputmode="numeric"
              placeholder="bez omezení"
              class="field-input"
            />
            <p v-if="errors.minPeople" class="text-xs text-warn">{{ errors.minPeople }}</p>
          </label>
        </div>
      </details>

      <InvitePicker
        v-if="!isEditing && contacts"
        v-model="invitees"
        :contacts="contacts"
        :groups="groups ?? []"
      />

      <div class="mt-2 flex justify-end gap-3">
        <UiButton @click="emit('close')">Zrušit</UiButton>
        <UiButton variant="primary" type="submit">
          {{ isEditing ? 'Uložit změny' : 'Založit akci' }}
        </UiButton>
      </div>
      <div v-if="isEditing && canDelete" class="border-t border-line pt-4">
        <button type="button" class="delete-action-button" @click="confirmingDelete = true">
          <UiIcon name="trash" /> Smazat akci
        </button>
      </div>
    </form>
    <div v-else ref="confirmation" class="flex flex-col gap-4">
      <p>Smazat akci pro všechny? Vrátit to nejde.</p>
      <div class="flex justify-end gap-3">
        <UiButton :disabled="busy" autofocus @click="confirmingDelete = false">Nechat</UiButton>
        <button type="button" class="delete-action-button" :disabled="busy" @click="emit('delete')">
          <UiIcon name="trash" /> Smazat
        </button>
      </div>
    </div>
  </UiDialog>
</template>

<style scoped>
@reference "../../styles.css";

.delete-action-button {
  @apply inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 font-medium text-danger transition-colors hover:bg-danger-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger disabled:cursor-not-allowed disabled:opacity-50;
}
</style>
