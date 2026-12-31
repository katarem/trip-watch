import { describe, expect, it } from 'vitest'
import type { RouteStep, RouteWay } from '@/api/types'
import {
  approx, blankRouteForm, breakdownText, fmtDuration, labelsText, missingPoints, routeFormFrom, routeLines, routeNodes,
  routeQueryFrom, shortLabel, tappedPoint, wayEstimated,
} from './routes'

const home = { label: 'Sevilla, España', lat: 37.39, lon: -5.99 }
const svq = { label: 'Sevilla (SVQ)', lat: 37.42, lon: -5.9 }
const tfn = { label: 'Tenerife Norte (TFN)', lat: 28.48, lon: -16.34 }
const step = (s: Partial<RouteStep>): RouteStep => ({
  type: 'access', mode: 'local', kind: null, from: home, to: svq, km: 10, minutes: 25, price: 2.5, estimated: true,
  minutes_estimated: true, provider: null, link: null, departs_at: null, arrives_at: null, ...s,
})
const flight = step({ type: 'segment', mode: null, kind: 'flight', from: svq, to: tfn, estimated: false, minutes_estimated: false })

describe('textos de una ruta', () => {
  it('duración', () => {
    expect([0, 45, 120, 151, 1500.4].map(fmtDuration)).toEqual(['0 min', '45 min', '2 h', '2 h 31 min', '25 h'])
  })
  it('etiquetas: una opción puede llevar varias', () => {
    expect(labelsText(['cheapest'])).toBe('Más barata')
    expect(labelsText(['cheapest', 'balanced'])).toBe('Más barata y más equilibrada')
    expect(labelsText(['cheapest', 'fastest', 'balanced'])).toBe('Más barata, más rápida y más equilibrada')
    expect(labelsText([])).toBe('Otra ruta')
  })
  it('separa los billetes de los accesos, que son estimados', () => {
    expect(breakdownText({ tickets: 85, access: 12.5 })).toBe('billetes 85 € + accesos ≈ 12,50 €')
    expect(breakdownText({ tickets: 85, access: 0 })).toBe('billetes 85 €')
    expect(approx('5 h', true)).toBe('≈ 5 h')
    expect(approx('5 h', false)).toBe('5 h')
  })
  it('la duración es estimada si falta alguna hora o el enlace no está confirmado', () => {
    const way: RouteWay = { date: '2027-02-01', minutes: 155, price: 40, access: 0, buffer: 0, connection: null, steps: [flight] }
    expect(wayEstimated(way)).toBe(false)
    expect(wayEstimated({ ...way, steps: [step({}), flight] })).toBe(true)
    expect(wayEstimated({ ...way, connection: { confirmed: false, wait: null } })).toBe(true)
    expect(wayEstimated({ ...way, connection: { confirmed: true, wait: 200 } })).toBe(false)
  })
  it('nombres de los puntos', () => {
    expect(shortLabel(home)).toBe('Sevilla')
    expect(tappedPoint(28.1234567, -15.7)).toEqual({ label: 'Punto en el mapa (28,123; -15,700)', lat: 28.12346, lon: -15.7 })
  })
})

describe('la ruta en el mapa', () => {
  it('distingue los billetes de los accesos y no repite los puntos', () => {
    const steps = [step({}), flight, step({ from: tfn, to: home })]
    expect(routeLines(steps).map((l) => l.ticket)).toEqual([false, true, false])
    expect(routeLines(steps)[0].from).toEqual([37.39, -5.99])
    expect(routeNodes([...steps, flight]).map((p) => p.label)).toEqual([svq.label, tfn.label])
  })
})

describe('formulario del buscador', () => {
  it('empieza mañana y dura 30 días', () => {
    const f = blankRouteForm(new Date(2026, 11, 31))
    expect([f.date_from, f.date_to]).toEqual(['2027-01-01', '2027-01-31'])
    expect(missingPoints(f)).toHaveLength(2)
    expect(missingPoints({ ...f, from: home, to: tfn })).toEqual([])
  })
  it('una búsqueda guardada vuelve al formulario tal cual', () => {
    const f = { ...blankRouteForm(), from: home, to: tfn, travelers: [{ age: '', resident: 'canarias' }, { age: '0', resident: '' }] }
    const q = routeQueryFrom(f, home, tfn)
    expect(q.party.travelers).toEqual([{ age: null, resident: 'canarias' }, { age: 0, resident: '' }])
    expect(q.min_nights).toBe(3)
    expect(routeFormFrom(q)).toEqual(f)
  })
})
