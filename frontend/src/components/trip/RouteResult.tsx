import { AlertTriangle, Bell, ChevronDown, Clock, Map } from 'lucide-react'
import { useId } from 'react'
import type { RouteResult, RouteStep, RouteWay } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/card'
import { cn } from '@/lib/cn'
import { fmtDay, fmtNights, fmtPrice } from '@/lib/format'
import { KIND_ICONS, useKind } from '@/lib/kinds'
import { ROUTE_LABELS, approx, breakdownText, fmtDuration, labelsText, wayEstimated } from '@/lib/routes'
import { StepList } from './RouteSteps'

function SummaryItem({ s }: { s: RouteStep }) {
  const kind = useKind(s.kind ?? 'flight')
  const Icon = KIND_ICONS[kind.key]
  return (
    <li className="flex items-start gap-2">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 break-words"><span className="sr-only">{kind.noun}: </span>{s.from.label} → {s.to.label}</span>
    </li>
  )
}

/** Los trayectos de la ida de un vistazo: icono y ruta de cada billete. */
const Summary = ({ way }: { way: RouteWay }) => (
  <ul className="space-y-1 text-sm">
    {way.steps.filter((s) => s.type === 'segment').map((s, i) => <SummaryItem key={i} s={s} />)}
  </ul>
)

const Way = ({ title, way }: { title: string; way: RouteWay }) => (
  <div className="space-y-3">
    <h4 className="text-sm font-semibold">
      {title}: {fmtDay(way.date)}
      <span className="block text-xs font-normal text-muted">
        {approx(fmtDuration(way.minutes), wayEstimated(way))} de puerta a puerta
        {way.connection?.confirmed && way.connection.wait != null && ` · ${fmtDuration(way.connection.wait)} entre los dos billetes`}
      </span>
      {way.buffer > 0 && (
        <span className="block text-xs font-normal text-muted">
          Incluye {approx(fmtDuration(way.buffer), wayEstimated(way))} de esperas y embarques
        </span>
      )}
    </h4>
    <StepList steps={way.steps} label={`Pasos de la ${title.toLowerCase()}`} />
  </div>
)

/** Tarjeta de una ruta. Las tres enseñan lo mismo y en el mismo orden para compararlas; al abrir los pasos de una se
 *  pinta en el mapa (`selected`: la que está pintada). */
export function RouteResultCard({ r, many, selected, open, onToggle, onShowMap, onWatch }: {
  r: RouteResult
  /** Más de un viajero: también el precio por persona. */
  many: boolean
  selected: boolean
  /** Con los pasos y los enlaces de compra a la vista. */
  open: boolean
  onToggle: () => void
  onShowMap: () => void
  onWatch: () => void
}) {
  const id = useId()
  const name = labelsText(r.labels)
  return (
    <article aria-labelledby={id} className={cn('min-w-0 rounded-2xl border bg-surface p-4 shadow-card sm:p-5', selected ? 'border-accent' : 'border-line')}>
      <h3 id={id} className="flex flex-wrap gap-1.5">
        <span className="sr-only">{name}</span>
        {r.labels.map((l) => <Badge key={l} tone={l === 'cheapest' ? 'deal' : 'accent'}><span aria-hidden="true">{ROUTE_LABELS[l]}</span></Badge>)}
      </h3>
      <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
        {approx(fmtPrice(r.total), r.access > 0)}
        <span className="ml-2 text-sm font-normal tracking-normal text-muted">{many ? 'en total' : 'de puerta a puerta'}</span>
      </p>
      <p className="text-sm text-muted">{breakdownText(r)}</p>
      {many && <p className="text-sm text-muted">{approx(fmtPrice(r.per_person), r.access > 0)} por persona, de puerta a puerta</p>}
      <p className="mt-2 flex items-center gap-1.5 text-sm font-medium">
        <Clock className="size-4 text-muted" aria-hidden="true" />
        {approx(fmtDuration(r.minutes), r.minutes_estimated)}
        <span className="font-normal text-muted">{r.ret ? 'entre ida y vuelta' : 'de ida'}</span>
      </p>
      <p className="mt-1 text-sm">
        {fmtDay(r.out.date)}{r.ret && <> → {fmtDay(r.ret.date)}{r.nights != null && ` · ${fmtNights(r.nights)}`}</>}
      </p>

      {!open && <div className="mt-3"><Summary way={r.out} /></div>}

      {r.warnings.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-xl border border-warn/30 bg-warn/10 p-3 text-sm text-warn">
          {r.warnings.map((w) => (
            <li key={w} className="flex gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{w}</li>
          ))}
        </ul>
      )}

      {open && (
        <div className="mt-4 space-y-4 border-t border-line pt-4">
          <Way title="Ida" way={r.out} />
          {r.ret && <Way title="Vuelta" way={r.ret} />}
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button className="h-11 flex-1" onClick={onWatch}><Bell /> Vigilar</Button>
        <Button variant="secondary" className="h-11 flex-1" onClick={onToggle} aria-expanded={open}>
          <ChevronDown className={cn('transition', open && 'rotate-180')} /> {open ? 'Ocultar los pasos' : 'Ver los pasos'}
        </Button>
        {open && (
          <Button variant="secondary" className="h-11 flex-1" onClick={onShowMap}><Map /> Ver en el mapa</Button>
        )}
      </div>
    </article>
  )
}
