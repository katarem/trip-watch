import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Dialog } from 'radix-ui'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { errorList, post } from '@/api/client'
import { keys, useChannels } from '@/api/queries'
import type { RouteQuery, RouteResult, Trip } from '@/api/types'
import { Button, buttonClass } from '@/components/ui/button'
import { ErrorBox } from '@/components/ui/feedback'
import { Field, Input } from '@/components/ui/form'
import { fmtPrice } from '@/lib/format'
import { tripPath } from '@/lib/paths'
import { shortLabel } from '@/lib/routes'

/** Bajada sobre lo habitual con la que avisa un viaje nuevo (la del formulario); se cambia después al editarlo. */
const DISCOUNT = 30

/** «Vigilar»: nombre y precio máximo, y el servidor crea el viaje con la ruta y los precios que ya encontró. */
export function WatchRouteDialog({ searchId, query, result, onClose }: {
  searchId: string
  query: RouteQuery
  result: RouteResult
  onClose: () => void
}) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const channels = useChannels('').data
  const [name, setName] = useState(`${shortLabel(query.from)} ${result.ret ? '⇄' : '→'} ${shortLabel(query.to)}`)
  const [max, setMax] = useState('')
  const active = channels?.filter((c) => c.enabled) ?? []

  const create = useMutation({
    mutationFn: () => post<{ trip: Trip }>(`/route-search/${encodeURIComponent(searchId)}/trips`, {
      result: result.id, name, max_total: max.trim() || null, max_per_person: null, discount_pct: DISCOUNT, channel_ids: null,
    }),
    onSuccess: ({ trip }) => {
      qc.invalidateQueries({ queryKey: keys.trips })
      toast.success('Viaje creado', { description: 'Ya tiene sus primeros precios; se comprobará en cada ronda.' })
      navigate(tripPath(trip.id))
    },
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    create.mutate()
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm data-[state=open]:animate-[fade-in_150ms_ease-out]" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-line bg-surface p-5 shadow-2xl data-[state=open]:animate-[pop-in_180ms_ease-out]">
          <Dialog.Title className="text-lg font-semibold">Vigilar esta ruta</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted">
            Se guarda como un viaje con esta misma ruta, y miramos todas las fechas y noches de la búsqueda.
          </Dialog.Description>
          <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
            <ErrorBox errors={create.isError ? errorList(create.error) : []} />
            <Field label="Nombre">
              {(id) => <Input id={id} className="h-11 text-base sm:text-sm" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />}
            </Field>
            <Field label="Precio máximo de puerta a puerta (€, opcional)"
              hint={`Cuenta los billetes y también los accesos estimados, para todos los viajeros. Ahora: ${fmtPrice(result.total)}, de los que ≈ ${fmtPrice(result.access)} son accesos.`}>
              {(id, hint) => <Input id={id} aria-describedby={hint} className="h-11 text-base sm:text-sm" inputMode="decimal" value={max}
                onChange={(e) => setMax(e.target.value)} placeholder={String(Math.floor(result.total))} />}
            </Field>
            <p className="text-sm text-muted">
              También avisa si baja un {DISCOUNT} % sobre lo habitual.{' '}
              {channels && (active.length ? <>Avisará a: {active.map((c) => c.name).join(', ')}. </> : (
                <>No tienes canales de aviso activos: <Link to="/profile" className="text-accent underline underline-offset-2">añade uno en tu perfil</Link>. </>
              ))}
              Podrás cambiarlo todo menos la ruta al editar el viaje.
            </p>
            <div className="flex justify-end gap-2">
              <Dialog.Close className={buttonClass('secondary', 'md', 'h-11')}>Cancelar</Dialog.Close>
              <Button type="submit" className="h-11" loading={create.isPending}>Crear viaje</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
