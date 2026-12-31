import { ArrowUpRight, Footprints, TramFront } from 'lucide-react'
import { useProviders } from '@/api/queries'
import type { RouteStep, TripRoute, TripRouteWay } from '@/api/types'
import { Card, CardHeader } from '@/components/ui/card'
import { cn } from '@/lib/cn'
import { fmtClock, fmtPrice } from '@/lib/format'
import { KIND_ICONS, useKind } from '@/lib/kinds'
import { approx, fmtDuration, shortLabel } from '@/lib/routes'

const HOW = { walk: 'A pie', local: 'Transporte local' } as const

/** Cuánto se tarda, cuánto cuesta y a qué hora es un paso, con «≈» en lo estimado. */
function stepFacts(s: RouteStep): string {
  const free = s.type !== 'segment' && !s.price
  return [
    fmtClock(s.departs_at, s.arrives_at),
    s.minutes != null && approx(fmtDuration(s.minutes), s.minutes_estimated),
    s.type !== 'segment' && s.km != null && `${s.km < 10 ? s.km.toFixed(1).replace('.', ',') : Math.round(s.km)} km`,
    // El precio de un billete va en su enlace de compra.
    s.type !== 'segment' && !free && approx(fmtPrice(s.price), s.estimated),
  ].filter(Boolean).join(' · ')
}

function Step({ s }: { s: RouteStep }) {
  const provider = useProviders()
  const kind = useKind(s.kind ?? 'flight')
  const ticket = s.type === 'segment'
  const Icon = s.kind ? KIND_ICONS[s.kind] : s.mode === 'walk' ? Footprints : TramFront
  const facts = stepFacts(s)
  return (
    <li className="flex gap-3 text-sm">
      <span className={cn('mt-0.5 grid size-7 shrink-0 place-items-center rounded-full [&_svg]:size-4',
        ticket ? 'bg-accent-soft text-accent' : 'bg-surface-2 text-muted')}>
        <Icon aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 pb-3">
        <p className={cn('break-words', ticket && 'font-medium')}>
          {ticket ? <>{kind.noun.charAt(0).toUpperCase() + kind.noun.slice(1)}: {s.from.label} → {s.to.label}</>
            : <>{HOW[s.mode ?? 'local']} {s.type === 'transfer' ? 'para el transbordo, ' : ''}hasta {shortLabel(s.to)}</>}
        </p>
        {facts && <p className="text-xs text-muted">{facts}{!ticket && s.estimated && ' (estimado)'}</p>}
        {ticket && s.link && s.provider && (
          <a href={s.link} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 font-medium text-accent underline underline-offset-2">
            {provider(s.provider).label} {approx(fmtPrice(s.price), s.estimated)}
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
            <span className="sr-only">(se abre en otra pestaña)</span>
          </a>
        )}
        {ticket && s.estimated && s.price != null && <p className="text-xs text-muted">Precio de un adulto por el número de plazas (estimado).</p>}
      </div>
    </li>
  )
}

/** Un acceso de unos metros (el punto elegido es la propia estación) no dice nada. */
const worthShowing = (s: RouteStep) => s.type === 'segment' || s.km == null || s.km >= 0.05

/** Los pasos de un sentido, de puerta a puerta. */
export const StepList = ({ steps, label }: { steps: RouteStep[]; label: string }) => (
  <ol aria-label={label}>
    {steps.filter(worthShowing).map((s, i) => <Step key={`${i}-${s.type}`} s={s} />)}
  </ol>
)

function RouteWay({ title, way }: { title: string; way: TripRouteWay }) {
  return (
    <div className="min-w-0 space-y-3">
      <h3 className="text-sm font-medium">
        {title} <span className="font-normal text-muted">· ≈ {fmtDuration(way.minutes)} · accesos ≈ {fmtPrice(way.cost)}</span>
      </h3>
      <StepList steps={way.steps} label={`Pasos de la ${title.toLowerCase()}`} />
    </div>
  )
}

/** La ruta de un viaje creado desde el mapa: en su detalle y, en solo lectura, en su formulario. */
export function TripRouteCard({ route, readOnly = false, className }: { route: TripRoute; readOnly?: boolean; className?: string }) {
  return (
    <Card className={className} aria-labelledby="ruta">
      <CardHeader id="ruta" title="Ruta de puerta a puerta"
        description={`${route.from.label} → ${route.to.label}. ${readOnly
          ? 'No se puede cambiar aquí: para ir por otro camino, busca la ruta en el mapa y crea otro viaje.'
          : 'Los accesos y los tiempos con «≈» son estimaciones; el total del viaje los incluye.'}`} />
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        <RouteWay title="Ida" way={route.out} />
        {route.ret && <RouteWay title="Vuelta" way={route.ret} />}
      </div>
    </Card>
  )
}
