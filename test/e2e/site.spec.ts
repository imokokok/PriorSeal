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

test('public Agent integration guides and tools load', async ({ page }) => {
  await openPublicPage(page, '/developers')
  await expect(page.getByRole('heading', { level: 1, name: 'Integrate one controlled action.' })).toBeVisible()

  await page.goto('/integrations/mcp')
  await expect(page.getByRole('heading', { level: 1, name: /Controlled actions, ready for agents\./ })).toBeVisible()

  await page.goto('/api')
  await expect(page.getByRole('heading', { level: 1, name: 'Use the API at a clear boundary.' })).toBeVisible()

  await page.goto('/sdk')
  await expect(page.getByRole('heading', { level: 1, name: 'Add evidence to the path you own.' })).toBeVisible()

  await page.goto('/verify')
  await expect(page.getByRole('heading', { level: 1, name: 'Verify receipt' })).toBeVisible()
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
  await expect(page.getByRole('heading', { level: 1, name: 'Integrate one controlled action.' })).toBeFocused()
})
