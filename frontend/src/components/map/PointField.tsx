import { useMutation } from '@tanstack/react-query'
import { MapPin, Search } from 'lucide-react'
import { useId, useState, type KeyboardEvent } from 'react'
import { errorList, get } from '@/api/client'
import { useLocatedPlaces } from '@/api/queries'
import type { GeocodedPlace, MapPoint, Place } from '@/api/types'
import { Spinner } from '@/components/ui/feedback'
import { cn } from '@/lib/cn'
import { useDebounced } from '@/lib/hooks'

type Option = { key: string; search: true } | { key: string; search: false; point: MapPoint; detail: string }

const fromCatalog = (p: Place): Option[] =>
  p.lat == null || p.lon == null ? [] : [{ key: p.code, search: false, point: { label: p.label, lat: p.lat, lon: p.lon }, detail: p.detail }]

const fromMap = (p: GeocodedPlace): Option =>
  ({ key: `${p.lat},${p.lon}`, search: false, point: { label: p.label, lat: p.lat, lon: p.lon }, detail: p.detail })

/** Un extremo de la ruta: escribir sugiere sitios del catálogo; «Buscar … en el mapa» (Intro) pregunta a OpenStreetMap.
 *  Escribir nunca le pregunta: su servicio público no admite autocompletado. */
export function PointField({ label, value, onChange, onFocus, placeholder }: {
  label: string
  value: MapPoint | null
  onChange: (p: MapPoint | null) => void
  onFocus: () => void
  placeholder?: string
}) {
  const id = useId()
  const listId = `${id}-lista`
  const hintId = `${id}-ayuda`
  // Con un punto elegido (aquí o tocando el mapa) se ve su nombre; mientras se escribe no hay punto.
  const [draft, setDraft] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const text = value ? value.label : draft
  const typed = draft.trim()
  const catalog = useLocatedPlaces(useDebounced(open ? typed : ''))
  const geocode = useMutation({
    mutationFn: async (q: string) => (await get<{ places: GeocodedPlace[] }>(`/geocode?q=${encodeURIComponent(q)}`)).places,
  })

  const found = geocode.data?.length ? geocode.data.map(fromMap) : null
  const options: Option[] = !open || value || !typed ? []
    : found ?? [{ key: 'search', search: true }, ...(catalog.data ?? []).flatMap(fromCatalog)]
  const expanded = options.length > 0

  const setPoint = (p: MapPoint) => {
    onChange(p)
    setDraft('')
    setOpen(false)
    geocode.reset()
  }

  const choose = (o: Option) => {
    if (!o.search) return setPoint(o.point)
    if (geocode.isPending) return
    geocode.mutate(typed, {
      onSuccess: (places) => {
        setActive(0)
        if (places.length === 1) setPoint({ label: places[0].label, lat: places[0].lat, lon: places[0].lon })
      },
    })
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) setOpen(true)
      else if (options.length) setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
    } else if (e.key === 'Enter' && typed) {
      // Intro nunca envía el formulario con un sitio a medio escribir.
      e.preventDefault()
      if (options[active]) choose(options[active])
      else setOpen(true)
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      setOpen(false)
    }
  }

  const problem = geocode.isError ? errorList(geocode.error)[0]
    : geocode.data && !found ? `No hemos encontrado «${typed}». Prueba con otro nombre o toca el mapa.`
      : !open && typed && !value ? 'Elige un sitio de la lista, búscalo o toca el mapa.' : ''

  return (
    <div className="relative min-w-0 space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      <div className="relative">
        <input
          id={id}
          role="combobox"
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded && options[active] ? `${listId}-${active}` : undefined}
          aria-autocomplete="list"
          aria-describedby={hintId}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          maxLength={120}
          value={text}
          placeholder={placeholder}
          onChange={(e) => {
            setDraft(e.target.value)
            setOpen(true)
            setActive(0)
            geocode.reset()
            if (value) onChange(null)
          }}
          onFocus={(e) => {
            e.target.select()
            onFocus()
            setOpen(true)
          }}
          onBlur={() => setOpen(false)}
          onKeyDown={onKey}
          className="h-11 w-full rounded-xl border border-line bg-surface px-3 pr-9 text-base text-fg shadow-sm transition placeholder:text-muted/70 hover:border-muted/50 focus:border-accent focus:ring-3 focus:ring-accent/20 focus:outline-none sm:text-sm"
        />
        <span className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center text-muted [&_svg]:size-4">
          {geocode.isPending || (open && !!typed && catalog.isFetching) ? <Spinner /> : value ? <MapPin aria-hidden="true" /> : null}
        </span>
        {expanded && (
          <ul id={listId} role="listbox" aria-label={`Sitios para «${label}»`}
            className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-auto rounded-xl border border-line bg-surface p-1 shadow-xl">
            {options.map((o, i) => (
              <li
                key={o.key}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o)}
                // Solo si el ratón se mueve: con `mouseenter`, la lista que se abre bajo un ratón quieto cambiaba lo que elige Intro.
                onMouseMove={() => setActive(i)}
                className={cn('flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm', i === active && 'bg-surface-2')}
              >
                {o.search ? <Search className="size-4 shrink-0 text-accent" aria-hidden="true" />
                  : <MapPin className="size-4 shrink-0 text-muted" aria-hidden="true" />}
                <span className="min-w-0 flex-1">
                  <span className="block font-medium break-words">{o.search ? `Buscar «${typed}» en el mapa` : o.point.label}</span>
                  {!o.search && <span className="block truncate text-xs text-muted">{o.detail}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p id={hintId} aria-live="polite" className={cn('text-xs', problem ? 'text-warn' : 'text-muted')}>
        {geocode.isPending ? 'Buscando en OpenStreetMap…' : problem || (value ? 'Punto marcado en el mapa.' : 'Una dirección, un pueblo, una estación…')}
      </p>
    </div>
  )
}
