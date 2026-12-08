export type TelegramLocale = 'en' | 'zh'
export type InsightScenario = 'base_lending' | 'hyperliquid_perps' | 'dex_swap'

export type ScenarioAvailability = Partial<Record<InsightScenario, boolean>>

export type NavigationPage = {
  text: string
  replyMarkup: Record<string, unknown>
}

function keyboard(rows: Record<string, unknown>[][]): Record<string, unknown> {
  return { inline_keyboard: rows }
}

function button(text: string, callback_data: string): Record<string, unknown> {
  return { text, callback_data }
}

function backButton(locale: TelegramLocale, target: 'home' | 'insight' | 'prediction' | 'account' = 'home'): Record<string, unknown> {
  const destination = target === 'home' ? 'navigation:home'
    : target === 'insight' ? 'product:insight'
      : target === 'prediction' ? 'scenario:prediction'
        : 'product:account'
  return button(locale === 'zh' ? '返回' : 'Back', destination)
}

export function homeText(locale: TelegramLocale): string {
  return locale === 'zh'
    ? 'Insight × PriorSeal\n两套产品，可独立或组合使用。\n\nInsight Pre-Trade：行动前只读检查。\nPriorSeal Verify Action：审查一笔操作，关联你的授权并核验执行凭证。\n组合时可将 Insight 报告附加到 PriorSeal 请求；报告不授权交易。'
    : 'Insight × PriorSeal\nTwo products. Use separately or together.\n\nInsight Pre-Trade — read-only checks before action.\nPriorSeal Verify Action — review one action, bind your authorization, and verify its execution evidence.\nTogether, attach an Insight report to a PriorSeal request. It never authorizes a transaction.'
}

export function homeKeyboard(locale: TelegramLocale): Record<string, unknown> {
  return keyboard([
    [button('Insight Pre-Trade', 'product:insight'), button('PriorSeal Verify Action', 'product:priorseal')],
    [button(locale === 'zh' ? '组合使用' : 'Use both', 'product:combined')],
    [button(locale === 'zh' ? '账户与设置' : 'Account & settings', 'product:account')],
    [button(locale === 'zh' ? '🌐 English' : '🌐 中文', locale === 'zh' ? 'language:en' : 'language:zh')],
  ])
}

function insightText(locale: TelegramLocale): string {
  return locale === 'zh'
    ? 'Insight Pre-Trade\n行动前只读检查决策依据。\n\n选择使用场景：'
    : 'Insight Pre-Trade\nRead-only checks of decision evidence before an action.\n\nChoose a scenario:'
}

function insightKeyboard(locale: TelegramLocale, available: ScenarioAvailability): Record<string, unknown> {
  const scene = (key: InsightScenario, label: string) => button(
    label,
    available[key] === false ? `scene-unavailable:${key}` : `scene:${key}`,
  )
  return keyboard([
    [button(locale === 'zh' ? '预测市场' : 'Prediction markets', 'scenario:prediction')],
    [scene('base_lending', locale === 'zh' ? '借贷协议' : 'Lending protocols')],
    [scene('dex_swap', locale === 'zh' ? 'DEX Swap' : 'DEX swap')],
    [scene('hyperliquid_perps', locale === 'zh' ? '永续合约' : 'Perpetuals')],
    [backButton(locale)],
  ])
}

function predictionText(locale: TelegramLocale): string {
  return locale === 'zh' ? '预测市场\n选择一个平台：' : 'Prediction markets\nChoose a venue:'
}

function predictionKeyboard(locale: TelegramLocale): Record<string, unknown> {
  return keyboard([
    [button('Polymarket', 'venue:polymarket'), button('Kalshi', 'venue:kalshi')],
    [
      { text: locale === 'zh' ? '浏览市场' : 'Browse markets', url: 'https://www.oracleinsight.xyz/polymarket/markets' },
      { text: locale === 'zh' ? '查看持仓' : 'View positions', url: 'https://www.oracleinsight.xyz/polymarket' },
    ],
    [backButton(locale, 'insight')],
  ])
}

function predictionVenuePage(venue: 'polymarket' | 'kalshi', locale: TelegramLocale): NavigationPage {
  const text = venue === 'polymarket'
    ? locale === 'zh'
      ? 'Polymarket\n发送开放的 event 或 market 链接，也可用 /check <链接|slug|ID>。先查看报价与费用，确认后才会重新获取评估数据。'
      : 'Polymarket\nSend an open event or market link, or use /check <link|slug|ID>. Review the quote and cost; fresh assessment data is fetched only after you confirm.'
    : locale === 'zh'
      ? 'Kalshi\n发送市场链接或用 /kalshi <ticker>。选择 YES/NO，查看报价与费用，确认后才会运行评估。'
      : 'Kalshi\nSend a market link or use /kalshi <ticker>. Choose YES/NO and review the quote and cost; assessment runs only after you confirm.'
  return {
    text,
    replyMarkup: keyboard([
      [backButton(locale, 'prediction')],
      [backButton(locale)],
    ]),
  }
}

function priorSealText(locale: TelegramLocale, actionAvailable: boolean): string {
  if (locale === 'zh') {
    return actionAvailable
      ? 'PriorSeal Verify Action\n在 PriorSeal Web 审查一笔具体操作，由你自己的钱包完成授权和交易，再核验执行凭证。'
      : 'PriorSeal Verify Action\n用于审查具体操作并核验执行凭证。当前 Bot 尚未启用行动交接；你仍可验证已有凭证。'
  }
  return actionAvailable
    ? 'PriorSeal Verify Action\nReview one specific action in PriorSeal Web, authorize and submit it from your own wallet, then verify its execution evidence.'
    : 'PriorSeal Verify Action\nReview a specific action and verify its execution evidence. Action handoff is not enabled in this bot; you can still verify an existing receipt.'
}

function priorSealKeyboard(locale: TelegramLocale, actionAvailable: boolean): Record<string, unknown> {
  const rows: Record<string, unknown>[][] = []
  if (actionAvailable) rows.push([button(locale === 'zh' ? '审查一笔操作' : 'Review an action', 'action:help')])
  rows.push([
    { text: locale === 'zh' ? '验证行动凭证' : 'Verify an action receipt', url: 'https://priorseal.xyz/verify' },
  ], [backButton(locale)])
  return keyboard(rows)
}

function combinedText(locale: TelegramLocale): string {
  return locale === 'zh'
    ? '可选组合流程\n先用 Insight Pre-Trade 生成签名评估报告，再按需附加到 PriorSeal 行动请求。PriorSeal 会单独核验授权与执行证据；Insight 报告不会批准或授权交易。'
    : 'Optional combined workflow\nRun Insight Pre-Trade for a signed assessment report, then attach it to a PriorSeal action request when useful. PriorSeal separately verifies authorization and execution evidence; the Insight report never approves or authorizes a transaction.'
}

function combinedKeyboard(locale: TelegramLocale): Record<string, unknown> {
  return keyboard([
    [button(locale === 'zh' ? '从 Insight 开始' : 'Start with Insight', 'product:insight')],
    [button(locale === 'zh' ? '打开 PriorSeal 流程' : 'Open PriorSeal flow', 'product:priorseal')],
    [backButton(locale)],
  ])
}

function accountText(locale: TelegramLocale): string {
  return locale === 'zh' ? '账户与设置\n管理 Insight 账户、积分和 Bot 偏好。' : 'Account & settings\nManage your Insight account, credits, and bot preferences.'
}

function accountKeyboard(locale: TelegramLocale): Record<string, unknown> {
  return keyboard([
    [button(locale === 'zh' ? '绑定 Insight 账户' : 'Link Insight account', 'account:link')],
    [button(locale === 'zh' ? '积分与账户' : 'Credits & account', 'account:status'), button(locale === 'zh' ? '近期用量' : 'Recent usage', 'account:usage')],
    [button(locale === 'zh' ? '隐私说明' : 'Privacy', 'account:privacy'), button(locale === 'zh' ? '语言' : 'Language', 'account:language')],
    [backButton(locale)],
  ])
}

function languagePage(locale: TelegramLocale): NavigationPage {
  return {
    text: locale === 'zh' ? '选择界面语言：' : 'Choose your display language:',
    replyMarkup: keyboard([
      [button('English', 'language:en'), button('简体中文', 'language:zh')],
      [backButton(locale, 'account')],
    ]),
  }
}

export function navigationPage(
  callbackData: string,
  locale: TelegramLocale,
  options: { actionAvailable: boolean; scenarioAvailability?: ScenarioAvailability },
): NavigationPage | null {
  switch (callbackData) {
    case 'navigation:home':
      return { text: homeText(locale), replyMarkup: homeKeyboard(locale) }
    case 'product:insight':
      return { text: insightText(locale), replyMarkup: insightKeyboard(locale, options.scenarioAvailability ?? {}) }
    case 'scenario:prediction':
      return { text: predictionText(locale), replyMarkup: predictionKeyboard(locale) }
    case 'venue:polymarket':
      return predictionVenuePage('polymarket', locale)
    case 'venue:kalshi':
      return predictionVenuePage('kalshi', locale)
    case 'product:priorseal':
      return { text: priorSealText(locale, options.actionAvailable), replyMarkup: priorSealKeyboard(locale, options.actionAvailable) }
    case 'product:combined':
      return { text: combinedText(locale), replyMarkup: combinedKeyboard(locale) }
    case 'product:account':
      return { text: accountText(locale), replyMarkup: accountKeyboard(locale) }
    case 'account:language':
      return languagePage(locale)
    default:
      return null
  }
}

export function commandMenu(locale: TelegramLocale): Array<{ command: string; description: string }> {
  return locale === 'zh'
    ? [
      { command: 'start', description: '打开产品入口' },
      { command: 'menu', description: '打开主菜单' },
      { command: 'help', description: '查看使用说明' },
      { command: 'language', description: '切换界面语言' },
      { command: 'account', description: '查看积分与账户' },
      { command: 'usage', description: '查看近期用量' },
      { command: 'privacy', description: '查看隐私说明' },
      { command: 'authorize', description: '发起一次性行动请求' },
      { command: 'cancel', description: '取消当前步骤' },
    ]
    : [
      { command: 'start', description: 'Open product home' },
      { command: 'menu', description: 'Open the main menu' },
      { command: 'help', description: 'How to use this bot' },
      { command: 'language', description: 'Change display language' },
      { command: 'account', description: 'View credits and account' },
      { command: 'usage', description: 'View recent usage' },
      { command: 'privacy', description: 'Read the privacy notice' },
      { command: 'authorize', description: 'Start a one-time action request' },
      { command: 'cancel', description: 'Cancel the current step' },
    ]
}
