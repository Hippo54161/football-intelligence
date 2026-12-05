/* Full user journeys on the built app: real browser, real in-browser engine, real StatsBomb Open Data.
   One shared page: the 7 Argentina matches of the 2022 World Cup are imported once, then every screen is used. */
import { expect, test, type Page } from '@playwright/test'

test.describe.configure({ mode: 'serial' })
let page: Page

const engineReady = async (p: Page) => {
  await expect(p.locator('.side-nav')).toBeVisible()
  await expect(p.locator('.engine-pill')).toHaveCount(0, { timeout: 120_000 })
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage()
  page.on('pageerror', (e) => console.log('page error:', e.message))
})
test.afterAll(async () => { await page.close() })

test('empty app: interface first, then the engine; one-click World Cup tile shown', async () => {
  await page.goto('/#home')
  await expect(page.locator('.side-nav button')).toHaveCount(7)
  await engineReady(page)
  await expect(page.locator('#wc-loader')).toBeVisible()
  await expect(page.locator('.big-num').first()).toHaveText('0')
})

test('import Argentina’s 7 World Cup matches from StatsBomb Open Data', async () => {
  await page.goto('/#statsbomb')
  await expect(page.locator('#sb-comp option[value="43/106"]')).toHaveCount(1)
  await page.locator('#sb-comp').selectOption('43/106')
  await expect(page.locator('#sb-team option', { hasText: 'Argentina' })).toHaveCount(1)
  await page.locator('#sb-team').selectOption('Argentina')
  await page.getByRole('button', { name: /^Importer 7 match/ }).click()
  await expect(page.locator('pre.log')).toContainText('Terminé : 7 match(s) importé(s)', { timeout: 200_000 })
})

test('Match Center: final, scorers, key figures, phase filter, shot detail', async () => {
  await page.goto('/#match')
  const picker = page.locator('.mc-picker > select')
  await expect(picker.locator('option', { hasText: 'Argentina 3-3 France' })).toHaveCount(1)
  await page.locator('.mc-filters select[aria-label="Phase"]').selectOption('Finale')
  await expect(page.locator('.sb-meta')).toContainText('FINALE', { ignoreCase: true })
  await expect(page.locator('.sb-score')).toContainText('3')
  await expect(page.locator('.sb-goals')).toContainText('Lionel Messi 23')
  await expect(page.locator('.sb-goals')).toContainText('Kylian Mbappé 118')
  await expect(page.locator('.kpi-strip')).toContainText('2.76')
  await page.locator('.subtabs button', { hasText: 'Tirs & xG' }).click()
  await page.locator('.shot-row').first().click()
  await expect(page.getByText('situation au moment de la frappe', { exact: false }).first()).toBeVisible()
  await expect(page.locator('.goalmouth')).toBeVisible()
})

test('player focus: Messi’s match sheet, highlights and detailed profile', async () => {
  await page.locator('.subtabs button', { hasText: 'Vue d' }).click()
  const focus = page.locator('.sb-focus select')
  const messi = await focus.locator('option', { hasText: 'Lionel Messi' }).getAttribute('value')
  await focus.selectOption(messi!)
  await expect(page.getByText('Lionel Messi : fiche du match')).toBeVisible()
  await expect(page.getByText(/Moments forts \(\d+\)/)).toBeVisible()
  await expect(page.locator('.detail-groups')).toContainText('Passes sous pression')
})

test('goalkeepers are rated (formula shown)', async () => {
  await page.locator('.sb-focus select').selectOption('')
  await page.locator('.subtabs button', { hasText: 'Compositions' }).click()
  await expect(page.getByText(/^Note gardien/)).toBeVisible()
})

test('player page: usual name, season rating on /10, match-by-match table', async () => {
  await page.goto('/#player')
  await page.locator('main input[placeholder^="Rechercher"]').fill('Messi')
  const sel = page.locator('main select').filter({ has: page.locator('option', { hasText: 'Messi' }) }).first()
  await sel.selectOption((await sel.locator('option', { hasText: 'Messi' }).getAttribute('value'))!)
  await expect(page.locator('.player-head h1')).toContainText('Lionel Messi')
  await expect(page.locator('.ph-rating')).toContainText('/10')
  await expect(page.locator('.ph-rating')).toContainText('matchs notés')
  await expect(page.getByText('Notes match par match')).toBeVisible()
  await expect(page.locator('main .subtabs')).toContainText('Vue d’ensemble')
  await expect(page.locator('main .subtabs')).not.toContainText('Overview')
  await expect(sel.locator('option', { hasText: 'Lionel Messi —' })).toHaveCount(1)   // usual name in the picker
})

test('clubs: match list opens the match in the Match Center', async () => {
  await page.goto('/#club')
  const sel = page.locator('main select').first()
  await expect(sel.locator('option', { hasText: 'Argentina' })).toHaveCount(1)
  await sel.selectOption((await sel.locator('option', { hasText: 'Argentina' }).getAttribute('value'))!)
  const row = page.locator('.club-matches tbody tr', { hasText: 'Croatia' })
  await expect(row).toContainText('3–0')
  await row.getByRole('button', { name: 'Ouvrir' }).click()
  await expect(page.locator('.sb-row')).toContainText('Croatia')
})

test('scouting: shortlist with criterion-by-criterion justification', async () => {
  await page.goto('/#scouting')
  // only 7 matches are imported here: lower the minutes threshold so the comparison group is big enough
  await page.locator('label', { hasText: 'Minutes min' }).locator('input').first().fill('90')
  await page.getByRole('button', { name: 'Rechercher' }).click()
  const first = page.locator('.card', { hasText: 'Shortlist argumentée' }).locator('tbody tr').first()
  await expect(first).toBeVisible()
  await first.getByRole('button', { name: /Détail critère par critère/ }).click()
  await expect(page.locator('.why-row')).toContainText('Apport au score', { ignoreCase: true })
})

test('AI analyst: French answer with usual names', async () => {
  await page.goto('/#analyst')
  await page.getByLabel('Question').fill('Compare Messi et Mbappé')
  await page.getByRole('button', { name: 'Analyser' }).click()
  const answer = page.locator('.answer').last()
  await expect(answer).toContainText('Comparaison de joueurs')
  await expect(answer).toContainText('Kylian Mbappé')
  await expect(answer).not.toContainText('compare players')
})

test('glossary opens from the menu and searches', async () => {
  await page.getByRole('button', { name: /Glossaire des indicateurs/ }).click()
  await page.getByLabel('Chercher un terme').fill('PPDA')
  await expect(page.locator('.gl-list details')).toHaveCount(1)
  await page.getByRole('button', { name: 'Fermer' }).click()
})

test('PDF of the page is produced', async () => {
  await page.goto('/#match')
  await expect(page.locator('.kpi-strip')).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /PDF de cet onglet/ }).click()])
  expect(download.suggestedFilename()).toMatch(/\.pdf$/)
})

test('mobile: nothing wider than the screen', async () => {
  await page.setViewportSize({ width: 375, height: 812 })
  for (const h of ['#match', '#player', '#club', '#scouting', '#statsbomb']) {
    await page.goto(`/${h}`)
    await page.waitForTimeout(800)
    expect(await page.evaluate(() => document.documentElement.scrollWidth), h).toBeLessThanOrEqual(376)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
})
