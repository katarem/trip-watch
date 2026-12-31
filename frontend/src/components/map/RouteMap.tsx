import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import type { MapPoint, RouteStep } from '@/api/types'
import { cn } from '@/lib/cn'
import { routeLines, routeNodes } from '@/lib/routes'
import './map.css'

const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
const ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
/** Al empezar: España entera, con las Canarias. */
const HOME: L.LatLngBoundsLiteral = [[27.5, -18.3], [43.9, 4.4]]

const icon = (letter: string) => L.divIcon({ className: 'fw-map-point', html: letter, iconSize: [28, 28] })

/** Mapa con el origen (A), el destino (B) y la ruta elegida. Con `onPick`, tocarlo marca un punto. Todo lo que hace se
 *  puede hacer también con los campos «Desde» y «Hasta». */
export function RouteMap({ from, to, steps, onPick, size }: {
  from: MapPoint | null
  to: MapPoint | null
  /** La ida de la ruta elegida. */
  steps?: RouteStep[]
  onPick?: (lat: number, lon: number) => void
  /** Clases del alto: nunca más del 45 % de la pantalla, para que en el móvil se vea que la página sigue. */
  size: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layer = useRef<L.LayerGroup | null>(null)
  const hintId = useId()
  // Con el dedo, el mapa se mueve con dos: con uno se sigue desplazando la página, que si no se quedaría atrapada en él.
  const [touch] = useState(() => window.matchMedia('(pointer: coarse)').matches)
  const pick = useEffectEvent((lat: number, lon: number) => onPick?.(lat, lon))

  useEffect(() => {
    const el = box.current
    if (!el) return
    const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const m = L.map(el, {
      zoomControl: false, dragging: !touch, scrollWheelZoom: false, doubleClickZoom: false,
      zoomAnimation: animate, fadeAnimation: animate, markerZoomAnimation: animate, inertia: animate,
    }).fitBounds(HOME)
    m.attributionControl.setPrefix(false)
    L.control.zoom({ zoomInTitle: 'Acercar', zoomOutTitle: 'Alejar' }).addTo(m)
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m)
    m.on('click', (e) => {
      const p = e.latlng.wrap()
      pick(p.lat, p.lng)
    })
    // La rueda solo amplía el mapa cuando se está usando (tiene el foco); si no, desplaza la página.
    const wheelOn = () => m.scrollWheelZoom.enable()
    const wheelOff = () => m.scrollWheelZoom.disable()
    el.addEventListener('focus', wheelOn)
    el.addEventListener('blur', wheelOff)
    const resize = new ResizeObserver(() => m.invalidateSize({ animate: false }))
    resize.observe(el)
    map.current = m
    layer.current = L.layerGroup().addTo(m)
    return () => {
      resize.disconnect()
      el.removeEventListener('focus', wheelOn)
      el.removeEventListener('blur', wheelOff)
      m.remove()
      map.current = null
      layer.current = null
    }
  }, [touch])

  useEffect(() => {
    const m = map.current
    const g = layer.current
    if (!m || !g) return
    g.clearLayers()
    const lines = routeLines(steps ?? [])
    for (const l of lines) {
      L.polyline([l.from, l.to], {
        className: 'fw-map-line', weight: l.ticket ? 4 : 3, dashArray: l.ticket ? undefined : '2 8', interactive: false,
      }).addTo(g)
    }
    for (const n of routeNodes(steps ?? [])) {
      L.circleMarker([n.lat, n.lon], { className: 'fw-map-node', radius: 6, weight: 3, fillOpacity: 1, interactive: false }).addTo(g)
    }
    const points = [from && { p: from, letter: 'A' }, to && { p: to, letter: 'B' }].filter((x) => !!x)
    for (const { p, letter } of points) {
      L.marker([p.lat, p.lon], { icon: icon(letter), interactive: false, keyboard: false }).addTo(g)
    }
    // Encuadre: la ruta, entera; los puntos sueltos, solo si se quedan fuera (tocar el mapa no lo mueve).
    const bounds = L.latLngBounds([...points.map(({ p }) => L.latLng(p.lat, p.lon)), ...lines.flatMap((l) => [L.latLng(l.from), L.latLng(l.to)])])
    if (!bounds.isValid() || (!lines.length && m.getBounds().contains(bounds))) return
    m.invalidateSize({ animate: false }) // el alto puede acabar de cambiar
    m.fitBounds(bounds, { padding: [36, 36], maxZoom: 10, animate: false })
  }, [from, to, steps, touch])

  return (
    <div className="space-y-1.5">
      {/* `isolate`: las capas de Leaflet (z-index 400–1000) no tapan la cabecera ni las listas de los campos. */}
      <div className={cn('isolate max-h-112 overflow-hidden rounded-xl border border-line', size, onPick && 'fw-map-pick')}>
        {/* Sus clases no pueden cambiar: Leaflet añade aquí las suyas y React las borraría al reescribirlas. */}
        <div ref={box} role="application" aria-label="Mapa de la ruta" aria-describedby={hintId} className="fw-map size-full" />
      </div>
      <p id={hintId} className="text-xs text-muted">
        {onPick && 'Toca el mapa para marcar un punto, o escríbelo en su campo. '}
        {touch ? 'Muévelo y amplíalo con dos dedos.' : 'Muévelo arrastrando o con las flechas y amplíalo con + y −.'}
      </p>
    </div>
  )
}
