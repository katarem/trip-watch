import { Plus, X } from 'lucide-react'
import { useMeta } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Field, Select } from '@/components/ui/form'

/** Un viajero: edad ('' = adulto) y residencia ('' = sin descuento). */
export interface TravelerState {
  age: string
  resident: string
}

/** Los viajeros del viaje: edad (o adulto) y residencia de cada uno, y familia numerosa. */
export function TravelersFields({ travelers, largeFamily, vehicle, onChange, onLargeFamily, onVehicle }: {
  travelers: TravelerState[]
  largeFamily: string
  /** null = el transporte no lleva vehículos. */
  vehicle: string | null
  onChange: (next: TravelerState[]) => void
  onLargeFamily: (v: string) => void
  onVehicle: (v: string) => void
}) {
  const options = useMeta().data?.party_options
  const max = options?.max_travelers ?? 9
  const ages = Array.from({ length: options?.adult_age ?? 18 }, (_, n) => n)
  const update = (i: number, patch: Partial<TravelerState>) => onChange(travelers.map((t, j) => (j === i ? { ...t, ...patch } : t)))
  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {travelers.map((t, i) => (
          <li key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Field label={`Viajero ${i + 1}: edad`}>
              {(id) => (
                <Select id={id} value={t.age} onChange={(e) => update(i, { age: e.target.value })}>
                  <option value="">Adulto</option>
                  {ages.map((n) => <option key={n} value={String(n)}>{n === 0 ? 'Bebé (menos de 1 año)' : `${n} ${n === 1 ? 'año' : 'años'}`}</option>)}
                </Select>
              )}
            </Field>
            <Field label={`Viajero ${i + 1}: residencia`}>
              {(id) => (
                <Select id={id} value={t.resident} onChange={(e) => update(i, { resident: e.target.value })}>
                  <option value="">Sin descuento de residente</option>
                  {(options?.regions ?? []).map((r) => <option key={r.key} value={r.key}>Residente en {r.label}</option>)}
                </Select>
              )}
            </Field>
            <Button variant="ghost" size="icon" aria-label={`Quitar el viajero ${i + 1}`} disabled={travelers.length === 1}
              onClick={() => onChange(travelers.filter((_, j) => j !== i))}>
              <X />
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-end gap-3">
        <Button variant="secondary" size="sm" disabled={travelers.length >= max}
          onClick={() => onChange([...travelers, { age: '', resident: '' }])}>
          <Plus /> Añadir viajero
        </Button>
        <Field label="Familia numerosa" className="w-full sm:w-56">
          {(id) => (
            <Select id={id} value={largeFamily} onChange={(e) => onLargeFamily(e.target.value)}>
              {(options?.large_family ?? [{ key: '', label: 'No' }]).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </Select>
          )}
        </Field>
        {vehicle != null && (
          <Field label="Vehículo en el barco" className="w-full sm:w-56">
            {(id) => (
              <Select id={id} value={vehicle} onChange={(e) => onVehicle(e.target.value)}>
                {(options?.vehicles ?? [{ key: '', label: 'Sin vehículo' }]).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </Select>
            )}
          </Field>
        )}
      </div>
    </div>
  )
}
