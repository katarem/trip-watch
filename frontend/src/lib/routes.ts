/** Rutas de puerta a puerta (buscador del mapa): textos, líneas del mapa y lo que se pide al servidor. */
import type { KindKey, MapPoint, RouteLabel, RouteQuery, RouteResult, RouteStep, RouteWay } from '@/api/types'
import { fmtPrice, isoDay } from '@/lib/format'

export const ROUTE_LABELS: Record<RouteLabel, string> = {
  cheapest: 'Más barata', fastest: 'Más rápida', balanced: 'Más equilibrada',
}

/** «Más barata y más rápida»: una opción puede llevar varias etiquetas. */
export function labelsText(labels: RouteLabel[]): string {
  const texts = labels.map((l) => ROUTE_LABELS[l])
  if (!texts.length) return 'Otra ruta'
  const rest = texts.slice(1).map((t) => t.toLowerCase())
  if (!rest.length) return texts[0]
  return `${[texts[0], ...rest.slice(0, -1)].join(', ')} y ${rest[rest.length - 1]}`
}

/** «45 min», «2 h», «2 h 31 min». */
export function fmtDuration(minutes: number): string {
  const total = Math.round(minutes)
  const h = Math.floor(total / 60)
  const m = total % 60
  return [h > 0 && `${h} h`, (m > 0 || h === 0) && `${m} min`].filter(Boolean).join(' ')
}

/** «≈ 12 €» si es una estimación. */
export const approx = (text: string, estimated: boolean) => (estimated ? `≈ ${text}` : text)

/** «billetes 85 € + accesos ≈ 12 €»: los accesos siempre son una estimación. */
export function breakdownText(r: Pick<RouteResult, 'tickets' | 'access'>): string {
  const tickets = `billetes ${fmtPrice(r.tickets)}`
  return r.access > 0 ? `${tickets} + accesos ≈ ${fmtPrice(r.access)}` : tickets
}

/** ¿Es una estimación lo que se tarda en este sentido? (algún paso sin horas o un enlace sin confirmar). */
export const wayEstimated = (w: RouteWay) =>
  w.steps.some((s) => s.minutes_estimated) || (!!w.connection && !w.connection.confirmed)

/** Un trozo de la ruta en el mapa: continuo en los billetes y discontinuo en los accesos y traslados. */
export interface RouteLine {
  from: [number, number]
  to: [number, number]
  ticket: boolean
}

export const routeLines = (steps: RouteStep[]): RouteLine[] =>
  steps.map((s) => ({ from: [s.from.lat, s.from.lon], to: [s.to.lat, s.to.lon], ticket: s.type === 'segment' }))

/** Dónde empieza y acaba cada billete (sin repetir): los puntos intermedios del mapa. */
export function routeNodes(steps: RouteStep[]): MapPoint[] {
  const nodes = new Map<string, MapPoint>()
  for (const s of steps) if (s.type === 'segment') for (const p of [s.from, s.to]) nodes.set(`${p.lat},${p.lon}`, p)
  return [...nodes.values()]
}

/** Nombre corto de un punto: «Agaete, Las Palmas, España» → «Agaete». */
export const shortLabel = (p: MapPoint) => p.label.split(',')[0].trim()

/** Punto tocado en el mapa, antes de saber cómo se llama. */
export function tappedPoint(lat: number, lon: number): MapPoint {
  const round = (n: number) => Math.round(n * 1e5) / 1e5
  const text = (n: number) => n.toFixed(3).replace('.', ',')
  return { label: `Punto en el mapa (${text(lat)}; ${text(lon)})`, lat: round(lat), lon: round(lon) }
}

/** Estado del formulario del buscador (los números, como texto mientras se escriben). */
export interface RouteForm {
  from: MapPoint | null
  to: MapPoint | null
  kinds: KindKey[]
  date_from: string
  date_to: string
  one_way: boolean
  min_nights: string
  max_nights: string
  /** Edad ('' = adulto) y residencia ('' = sin descuento). */
  travelers: { age: string; resident: string }[]
  large_family: string
}

/** Formulario en blanco: de mañana a 30 días después (lo mismo que busca el servidor por defecto). */
export function blankRouteForm(today: Date = new Date()): RouteForm {
  const day = (n: number) => isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n))
  return {
    from: null, to: null, kinds: [], date_from: day(1), date_to: day(31), one_way: false, min_nights: '3', max_nights: '7',
    travelers: [{ age: '', resident: '' }], large_family: '',
  }
}

/** El formulario de una búsqueda ya hecha (al volver a la página con `?s=`). */
export const routeFormFrom = (q: RouteQuery): RouteForm => ({
  from: q.from, to: q.to, kinds: q.kinds, date_from: q.date_from, date_to: q.date_to, one_way: q.one_way,
  min_nights: String(q.min_nights), max_nights: String(q.max_nights),
  travelers: q.party.travelers.map((t) => ({ age: t.age == null ? '' : String(t.age), resident: t.resident })),
  large_family: q.party.large_family,
})

/** Lo que falta para poder buscar (el resto lo valida el servidor). */
export function missingPoints(f: RouteForm): string[] {
  return [!f.from && 'Elige desde dónde sales.', !f.to && 'Elige hasta dónde vas.'].filter((e): e is string => !!e)
}

export const routeQueryFrom = (f: RouteForm, from: MapPoint, to: MapPoint): RouteQuery => ({
  from, to, kinds: f.kinds, date_from: f.date_from, date_to: f.date_to, one_way: f.one_way,
  min_nights: Number(f.min_nights) || 0, max_nights: Number(f.max_nights) || 0,
  party: {
    travelers: f.travelers.map((t) => ({ age: t.age === '' ? null : Number(t.age), resident: t.resident })),
    large_family: f.large_family,
  },
})
