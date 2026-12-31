import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { errorList, post } from '@/api/client'
import { keys } from '@/api/queries'
import type { Status } from '@/api/types'

/** Título de la pestaña del navegador. */
export function useTitle(title: string | undefined) {
  useEffect(() => {
    document.title = title ? `${title} · Trip Watch` : 'Trip Watch'
  }, [title])
}

/** Un valor que se queda quieto `ms` antes de darse por bueno (para no consultar en cada tecla). */
export function useDebounced<T>(value: T, ms = 150): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/** Lanza una comprobación de todos los viajes del usuario y marca la ronda como en curso. */
export function useRunNow() {
  return useRun(() => '/run')
}

/** Comprueba los tramos de un viaje y después recalcula el viaje. */
export function useRunTrip() {
  return useRun((tripId: number) => `/trips/${tripId}/run`)
}

function useRun<T>(path: (arg: T) => string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (arg: T) => post<{ started: boolean }>(path(arg)),
    onSuccess: ({ started }) => {
      if (!started) {
        toast.info('Ya hay una comprobación en marcha.')
        return
      }
      qc.setQueryData<Status>(keys.status, (s) => ({ current: '', next_run: null, ...s, running: true }))
      toast('Comprobación lanzada', { description: 'Te avisamos al terminar; puedes seguir usando el panel.' })
      setTimeout(() => qc.invalidateQueries({ queryKey: keys.status }), 800)
    },
    onError: (e) => toast.error(errorList(e)[0]),
  })
}
