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

test('the Agent path leads to focused integration and review surfaces', async ({ page }) => {
  await openPublicPage(page, '/developers')
  await expect(page.getByRole('heading', { level: 1, name: 'One Agent action, from proposal to proof.' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Check what this service supports now.' })).toBeVisible()
  await expect(page.getByText(/If your Agent workflow depends on external evidence/)).toBeVisible()

  await page.goto('/integrations/mcp')
  await expect(page.getByRole('heading', { level: 1, name: /Controlled actions,.*ready for agents\./ })).toBeVisible()

  await page.goto('/api')
  await expect(page.getByRole('heading', { level: 1, name: 'Use the API at a clear boundary.' })).toBeVisible()

  await page.goto('/sdk')
  await expect(page.getByRole('heading', { level: 1, name: 'Add evidence to the path you own.' })).toBeVisible()

  await page.goto('/verify')
  await expect(page.getByRole('heading', { level: 1, name: 'Verify receipt' })).toBeVisible()
  await expect(page.locator('#issuer-trust summary')).toHaveText('Published issuer keys')
})

test('the homepage points to the Agent flow and keeps solutions secondary', async ({ page }) => {
  await openPublicPage(page, '/')
  const flagship = page.locator('#flagship')
  await expect(flagship).toContainText('Agent action')
  await expect(flagship).not.toContainText('Insight')
  await expect(page.getByRole('link', { name: /Build an Agent integration/ })).toHaveAttribute('href', '/developers')
  await expect(page.getByRole('link', { name: 'Review capabilities' })).toHaveCount(0)

  await page.goto('/solutions')
  await expect(page.getByRole('heading', { level: 1, name: /Bound one action, review its evidence\./ })).toBeVisible()
  const paths = page.locator('.solution-register__list > article')
  await expect(paths).toHaveCount(2)
  await expect(paths.first()).toContainText('PRIORSEAL / VERIFIED ACTION')
  await expect(paths.first()).toContainText('User authorization')
  await expect(paths.nth(1)).toContainText('Agent action with decision context')
  await expect(paths.nth(1)).toContainText('Agent reads external evidence')
  await expect(paths.nth(0)).not.toContainText('Insight')
  await expect(paths.nth(1)).not.toContainText('Insight')
})

test('retired pages redirect to their new home', async ({ page }) => {
  await openPublicPage(page, '/capabilities')
  await expect(page).toHaveURL(/\/developers#capabilities$/)
  await expect(page.getByRole('heading', { level: 2, name: 'Check what this service supports now.' })).toBeVisible()

  await page.goto('/keys')
  await expect(page).toHaveURL(/\/verify#issuer-trust$/)
  await expect(page.locator('#issuer-trust summary')).toHaveText('Published issuer keys')
  await expect(page.locator('#issuer-trust')).toHaveJSProperty('open', true)
})

test('the shared navigation stays available on the mobile MCP guide', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openPublicPage(page, '/integrations/mcp')
  const navigation = page.getByRole('navigation', { name: 'PriorSeal navigation' })
  await expect(navigation.getByRole('link', { name: 'Integrate' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Verify' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Solutions' })).toBeVisible()
})

test('support and terms expose the public service boundary', async ({ page }) => {
  await openPublicPage(page, '/support')
  await expect(page.getByRole('heading', { level: 1, name: 'Contact PriorSeal.' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'contact@priorseal.xyz' }).first()).toHaveAttribute('href', /mailto:contact@priorseal\.xyz/)
  await expect(page.locator('main')).toContainText('PriorSeal will never ask for them')

  await page.goto('/terms')
  await expect(page.getByRole('heading', { level: 1, name: /Bounded service/ })).toBeVisible()
  await expect(page.locator('main')).toContainText('does not hold customer assets')
  await expect(page.locator('main')).toContainText('no automatic refund path')
})

test('unknown public paths link back to Agent guidance and receipt verification', async ({ page }) => {
  await openPublicPage(page, '/missing-public-page')
  await expect(page.getByRole('heading', { level: 1, name: 'This page is not in the collection.' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Verify a receipt' })).toHaveAttribute('href', '/verify')
  await page.getByRole('link', { name: 'Agent developer guide' }).click()
  await expect(page).toHaveURL(/\/developers$/)
  await expect(page.getByRole('heading', { level: 1, name: 'One Agent action, from proposal to proof.' })).toBeFocused()
})
