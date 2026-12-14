import { expect, test, type Page } from '@playwright/test'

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

async function expectSingleGlobalNavigation(page: Page) {
  await expect(page.locator('.public-tool-header')).toHaveCount(1)
  await expect(page.locator('.public-document__nav')).toHaveCount(0)
  await expect(page.locator('main')).toHaveCount(1)

  const navigation = page.getByRole('navigation', { name: 'PriorSeal navigation' })
  await expect(navigation).toHaveCount(1)
  for (const label of ['Overview', 'Verify', 'Developers', 'Pricing']) {
    await expect(navigation.getByRole('link', { name: label })).toBeVisible()
  }
}

test('privacy, terms and support share one global header and keep their in-page guides in the body', async ({ page }) => {
  await openPublicPage(page, '/privacy')
  await expectSingleGlobalNavigation(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Privacy in plain language' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Privacy sections' }).getByRole('link', { name: /Cookies and tracking/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Open privacy choices/ })).toBeVisible()

  await openPublicPage(page, '/terms')
  await expectSingleGlobalNavigation(page)
  await expect(page.getByRole('heading', { level: 1, name: /Bounded service.*User control/ })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Terms sections' }).getByRole('link', { name: /Payments and refunds/ })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'What PriorSeal provides' })).toBeVisible()

  await openPublicPage(page, '/support')
  await expectSingleGlobalNavigation(page)
  await expect(page.getByRole('heading', { level: 1, name: /A clear route.*to the right help/ })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Choose a subject.' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Security/ }).first()).toHaveAttribute('href', /mailto:contact@priorseal\.xyz\?subject=Security/)
  await expect(page.getByText('Email by subject')).toBeVisible()
})

test('pricing explains the pack, metered work and the authorization boundary', async ({ page }) => {
  await openPublicPage(page, '/pricing')
  await expectSingleGlobalNavigation(page)
  await expect(page.getByRole('heading', { level: 1, name: 'One pack. Defined service work.' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: '12 service credits' })).toBeVisible()
  await expect(page.getByText('$0.12')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Pricing page navigation' }).getByRole('link', { name: 'PAYMENT BOUNDARY' })).toHaveAttribute('href', '#pricing-boundary')
  await expect(page.getByRole('heading', { level: 2, name: 'Payment does not authorize the transaction.' })).toBeVisible()
})

test('not-found guidance uses the same header and gives useful next steps', async ({ page }) => {
  await openPublicPage(page, '/missing-page-for-test')
  await expectSingleGlobalNavigation(page)
  await expect(page.getByRole('heading', { level: 1, name: 'This page is not available.' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Understand the evidence flow/ })).toHaveAttribute('href', '/')
  await expect(page.getByRole('link', { name: /Review a receipt locally/ })).toHaveAttribute('href', '/verify')
})
