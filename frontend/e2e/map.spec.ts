import { expect, test, type Page } from '@playwright/test'
import { expectAccessible, login, stubGeocoder } from './helpers'

const MAP = { name: 'Mapa de la ruta' }

async function setTheme(page: Page, name: 'Oscuro' | 'Como el sistema') {
  await page.getByRole('button', { name: /Menú de/ }).click()
  await page.getByRole('menuitemradio', { name }).click()
  await page.keyboard.press('Escape')
}

/** Elige un sitio del catálogo por su nombre (sin preguntar a OpenStreetMap). */
async function choose(page: Page, label: 'Desde' | 'Hasta', text: string, option: RegExp) {
  await page.getByRole('combobox', { name: label, exact: true }).fill(text)
  await page.getByRole('option', { name: option }).first().click()
}

const point = (label: string, lat: number, lon: number) => ({ label, lat, lon })

/** Una búsqueda simulada, para los estados que con datos de prueba duran un instante. */
const fakeSearch = (patch: object) => ({
  id: 'abc', status: 'running', phase: 'prices', progress: { done: 3, total: 10 }, reason: null, message: '', notes: [], results: [],
  query: {
    from: point('Sevilla (SVQ)', 37.418, -5.893), to: point('Agaete', 28.1, -15.708), kinds: [], date_from: '2027-02-01',
    date_to: '2027-02-28', one_way: false, min_nights: 3, max_nights: 7,
    party: { travelers: [{ age: null, resident: '' }], large_family: '' },
  },
  ...patch,
})

test.describe('buscador del mapa', () => {
  test.beforeEach(async ({ page }) => login(page))

  test('buscar en el mapa: un punto se marca tocando, eligiendo del catálogo o buscando el texto @movil', async ({ page }) => {
    const asked = await stubGeocoder(page)
    await page.goto('/trips')
    await page.getByRole('link', { name: 'Nuevo viaje' }).click()
    await expect(page).toHaveURL(/\/trips\/search$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Buscar un viaje' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Crearlo a mano' })).toHaveAttribute('href', '/trips/new')
    await expect(page.getByRole('link', { name: 'OpenStreetMap' })).toBeVisible()
    await expectAccessible(page)

    const from = page.getByRole('combobox', { name: 'Desde', exact: true })
    const to = page.getByRole('combobox', { name: 'Hasta', exact: true })

    // Sin puntos no se busca nada.
    await page.getByRole('button', { name: 'Buscar rutas' }).click()
    await expect(page.getByRole('alert')).toContainText('Elige desde dónde sales.')

    // 1. Del catálogo. Escribir no pregunta nunca a OpenStreetMap.
    await from.pressSequentially('sevilla')
    await expect(page.getByRole('listbox').getByRole('option').first()).toContainText('Buscar «sevilla» en el mapa')
    await expect(page.getByRole('option', { name: /Sevilla \(SVQ\)/ })).toBeVisible()
    await expectAccessible(page)
    await page.getByRole('option', { name: /Sevilla \(SVQ\)/ }).click()
    await expect(from).toHaveValue('Sevilla (SVQ)')
    expect(asked).toEqual([])

    // 2. Buscando el texto con Intro: si solo hay un sitio, queda marcado; si hay varios, se elige.
    await from.fill('Calle Sierpes')
    // El ratón sigue donde estaba la opción de antes: la lista se abre debajo y no debe cambiar lo que elige Intro.
    await page.waitForTimeout(100)
    await expect(page.getByRole('option', { name: 'Buscar «Calle Sierpes» en el mapa' })).toHaveAttribute('aria-selected', 'true')
    await from.press('Enter')
    await expect(from).toHaveValue('Calle Sierpes')
    await expect(page.getByText('Punto marcado en el mapa.')).toBeVisible()
    await to.fill('Santiago')
    await to.press('Enter')
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(2)
    await to.press('ArrowDown')
    await to.press('Enter')
    await expect(to).toHaveValue('Santiago del Teide')
    await to.fill('Sitio inventado')
    await to.press('Enter')
    await expect(page.getByText(/No hemos encontrado «Sitio inventado»/)).toBeVisible()
    expect(asked).toEqual(['Calle Sierpes', 'Santiago', 'Sitio inventado'])

    // 3. Tocando el mapa: marca el extremo que toca y le pone nombre.
    await page.getByRole('button', { name: 'Marcar el destino' }).click()
    await page.getByRole('application', MAP).click({ position: { x: 150, y: 120 } })
    await expect(to).toHaveValue('Plaza de prueba')
    await expect(from).toHaveValue('Calle Sierpes')
    expect(asked.at(-1)).toBe('reverse')
  })

  test('en el móvil el mapa no atrapa el desplazamiento de la página @movil', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'solo en móvil')
    await page.goto('/trips/search')
    const map = page.getByRole('application', MAP)
    await expect(map).toHaveCSS('touch-action', 'pan-x pan-y')
    const box = await map.boundingBox()
    expect(box!.height).toBeLessThanOrEqual(page.viewportSize()!.height * 0.45 + 1)
  })

  test('de Sevilla a Agaete con un transbordo: resultados, vigilar y editar', async ({ page }) => {
    await page.goto('/trips/search')
    await choose(page, 'Desde', 'sevilla svq', /Sevilla \(SVQ\)/)
    await choose(page, 'Hasta', 'agaete', /Agaete/)
    await page.getByText('Vuelo', { exact: true }).click()
    await page.getByText('Barco', { exact: true }).click()
    await expect(page.getByRole('checkbox', { name: 'Barco' })).toBeChecked()
    await page.getByRole('button', { name: 'Buscar rutas' }).click()

    await expect(page).toHaveURL(/\?s=[\w-]+$/)
    const results = page.getByRole('region', { name: 'Rutas encontradas' })
    const card = results.getByRole('article').filter({ hasText: 'Santa Cruz de Tenerife → Agaete' }).first()
    await expect(card).toBeVisible({ timeout: 45_000 })
    await expect(results.getByText(/Búsqueda terminada: \d rutas?/)).toBeAttached({ timeout: 45_000 })
    await expect(results.getByRole('heading', { name: /Más barata/ })).toBeVisible()
    await expect(card.getByText(/^billetes [\d,]+ € \+ accesos ≈ [\d,]+ €$/)).toBeVisible()

    await expect(card.getByText(/^Billetes independientes/)).toBeVisible()
    // Leaflet sigue mandando en su contenedor tras cambiar de formulario a resultados.
    await expect(page.getByRole('application', MAP)).toHaveClass(/leaflet-container/)

    // Al recargar se retoma la misma búsqueda.
    await page.reload()
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Ver los pasos' }).click()
    const out = card.getByRole('list', { name: 'Pasos de la ida' })
    await expect(out.getByText(/^Vuelo: .*TFN/)).toBeVisible()
    await expect(out.getByText(/^Barco: .*Agaete/)).toBeVisible()
    await expect(out.getByText(/\(estimado\)/).first()).toBeVisible()
    await expect(out.getByRole('link', { name: /Ferry de prueba/ })).toHaveAttribute('href', /ferry\.test/)
    await expect(card.getByText(/enlace sin confirmar/i)).toBeVisible()
    await expectAccessible(page)
    await setTheme(page, 'Oscuro')
    await expectAccessible(page)
    await setTheme(page, 'Como el sistema')

    // Vigilar: nombre y precio máximo, que es de puerta a puerta.
    const name = `Agaete ${Date.now() % 100000}`
    await card.getByRole('button', { name: 'Vigilar' }).click()
    const dialog = page.getByRole('dialog', { name: 'Vigilar esta ruta' })
    await dialog.getByLabel('Nombre').fill(name)
    await dialog.getByLabel(/Precio máximo de puerta a puerta/).fill('150')
    await expect(dialog.getByText(/también los accesos estimados/)).toBeVisible()
    await expectAccessible(page)
    await dialog.getByRole('button', { name: 'Crear viaje' }).click()

    await expect(page).toHaveURL(/\/trips\/\d+$/)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(name)
    await expect(page.getByText(/avisa si el total puerta a puerta ≤ 150 €/)).toBeVisible()
    await expect(page.getByText(/^Ida 2: /).first()).toBeVisible()
    await expect(page.getByText(/^Accesos ≈ [\d,]+ € \(estimado\)$/).first()).toBeVisible()
    await expect(page.getByText(/Billetes independientes/).first()).toBeVisible()
    await expect(page.getByRole('region', { name: 'Ruta de puerta a puerta' }).getByRole('list', { name: 'Pasos de la vuelta' })).toBeVisible()
    await expectAccessible(page)

    // Al editarlo, la ruta solo se mira: no hay tramos ni transporte que cambiar.
    await page.getByRole('link', { name: 'Editar' }).click()
    await expect(page.getByRole('region', { name: 'Ruta de puerta a puerta' })).toContainText('No se puede cambiar aquí')
    await expect(page.getByRole('combobox', { name: 'Origen de la ida' })).toHaveCount(0)
    await expect(page.getByRole('group', { name: 'Medio de transporte' })).toHaveCount(0)
    await expect(page.getByLabel('Si el total cuesta como mucho (€)')).toHaveValue('150')
    await expectAccessible(page)
    await page.getByLabel('Nombre (opcional)').fill(`${name} bis`)
    await page.getByRole('button', { name: 'Guardar cambios' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText(`${name} bis`)
    await expect(page.getByText(/^Ida 2: /).first()).toBeVisible()

    await page.getByRole('link', { name: 'Editar' }).click()
    await page.getByRole('button', { name: 'Eliminar' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Eliminar' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Viajes' })).toBeVisible()
  })

  test('«Vigilar» sigue abierto aunque llegue otro resultado mejor mientras se rellena', async ({ page }) => {
    let replaced = false
    // La búsqueda de verdad, pero como si siguiera en marcha; con `replaced`, el resultado ya no está en la lista.
    await page.route('**/api/v1/route-search/*', async (route) => {
      const response = await route.fetch()
      const { search } = await response.json()
      await route.fulfill({ response, json: { search: { ...search, status: 'running', results: replaced ? [] : search.results } } })
    })
    await page.goto('/trips/search')
    await choose(page, 'Desde', 'sevilla', /^Sevilla.*Ciudad/)
    await choose(page, 'Hasta', 'agaete', /Agaete/)
    await page.getByRole('button', { name: 'Buscar rutas' }).click()
    const card = page.getByRole('region', { name: 'Rutas encontradas' }).getByRole('article').first()
    await card.getByRole('button', { name: 'Vigilar' }).click({ timeout: 45_000 })
    const dialog = page.getByRole('dialog', { name: 'Vigilar esta ruta' })
    await dialog.getByLabel('Nombre').fill('A medias')
    replaced = true
    await expect(page.getByRole('article', { includeHidden: true })).toHaveCount(0)
    await expect(dialog.getByLabel('Nombre')).toHaveValue('A medias')
  })

  test('avance, cancelar y repetir una búsqueda @movil', async ({ page }) => {
    let search = fakeSearch({ notes: ['FlixBus: solo los 7 primeros días.'] })
    await page.route('**/api/v1/route-search/abc', async (r) => {
      if (r.request().method() === 'DELETE') {
        search = { ...search, status: 'cancelled' }
        return r.fulfill({ status: 204 })
      }
      return r.fulfill({ json: { search } })
    })
    await page.goto('/trips/search?s=abc')
    await expect(page.getByRole('region', { name: 'Tu búsqueda' })).toContainText('Sevilla (SVQ) ⇄ Agaete')
    await expect(page.getByText('Pidiendo precios…')).toBeVisible()
    await expect(page.getByRole('progressbar', { name: 'Avance' })).toHaveAttribute('aria-valuenow', '30')
    await expect(page.getByText('FlixBus: solo los 7 primeros días.')).toBeVisible()
    await expectAccessible(page)
    await page.getByRole('button', { name: 'Cancelar' }).click()
    await expect(page.getByText('Búsqueda cancelada.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Repetir la búsqueda' })).toBeVisible()

    // Cambiar la búsqueda recupera el formulario con lo que se buscó.
    await page.getByRole('button', { name: 'Cambiar' }).click()
    await expect(page.getByRole('combobox', { name: 'Hasta', exact: true })).toHaveValue('Agaete')
    await expect(page.getByLabel('Ida hasta')).toHaveValue('2027-02-28')
    await page.getByRole('button', { name: 'Volver a los resultados' }).click()
    await expect(page.getByText('Búsqueda cancelada.')).toBeVisible()
  })

  test('puntos muy cercanos y búsqueda caducada: un mensaje para cada caso', async ({ page }) => {
    await page.route('**/api/v1/route-search/abc', (r) => r.fulfill({
      json: { search: fakeSearch({ status: 'done', phase: 'done', reason: 'near', message: 'Los dos puntos están a unos 8 km.' }) },
    }))
    await page.goto('/trips/search?s=abc')
    await expect(page.getByRole('heading', { name: 'Está muy cerca' })).toBeVisible()
    await expect(page.getByText('Los dos puntos están a unos 8 km.')).toBeVisible()

    await page.goto('/trips/search?s=no-existe')
    await expect(page.getByRole('alert')).toContainText('La búsqueda ha caducado')
    await expect(page.getByRole('button', { name: 'Buscar rutas' })).toBeVisible()
  })
})
