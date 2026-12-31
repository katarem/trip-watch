import { useMutation, useQueryClient } from '@tanstack/react-query'
import { MapPinOff, RotateCcw, X } from 'lucide-react'
import { toast } from 'sonner'
import { del, errorList } from '@/api/client'
import { keys } from '@/api/queries'
import type { RouteSearch } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState, Spinner } from '@/components/ui/feedback'

const PHASES = {
  coverage: 'Mirando qué webs operan cada trayecto…', prices: 'Pidiendo precios…', done: 'Terminando…',
} as const

const REASONS = {
  near: 'Está muy cerca', no_nodes: 'No hay de dónde salir o a dónde llegar', no_routes: 'No hay ninguna ruta',
  no_prices: 'No hay precios en esas fechas',
} as const

/** Avance de una búsqueda en marcha, con su botón para cancelarla. */
function Progress({ search }: { search: RouteSearch }) {
  const qc = useQueryClient()
  const { done, total } = search.progress
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
  const cancel = useMutation({
    mutationFn: () => del(`/route-search/${encodeURIComponent(search.id)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.routeSearch(search.id) }),
    onError: (e) => toast.error(errorList(e)[0]),
  })
  return (
    <Card aria-label="Avance de la búsqueda" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <Spinner className="size-4 shrink-0 text-accent" /> <span role="status">{PHASES[search.phase]}</span>
        </p>
        <Button variant="secondary" className="h-11" onClick={() => cancel.mutate()} loading={cancel.isPending}>
          {!cancel.isPending && <X />} Cancelar
        </Button>
      </div>
      <div role="progressbar" aria-label="Avance" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-muted">
        Puede tardar unos minutos: a cada web se le pregunta despacio. Las rutas van saliendo aquí; puedes salir y volver,
        que la búsqueda sigue.
      </p>
    </Card>
  )
}

/** Cómo va o cómo ha acabado una búsqueda: avance, mensaje de cada caso y qué hay que saber de los resultados. */
export function RouteSearchStatus({ search, onRepeat, repeating }: { search: RouteSearch; onRepeat: () => void; repeating: boolean }) {
  const n = search.results.length
  const repeat = <Button variant="secondary" className="h-11" onClick={onRepeat} loading={repeating}>{!repeating && <RotateCcw />} Repetir la búsqueda</Button>
  return (
    <div className="space-y-3">
      {search.status === 'running' ? <Progress search={search} /> : (
        <>
          <p role="status" className="sr-only">
            {n ? `Búsqueda terminada: ${n} ${n === 1 ? 'ruta' : 'rutas'}.` : 'Búsqueda terminada sin rutas.'}
          </p>
          {search.status === 'cancelled' || search.status === 'error' ? (
            <Card className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm">
                {search.status === 'cancelled' ? 'Búsqueda cancelada.' : search.message || 'La búsqueda ha fallado.'}
                {n > 0 && ' Estas son las rutas que dio tiempo a encontrar.'}
              </p>
              {repeat}
            </Card>
          ) : n === 0 && (
            <EmptyState icon={<MapPinOff />} title={search.reason ? REASONS[search.reason] : 'Sin resultados'}
              action={search.reason === 'near' ? undefined : repeat}>
              {search.message}
            </EmptyState>
          )}
        </>
      )}
      {search.notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
          {search.notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
    </div>
  )
}
