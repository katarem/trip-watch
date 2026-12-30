/** Transportes (`app/kinds.py`): cómo se llama cada uno y su icono. */
import { Bus, Hotel, Plane, Ship, TrainFront, type LucideIcon } from 'lucide-react'
import { useMeta } from '@/api/queries'
import { priceExtras } from '@/lib/format'
import type { KindKey, KindMeta, Watch } from '@/api/types'

export const KIND_ICONS: Record<KindKey, LucideIcon> = { flight: Plane, ship: Ship, train: TrainFront, bus: Bus, hotel: Hotel }

/** Datos de un transporte (de /meta), con un valor razonable mientras llegan. */
export function useKind(kind: KindKey): KindMeta {
  const found = useMeta().data?.kinds.find((k) => k.key === kind)
  return found ?? {
    key: kind, label: 'Vuelos', noun: 'vuelo', plural: 'vuelos', node: 'airport', node_label: 'aeropuerto',
    available: true, since: '', transport: true, stop: 'escala', vehicle: false,
  }
}

/** Cómo se escriben los lugares de un tramo: el código en los vuelos (SVQ) y el nombre en el resto, donde el código no
 *  dice nada (el mismo criterio que `places.route_name`). */
export function legPlaces(leg: Pick<Watch, 'kind' | 'origin' | 'destination' | 'origin_place' | 'destination_place'>) {
  if (leg.kind === 'flight') return { origin: leg.origin, destination: leg.destination }
  return { origin: leg.origin_place?.name || leg.origin, destination: leg.destination_place?.name || leg.destination }
}

/** `priceExtras` con las palabras del transporte de la web de cada precio («1 escala», «1 transbordo»). */
export function usePriceExtras() {
  const meta = useMeta().data
  return (p: Parameters<typeof priceExtras>[0] & { provider: string }): string => {
    const kind = meta?.providers.find((x) => x.key === p.provider)?.kind
    return priceExtras(p, meta?.kinds.find((k) => k.key === kind)?.stop)
  }
}
