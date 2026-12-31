import { ChevronDown } from 'lucide-react'
import { useMeta } from '@/api/queries'
import type { KindKey } from '@/api/types'
import { Checkbox, Field, Input } from '@/components/ui/form'
import { cn } from '@/lib/cn'
import { KIND_ICONS } from '@/lib/kinds'
import type { RouteForm } from '@/lib/routes'
import { TravelersFields } from './TravelersFields'

const inputClass = 'h-11 text-base sm:text-sm'

/** Transportes que se aceptan; sin marcar ninguno, todos. */
function KindChips({ value, onChange }: { value: KindKey[]; onChange: (next: KindKey[]) => void }) {
  const kinds = (useMeta().data?.kinds ?? []).filter((k) => k.transport && k.available)
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">En qué quieres ir</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {kinds.map((k) => {
          const Icon = KIND_ICONS[k.key]
          const on = value.includes(k.key)
          return (
            <label key={k.key} className={cn('flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 text-sm font-medium transition',
              'has-focus-visible:ring-2 has-focus-visible:ring-accent', on ? 'border-accent bg-accent-soft text-accent' : 'border-line')}>
              <input type="checkbox" className="sr-only" checked={on}
                onChange={() => onChange(on ? value.filter((x) => x !== k.key) : [...value, k.key])} />
              <Icon className="size-4" aria-hidden="true" /> {k.noun.charAt(0).toUpperCase() + k.noun.slice(1)}
            </label>
          )
        })}
      </div>
      <p className="text-xs text-muted">Sin marcar ninguno, buscamos en todos y también combinándolos.</p>
    </fieldset>
  )
}

/** Transportes, fechas, noches y viajeros de una búsqueda. */
export function RouteSearchFields({ form, onChange }: { form: RouteForm; onChange: (patch: Partial<RouteForm>) => void }) {
  const n = form.travelers.length
  return (
    <div className="space-y-4">
      <KindChips value={form.kinds} onChange={(kinds) => onChange({ kinds })} />
      <div className="grid gap-4 min-[24rem]:grid-cols-2">
        <Field label="Ida desde">
          {(id) => <Input id={id} type="date" className={inputClass} value={form.date_from} onChange={(e) => onChange({ date_from: e.target.value })} />}
        </Field>
        <Field label="Ida hasta">
          {(id) => <Input id={id} type="date" className={inputClass} value={form.date_to} min={form.date_from || undefined}
            onChange={(e) => onChange({ date_to: e.target.value })} />}
        </Field>
      </div>
      <Checkbox className="min-h-11" checked={form.one_way} onChange={(one_way) => onChange({ one_way })}>Solo ida (sin vuelta)</Checkbox>
      {!form.one_way && (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Noches, mínimo">
            {(id) => <Input id={id} inputMode="numeric" className={inputClass} value={form.min_nights} onChange={(e) => onChange({ min_nights: e.target.value })} />}
          </Field>
          <Field label="Noches, máximo">
            {(id) => <Input id={id} inputMode="numeric" className={inputClass} value={form.max_nights} onChange={(e) => onChange({ max_nights: e.target.value })} />}
          </Field>
        </div>
      )}
      <details className="group rounded-xl border border-line px-3">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
          Viajeros: {n}
          <ChevronDown className="size-4 text-muted transition group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="pt-1 pb-3">
          <TravelersFields travelers={form.travelers} largeFamily={form.large_family} vehicle={null}
            onChange={(travelers) => onChange({ travelers })} onLargeFamily={(large_family) => onChange({ large_family })} onVehicle={() => {}} />
        </div>
      </details>
    </div>
  )
}
