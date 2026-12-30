import { ArrowLeftRight, ArrowRight } from 'lucide-react'
import type { Watch } from '@/api/types'
import { cn } from '@/lib/cn'
import { KIND_ICONS, legPlaces, useKind } from '@/lib/kinds'

/** «SVQ → TCI» (o «Santa Cruz de Tenerife ⇄ Agaete», con el icono de su transporte) con aspecto de billete. */
export function RoutePill({ leg, roundTrip = false }: { leg: Parameters<typeof legPlaces>[0] & Pick<Watch, 'kind'>; roundTrip?: boolean }) {
  const { origin, destination } = legPlaces(leg)
  const kind = useKind(leg.kind)
  const flight = leg.kind === 'flight'
  const Icon = KIND_ICONS[leg.kind]
  const Arrow = roundTrip ? ArrowLeftRight : ArrowRight
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-lg bg-surface-2 px-2 py-0.5 text-xs font-semibold',
      flight && 'font-mono tracking-wider')}>
      {!flight && <Icon className="size-3 shrink-0 text-muted" aria-label={kind.noun} />}
      {origin}
      <Arrow className="size-3 shrink-0 text-muted" aria-label={roundTrip ? 'ida y vuelta' : 'solo ida'} />
      {destination}
    </span>
  )
}
