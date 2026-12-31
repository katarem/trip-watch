import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

export const ADMIN = { user: 'admin', password: 'clave-de-prueba-1' }

/** Una tesela gris de 1×1: las pruebas nunca piden nada a OpenStreetMap. */
const TILE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mM8ceLEfwAI6gPxKLMnZAAAAABJRU5ErkJggg==', 'base64')

export const stubTiles = (page: Page) =>
  page.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ contentType: 'image/png', body: TILE }))

/** Direcciones de mentira (el buscador de verdad es Nominatim). Devuelve lo que se ha preguntado. */
export async function stubGeocoder(page: Page) {
  const asked: string[] = []
  await page.route('**/api/v1/geocode**', async (r) => {
    const url = new URL(r.request().url())
    if (url.pathname.endsWith('/reverse')) {
      const [lat, lon] = [Number(url.searchParams.get('lat')), Number(url.searchParams.get('lon'))]
      asked.push('reverse')
      return r.fulfill({ json: { place: { label: 'Plaza de prueba', detail: 'Un pueblo, España', lat, lon } } })
    }
    const q = url.searchParams.get('q') ?? ''
    asked.push(q)
    const places = q.includes('Sierpes') ? [{ label: 'Calle Sierpes', detail: 'Sevilla, España', lat: 37.3916, lon: -5.9946 }]
      : q.includes('Santiago') ? [
        { label: 'Santiago de Compostela', detail: 'A Coruña, España', lat: 42.8805, lon: -8.5457 },
        { label: 'Santiago del Teide', detail: 'Santa Cruz de Tenerife, España', lat: 28.2957, lon: -16.8154 },
      ] : []
    return r.fulfill({ json: { places } })
  })
  return asked
}

export async function login(page: Page, user = ADMIN.user, password = ADMIN.password) {
  await stubTiles(page)
  await page.goto('/login')
  await page.getByLabel('Usuario').fill(user)
  await page.getByLabel('Contraseña').fill(password)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Panel' })).toBeVisible()
}

/** Sin infracciones de accesibilidad graves (WCAG 2.1 AA) en la página tal como está. */
export async function expectAccessible(page: Page) {
  // Con las animaciones de entrada a medias, axe mediría colores aún semitransparentes.
  await page.waitForFunction(() => document.getAnimations().every(
    (a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity)) // los indicadores de carga no acaban
  await page.waitForTimeout(400)
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  expect(serious.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`)).toEqual([])
}
