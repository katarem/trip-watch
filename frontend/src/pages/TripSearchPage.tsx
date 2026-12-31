import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Search } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { ApiError, errorList, get, post } from '@/api/client'
import { keys, useRouteSearch } from '@/api/queries'
import type { GeocodedPlace, MapPoint, RouteQuery, RouteResult, RouteSearch } from '@/api/types'
import { PointField } from '@/components/map/PointField'
import { RouteMap } from '@/components/map/RouteMap'
import { RouteResultCard } from '@/components/trip/RouteResult'
import { RouteSearchFields } from '@/components/trip/RouteSearchFields'
import { RouteSearchStatus } from '@/components/trip/RouteSearchStatus'
import { WatchRouteDialog } from '@/components/trip/WatchRouteDialog'
import { Button } from '@/components/ui/button'
import { Card, PageHeader } from '@/components/ui/card'
import { ErrorBox, PageLoading } from '@/components/ui/feedback'
import { cn } from '@/lib/cn'
import { fmtDay, fmtNightsRange } from '@/lib/format'
import { useTitle } from '@/lib/hooks'
import { blankRouteForm, missingPoints, routeFormFrom, routeQueryFrom, tappedPoint, type RouteForm } from '@/lib/routes'

type Side = 'from' | 'to'

const SIDES: { side: Side; label: string; mark: string }[] = [
  { side: 'from', label: 'Desde', mark: 'Marcar el origen' }, { side: 'to', label: 'Hasta', mark: 'Marcar el destino' },
]

/** La búsqueda en una línea, mientras se miran sus resultados. */
function QuerySummary({ query, onEdit }: { query: RouteQuery; onEdit: () => void }) {
  const n = query.party.travelers.length
  return (
    <Card aria-label="Tu búsqueda" className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-medium break-words">{query.from.label} {query.one_way ? '→' : '⇄'} {query.to.label}</p>
        <p className="text-sm text-muted">
          {[`${fmtDay(query.date_from)} – ${fmtDay(query.date_to)}`,
            query.one_way ? 'solo ida' : fmtNightsRange(query.min_nights, query.max_nights),
            n > 1 && `${n} viajeros`].filter(Boolean).join(' · ')}
        </p>
      </div>
      <Button variant="secondary" className="h-11" onClick={onEdit}><Pencil /> Cambiar</Button>
    </Card>
  )
}

function RouteSearcher({ search, problem }: { search: RouteSearch | undefined; problem: string[] }) {
  const qc = useQueryClient()
  const [, setParams] = useSearchParams()
  const [form, setForm] = useState<RouteForm>(() => (search ? routeFormFrom(search.query) : blankRouteForm()))
  /** Qué extremo marca el siguiente toque en el mapa. */
  const [side, setSide] = useState<Side>('from')
  const [changing, setChanging] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [picked, setPicked] = useState('')
  const [opened, setOpened] = useState('')
  /** El resultado entero, no su id: mientras se busca puede salir de la lista al llegar otro mejor. */
  const [toWatch, setToWatch] = useState<RouteResult | null>(null)
  const mapRef = useRef<HTMLDivElement>(null)
  const resultsRef = useRef<HTMLElement>(null)
  const errorRef = useRef<HTMLDivElement>(null)

  const editing = changing || !search
  const results = search?.results ?? []
  const selected = results.find((r) => r.id === picked) ?? results[0]
  const patch = (p: Partial<RouteForm>) => setForm((f) => ({ ...f, ...p }))

  const setPoint = (which: Side, p: MapPoint | null) => {
    patch({ [which]: p })
    // Primero el origen y después el destino: con uno marcado, el siguiente toque es para el otro si falta.
    if (p && which === 'from' && !form.to) setSide('to')
    if (p && which === 'to' && !form.from) setSide('from')
  }

  const reverse = useMutation({
    mutationFn: ({ point }: { which: Side; point: MapPoint }) =>
      get<{ place: GeocodedPlace }>(`/geocode/reverse?lat=${point.lat}&lon=${point.lon}`),
    onSuccess: ({ place }, { which, point }) => {
      // Solo pone nombre si el punto sigue siendo ese (puede haber tocado otro sitio entretanto).
      setForm((f) => (f[which]?.lat === point.lat && f[which]?.lon === point.lon ? { ...f, [which]: { ...point, label: place.label } } : f))
    },
    onError: () => toast.info('No hemos podido poner nombre al punto', { description: 'Puedes buscar igualmente: el punto está bien marcado.' }),
  })

  const onMapPick = (lat: number, lon: number) => {
    const point = tappedPoint(lat, lon)
    setPoint(side, point)
    reverse.mutate({ which: side, point })
  }

  const start = useMutation({
    mutationFn: (query: RouteQuery) => post<{ search: RouteSearch }>('/route-search', query),
    onSuccess: ({ search: created }) => {
      qc.setQueryData(keys.routeSearch(created.id), created)
      setParams({ s: created.id }, { replace: true })
      setErrors([])
      setPicked('')
      setOpened('')
      setChanging(false)
      requestAnimationFrame(() => {
        window.scrollTo({ top: 0 })
        resultsRef.current?.focus({ preventScroll: true })
      })
    },
    onError: (e) => showErrors(errorList(e)),
  })

  const showErrors = (list: string[]) => {
    setErrors(list)
    requestAnimationFrame(() => errorRef.current?.scrollIntoView({ block: 'center' }))
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!form.from || !form.to) return showErrors(missingPoints(form))
    start.mutate(routeQueryFrom(form, form.from, form.to))
  }

  const edit = () => {
    if (search) setForm(routeFormFrom(search.query))
    setChanging(true)
  }

  const ends = editing || !search ? form : search.query

  return (
    <>
      <div ref={errorRef} className="scroll-mt-20"><ErrorBox errors={[...problem, ...errors]} className="mb-4" /></div>
      <form onSubmit={submit} noValidate className="grid items-start gap-4 lg:grid-cols-2">
        {editing ? (
          <Card aria-label="De dónde a dónde" className="space-y-4">
            {SIDES.map((s) => (
              <PointField key={s.side} label={s.label} value={form[s.side]} onChange={(p) => setPoint(s.side, p)}
                onFocus={() => setSide(s.side)} placeholder={s.side === 'from' ? 'Calle Sierpes, Sevilla' : 'Agaete, Gran Canaria'} />
            ))}
            <p className="text-xs text-muted">
              Lo que buscas en el mapa y los puntos que tocas se envían a OpenStreetMap para ponerles nombre. Escribir no envía nada.
            </p>
          </Card>
        ) : <QuerySummary query={search.query} onEdit={edit} />}

        <div ref={mapRef} className="min-w-0 scroll-mt-20 space-y-2 lg:sticky lg:top-20 lg:col-start-2 lg:row-span-3 lg:row-start-1">
          {editing && (
            <div role="group" aria-label="Qué marca el siguiente toque en el mapa" className="grid grid-cols-2 gap-1 rounded-xl bg-surface-2 p-1">
              {SIDES.map((s) => (
                <button key={s.side} type="button" aria-pressed={side === s.side} onClick={() => setSide(s.side)}
                  className={cn('min-h-11 rounded-lg px-3 text-sm font-medium transition', side === s.side ? 'bg-surface text-fg shadow-sm' : 'text-muted hover:text-fg')}>
                  {s.mark}
                </button>
              ))}
            </div>
          )}
          <RouteMap from={ends.from} to={ends.to} steps={editing ? undefined : selected?.out.steps} onPick={editing ? onMapPick : undefined}
            size={editing ? 'h-[45svh]' : 'h-[30svh] sm:h-[45svh]'} />
        </div>

        {editing && (
          <Card aria-label="Cómo y cuándo" className="space-y-4">
            <RouteSearchFields form={form} onChange={patch} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" className="h-11 flex-1" loading={start.isPending}>{!start.isPending && <Search />} Buscar rutas</Button>
              {search && <Button variant="ghost" className="h-11" onClick={() => { setChanging(false); setErrors([]) }}>Volver a los resultados</Button>}
            </div>
          </Card>
        )}
      </form>

      {search && !editing && (
        <section ref={resultsRef} tabIndex={-1} aria-label="Rutas encontradas" className="mt-4 space-y-4 outline-none">
          <RouteSearchStatus search={search} onRepeat={() => start.mutate(search.query)} repeating={start.isPending} />
          {results.length > 0 && (
            <div className="grid items-start gap-4 lg:grid-cols-3">
              {results.map((r) => (
                <RouteResultCard key={r.id} r={r} many={search.query.party.travelers.length > 1} selected={r.id === selected?.id}
                  open={r.id === opened}
                  onToggle={() => { setPicked(r.id); setOpened(r.id === opened ? '' : r.id) }} onShowMap={() => mapRef.current?.scrollIntoView({ block: 'start' })}
                  onWatch={() => { setPicked(r.id); setToWatch(r) }} />
              ))}
            </div>
          )}
        </section>
      )}
      {search && toWatch && <WatchRouteDialog searchId={search.id} query={search.query} result={toWatch} onClose={() => setToWatch(null)} />}
    </>
  )
}

/** Buscador de rutas: la forma principal de crear un viaje. La búsqueda vive en el servidor y su id va en `?s=`, así que
 *  al volver a la página se retoma. */
export function TripSearchPage() {
  useTitle('Buscar un viaje')
  const [params] = useSearchParams()
  const id = params.get('s') ?? ''
  const search = useRouteSearch(id)
  if (id && search.isPending) return <PageLoading label="Recuperando tu búsqueda…" />

  // Caducada (o perdida al reiniciar el servidor): ya no hay nada que vigilar, así que se vuelve al formulario.
  const gone = search.error instanceof ApiError && search.error.status === 404
  return (
    <>
      <PageHeader
        title="Buscar un viaje"
        description="Di de dónde a dónde vas y buscamos la ruta más barata, la más rápida y la más equilibrada, en vuelo, barco, tren o bus."
        actions={<Link to="/trips/new" className="inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-2">Crearlo a mano</Link>}
      />
      <RouteSearcher search={gone ? undefined : search.data} problem={search.error ? errorList(search.error) : []} />
    </>
  )
}
