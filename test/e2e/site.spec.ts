import { expect, test, type Page } from '@playwright/test'

// Keep the browser release gate focused on PriorSeal's public Agent surfaces.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('priorseal:test-storage-cleared')) {
      localStorage.clear()
      sessionStorage.setItem('priorseal:test-storage-cleared', 'true')
    }
  })
})

async function openPublicPage(page: Page, path: string) {
  await page.goto(path)
  const privacyPanel = page.getByRole('dialog', { name: 'Save trust profiles on this device?' })
  if (await privacyPanel.isVisible()) {
    await privacyPanel.getByRole('button', { name: 'Use without saving' }).click()
  }
}

async function openDeveloperDropdown(page: Page, activeLabel?: string) {
  const primaryNavigation = page.getByRole('navigation', { name: 'PriorSeal navigation' })
  const toggle = primaryNavigation.getByRole('button', { name: 'Open developer pages' })
  await toggle.click()
  await expect(primaryNavigation.getByRole('button', { name: 'Close developer pages' })).toHaveAttribute('aria-expanded', 'true')
  const dropdown = page.getByRole('group', { name: 'Developer pages' })
  for (const label of ['TypeScript SDK', 'REST API', 'MCP']) {
    await expect(dropdown.getByRole('link', { name: label, exact: false })).toBeVisible()
  }
  await expect(dropdown.getByRole('link', { name: 'Overview', exact: false })).toHaveCount(0)
  if (activeLabel) {
    await expect(dropdown.getByRole('link', { name: activeLabel, exact: false })).toHaveAttribute('aria-current', 'page')
  }
  return dropdown
}

test('the Agent path leads to focused integration and review surfaces', async ({ page }) => {
  await openPublicPage(page, '/developers')
  const primaryNavigation = page.getByRole('navigation', { name: 'PriorSeal navigation' })
  await expect(primaryNavigation.getByRole('link', { name: 'Developers' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { level: 1, name: 'Add verifiable action evidence to your Agent flow.' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Confirm what is supported now.' })).toBeVisible()
  await expect(page.getByText(/Your wallet or signing service keeps the keys/)).toBeVisible()

  let dropdown = await openDeveloperDropdown(page)
  await dropdown.getByRole('link', { name: 'MCP', exact: false }).click()
  await expect(page).toHaveURL(/\/integrations\/mcp$/)
  dropdown = await openDeveloperDropdown(page, 'MCP')
  await expect(page.getByRole('heading', { level: 1, name: /Controlled actions,.*ready for agents\./ })).toBeVisible()

  await dropdown.getByRole('link', { name: 'REST API', exact: false }).click()
  await expect(page).toHaveURL(/\/api$/)
  dropdown = await openDeveloperDropdown(page, 'REST API')
  await expect(page.getByRole('heading', { level: 1, name: 'Use the API at a clear boundary.' })).toBeVisible()

  await dropdown.getByRole('link', { name: 'TypeScript SDK', exact: false }).click()
  await expect(page).toHaveURL(/\/sdk$/)
  dropdown = await openDeveloperDropdown(page, 'TypeScript SDK')
  await expect(page.getByRole('heading', { level: 1, name: 'Add evidence to the path you own.' })).toBeVisible()

  await primaryNavigation.getByRole('link', { name: 'Developers' }).click()
  await expect(page).toHaveURL(/\/developers$/)
  await expect(primaryNavigation.getByRole('button', { name: 'Open developer pages' })).toHaveAttribute('aria-expanded', 'false')
  await expect(primaryNavigation.getByRole('link', { name: 'Developers' })).toHaveAttribute('aria-current', 'page')

  await page.goto('/verify')
  await expect(page.getByRole('heading', { level: 1, name: 'Verify a PriorSeal receipt.' })).toBeVisible()
  await expect(page.locator('#issuer-trust summary')).toHaveText('Published issuer keys')
})

test('the Developers dropdown opens on hover and closes after the pointer leaves', async ({ page }) => {
  await openPublicPage(page, '/developers')
  const navigation = page.getByRole('navigation', { name: 'PriorSeal navigation' })
  const developerLink = navigation.getByRole('link', { name: 'Developers' })
  await developerLink.hover()

  const toggle = navigation.getByRole('button', { name: 'Close developer pages' })
  const dropdown = page.getByRole('group', { name: 'Developer pages' })
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(dropdown.getByRole('link', { name: 'MCP', exact: false })).toBeVisible()

  await dropdown.getByRole('link', { name: 'MCP', exact: false }).hover()
  await expect(dropdown).toBeVisible()
  await page.getByRole('heading', { level: 1, name: 'Add verifiable action evidence to your Agent flow.' }).hover()
  await expect(dropdown).toBeHidden()
  await expect(navigation.getByRole('button', { name: 'Open developer pages' })).toHaveAttribute('aria-expanded', 'false')
})

test('public routes use one shared header and keep the active global section clear', async ({ page }) => {
  const routes = [
    { path: '/', active: 'Overview' },
    { path: '/developers', active: 'Developers' },
    { path: '/sdk', active: 'Developers' },
    { path: '/api', active: 'Developers' },
    { path: '/integrations/mcp', active: 'Developers' },
    { path: '/oauth/authorize', active: 'Developers' },
    { path: '/verify', active: 'Verify' },
    { path: '/pricing', active: 'Pricing' },
    { path: '/privacy', active: null },
    { path: '/terms', active: null },
    { path: '/support', active: null },
    { path: '/missing-public-page', active: null },
  ] as const

  for (const route of routes) {
    await openPublicPage(page, route.path)
    const navigation = page.getByRole('navigation', { name: 'PriorSeal navigation' })
    await expect(navigation).toHaveCount(1)
    await expect(navigation.getByRole('button', { name: 'Open developer pages' })).toBeVisible()
    await expect(page.locator('.integration-nav')).toHaveCount(0)
    for (const label of ['Overview', 'Verify', 'Developers', 'Pricing']) {
      await expect(navigation.getByRole('link', { name: label })).toBeVisible()
    }
    if (route.active) {
      await expect(navigation.getByRole('link', { name: route.active })).toHaveAttribute('aria-current', 'page')
    } else {
      await expect(navigation.locator('[aria-current="page"]')).toHaveCount(0)
    }
  }
})

test('the homepage shows the evidence journey, receipt specimen and supported action profiles', async ({ page }) => {
  await openPublicPage(page, '/')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Authority, before action.' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'See how it works' })).toHaveAttribute('href', '#evidence-flow')
  await expect(page.getByRole('link', { name: 'Build with PriorSeal' })).toHaveAttribute('href', '/developers')
  await expect(page.getByRole('navigation', { name: 'PriorSeal navigation' }).getByRole('link', { name: 'Developers' })).toBeVisible()
  const museumPhoto = page.locator('.home-hero__visual img')
  await expect(museumPhoto).toHaveAttribute('alt', 'Visitors viewing works inside a contemporary museum gallery')
  await expect(page.locator('.home-hero__visual figcaption')).toContainText('FIELD REFERENCE / 01')
  await expect(page.getByRole('link', { name: 'MONA, Tasmania · Neon Wang ↗' })).toHaveAttribute('href', /^https:\/\/unsplash\.com\/photos\//)
  await expect(page.getByText('AUTHORIZE', { exact: false }).first()).toBeVisible()

  const journey = page.locator('#home-journey-detail')
  await expect(journey.getByRole('heading', { name: 'One action. One human signature.' })).toBeVisible()
  await page.getByRole('button', { name: /WITNESS/ }).click()
  await expect(journey.getByRole('heading', { name: 'Show when evidence was observed.' })).toBeVisible()
  await page.getByRole('button', { name: /MATCH/ }).click()
  await expect(journey.getByRole('heading', { name: 'Relate the signed intent to execution.' })).toBeVisible()

  const receipt = page.getByRole('article', { name: 'Synthetic receipt result example' })
  await expect(receipt).toContainText('SYNTHETIC')
  await expect(receipt).toContainText('COMPLETED')
  await expect(page.getByText(/no onchain transaction/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open the receipt verifier' })).toHaveAttribute('href', '/verify')

  const profile = page.locator('.home-profile-detail')
  await expect(profile).toContainText('Agent')
  await page.getByRole('button', { name: /Exact EVM call/ }).click()
  await expect(profile).toContainText('Calldata hash')
  await expect(profile).toContainText('contract safety')
  await page.getByRole('button', { name: /Solana transaction/ }).click()
  await expect(profile).toContainText('Complete compiled transaction message')

  await expect(page.getByRole('link', { name: 'Open the MCP guide' })).toHaveAttribute('href', '/integrations/mcp')
  await expect(page.getByRole('heading', { level: 2, name: 'Keep authority and keys in the right hands.' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Verify a receipt' })).toHaveAttribute('href', '/verify')
})

test('retired frontend aliases are removed', async ({ page }) => {
  await openPublicPage(page, '/capabilities')
  await expect(page).toHaveURL(/\/capabilities$/)
  await expect(page.getByRole('heading', { level: 1, name: 'This page is not available.' })).toBeVisible()

  await page.goto('/keys')
  await expect(page).toHaveURL(/\/keys$/)
  await expect(page.getByRole('heading', { level: 1, name: 'This page is not available.' })).toBeVisible()
})

test('the shared navigation stays available on the mobile MCP guide', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openPublicPage(page, '/integrations/mcp')
  const navigation = page.getByRole('navigation', { name: 'PriorSeal navigation' })
  await expect(navigation).toHaveCount(1)
  await expect(navigation.getByRole('link', { name: 'Developers' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Verify' })).toBeVisible()
  const dropdown = await openDeveloperDropdown(page, 'MCP')
  await expect(dropdown).toBeVisible()
  const dropdownBounds = await dropdown.boundingBox()
  expect(dropdownBounds?.x).toBeGreaterThanOrEqual(0)
  expect((dropdownBounds?.x ?? 0) + (dropdownBounds?.width ?? 0)).toBeLessThanOrEqual(390)
  await page.keyboard.press('Escape')
  await expect(dropdown).toBeHidden()
  await expect(navigation.getByRole('button', { name: 'Open developer pages' })).toBeFocused()

  await openPublicPage(page, '/')
  await expect(page.getByRole('heading', { level: 1, name: 'Authority, before action.' })).toBeVisible()
  await expect(page.locator('.home-hero__visual img')).toBeVisible()
  const width = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, page: document.documentElement.scrollWidth }))
  expect(width.page).toBeLessThanOrEqual(width.viewport)
  await expect(page.getByRole('link', { name: 'Verify a receipt' })).toBeVisible()
})

test('support and terms expose the public service boundary', async ({ page }) => {
  await openPublicPage(page, '/support')
  await expect(page.getByRole('heading', { level: 1, name: /A clear route.*to the right help/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'contact@priorseal.xyz' }).first()).toHaveAttribute('href', /mailto:contact@priorseal\.xyz/)
  await expect(page.locator('main')).toContainText('PriorSeal will never ask for them')

  await page.goto('/terms')
  await expect(page.getByRole('heading', { level: 1, name: /Bounded service/ })).toBeVisible()
  await expect(page.locator('main')).toContainText('does not hold customer assets')
  await expect(page.locator('main')).toContainText('no automatic refund path')
})

test('unknown public paths link back to Agent guidance and receipt verification', async ({ page }) => {
  await openPublicPage(page, '/missing-public-page')
  await expect(page.getByRole('heading', { level: 1, name: 'This page is not available.' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Review a receipt locally' })).toHaveAttribute('href', '/verify')
  await page.getByRole('link', { name: 'Build with PriorSeal' }).click()
  await expect(page).toHaveURL(/\/developers$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Add verifiable action evidence to your Agent flow.' })).toBeFocused()
})
