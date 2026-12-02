/**
 * FlousPay v12.0 — Shared Constants, Schemas, Categories, Currencies & Palettes
 * Native ES Module (flat root structure).
 */

export const APP_VERSION = '12.0.0';
export const DB_NAME = 'FlousPayDB';
export const DB_VERSION = 2;

export const LEGACY_KEYS = Object.freeze({
  STATE: 'budget_mad_v1',
  UI: 'budget_ui',
  SYNC: 'budget_sync_v1',
  STATE_BACKUP: 'budget_mad_v1_backup'
});

export const ACCOUNT_TYPES = Object.freeze({
  BANK: 'bank',
  CASH: 'cash',
  CREDIT_CARD: 'credit_card',
  SAVINGS: 'savings'
});

export const ACCOUNT_TYPE_LIST = Object.freeze([
  ACCOUNT_TYPES.BANK,
  ACCOUNT_TYPES.CASH,
  ACCOUNT_TYPES.CREDIT_CARD,
  ACCOUNT_TYPES.SAVINGS
]);

export const ACCOUNT_TYPE_META = Object.freeze({
  bank: Object.freeze({ id: 'bank', icon: '🏦', color: '#2563EB', defaultName: 'Bank' }),
  cash: Object.freeze({ id: 'cash', icon: '💵', color: '#059669', defaultName: 'Cash' }),
  credit_card: Object.freeze({ id: 'credit_card', icon: '💳', color: '#7C3AED', defaultName: 'Credit Card' }),
  savings: Object.freeze({ id: 'savings', icon: '🐷', color: '#D97706', defaultName: 'Savings' })
});

export const TX_TYPES = Object.freeze({
  EXPENSE: 'expense',
  INCOME: 'income',
  TRANSFER: 'transfer'
});

export const TX_TYPE_LIST = Object.freeze([
  TX_TYPES.EXPENSE,
  TX_TYPES.INCOME,
  TX_TYPES.TRANSFER
]);

export const CURRENCIES = Object.freeze({
  MAD: Object.freeze({ code: 'MAD', symbol: 'MAD', arLabel: 'درهم', decimals: 2, rateToMAD: 1.0 }),
  EUR: Object.freeze({ code: 'EUR', symbol: '€', arLabel: 'EUR', decimals: 2, rateToMAD: 10.8 }),
  USD: Object.freeze({ code: 'USD', symbol: '$', arLabel: 'USD', decimals: 2, rateToMAD: 10.0 }),
  SAR: Object.freeze({ code: 'SAR', symbol: 'SAR', arLabel: 'SAR', decimals: 2, rateToMAD: 2.67 }),
  AED: Object.freeze({ code: 'AED', symbol: 'AED', arLabel: 'AED', decimals: 2, rateToMAD: 2.72 }),
  GBP: Object.freeze({ code: 'GBP', symbol: '£', arLabel: 'GBP', decimals: 2, rateToMAD: 12.6 }),
  CNY: Object.freeze({ code: 'CNY', symbol: '¥', arLabel: 'CNY', decimals: 2, rateToMAD: 1.38 })
});

export const CURRENCY_CODES = Object.freeze(Object.keys(CURRENCIES));

export const DEFAULT_EXCHANGE_RATES = Object.freeze(
  Object.fromEntries(Object.values(CURRENCIES).map((c) => [c.code, c.rateToMAD]))
);

export const CATEGORY_GROUPS = Object.freeze({
  NECESSITIES: 'necessities',
  DEBTS_SAVINGS: 'debts_savings',
  PERSONAL: 'personal'
});

// Bidirectional mapping for v11.1 short group keys ('nec', 'sav', 'per')
export const LEGACY_GROUP_MAP = Object.freeze({
  nec: CATEGORY_GROUPS.NECESSITIES,
  sav: CATEGORY_GROUPS.DEBTS_SAVINGS,
  per: CATEGORY_GROUPS.PERSONAL,
  necessities: CATEGORY_GROUPS.NECESSITIES,
  debts_savings: CATEGORY_GROUPS.DEBTS_SAVINGS,
  personal: CATEGORY_GROUPS.PERSONAL
});

// Preserves v11.1 exact Arabic category keys mapped to v12.0 groups
export const DEFAULT_CATEGORIES = Object.freeze([
  Object.freeze({ key: 'التقدية', group: CATEGORY_GROUPS.NECESSITIES, color: '#059669', icon: '🛒', selectable: true }),
  Object.freeze({ key: 'الكراء', group: CATEGORY_GROUPS.NECESSITIES, color: '#0D9488', icon: '🏠', selectable: true }),
  Object.freeze({ key: 'الكراء/السلف', group: CATEGORY_GROUPS.NECESSITIES, color: '#0F766E', icon: '🏡', selectable: false }),
  Object.freeze({ key: 'فواتير وتعبئة', group: CATEGORY_GROUPS.NECESSITIES, color: '#2563EB', icon: '📱', selectable: true }),
  Object.freeze({ key: 'طرونسبور/مازوط', group: CATEGORY_GROUPS.NECESSITIES, color: '#D97706', icon: '⛽', selectable: true }),
  Object.freeze({ key: 'صحة', group: CATEGORY_GROUPS.NECESSITIES, color: '#DC2626', icon: '🩺', selectable: true }),
  Object.freeze({ key: 'السلف', group: CATEGORY_GROUPS.DEBTS_SAVINGS, color: '#7C3AED', icon: '🤝', selectable: true }),
  Object.freeze({ key: 'تسديد ديون', group: CATEGORY_GROUPS.DEBTS_SAVINGS, color: '#9333EA', icon: '💳', selectable: true }),
  Object.freeze({ key: 'ادخار', group: CATEGORY_GROUPS.DEBTS_SAVINGS, color: '#10B981', icon: '🐷', selectable: false }),
  Object.freeze({ key: 'مناسبات', group: CATEGORY_GROUPS.PERSONAL, color: '#EA580C', icon: '🎁', selectable: true }),
  Object.freeze({ key: 'مقهى وترفيه', group: CATEGORY_GROUPS.PERSONAL, color: '#DB2777', icon: '☕', selectable: true })
]);

export const LEGACY_CATEGORY_ALIASES = Object.freeze({
  'النقدية': 'التقدية'
});

// Color palettes for custom categories, charts, and theme tokens
export const CATEGORY_PALETTE = Object.freeze([
  '#059669',
  '#0284C7',
  '#D97706',
  '#7C3AED',
  '#DB2777',
  '#DC2626',
  '#0D9488',
  '#4F46E5',
  '#CA8A04',
  '#0891B2'
]);

export const GROUP_COLORS = Object.freeze({
  necessities: '#059669',
  debts_savings: '#7C3AED',
  personal: '#D97706'
});

export const THEME_PALETTES = Object.freeze({
  light: Object.freeze({
    bg: '#F4F6F5',
    surface: '#FFFFFF',
    surfaceVariant: '#E9EFEA',
    primary: '#047857',
    primaryLight: '#10B981',
    accent: '#D97706',
    ok: '#059669',
    warn: '#D97706',
    error: '#DC2626',
    text: '#111827',
    textMuted: '#6B7280',
    border: '#D1D5DB'
  }),
  dark: Object.freeze({
    bg: '#0B1310',
    surface: '#13201B',
    surfaceVariant: '#1D2F28',
    primary: '#10B981',
    primaryLight: '#34D399',
    accent: '#F59E0B',
    ok: '#10B981',
    warn: '#F59E0B',
    error: '#EF4444',
    text: '#F3F4F6',
    textMuted: '#9CA3AF',
    border: '#2D3F37'
  })
});

export const DEFAULT_SPLIT_RATIOS = Object.freeze({
  necessities: 60,
  debts_savings: 20,
  personal: 20
});

export const DEFAULT_QUICK_BUTTONS = Object.freeze([
  Object.freeze({ id: 'q_coffee', nk: 'q_coffee', name: 'Coffee', ic: '☕', amt: 12, cat: 'مقهى وترفيه' }),
  Object.freeze({ id: 'q_taxi', nk: 'q_taxi', name: 'Taxi', ic: '🚕', amt: 15, cat: 'طرونسبور/مازوط' }),
  Object.freeze({ id: 'q_topup', nk: 'q_topup', name: 'Top-up', ic: '📱', amt: 20, cat: 'فواتير وتعبئة' })
]);

export const DEFAULT_FINANCIAL_SETTINGS = Object.freeze({
  cur: 'MAD',
  split: Object.freeze([60, 20, 20]),
  pd: 1,
  pay: 0,
  snow: false,
  lw: 'cash',
  caps: Object.freeze({}),
  exchangeRates: DEFAULT_EXCHANGE_RATES
});

export const SUPPORTED_LANGUAGES = Object.freeze([
  Object.freeze({ code: 'ar', label: 'العربية', dir: 'rtl', locale: 'en-US', speech: 'ar-SA' }),
  Object.freeze({ code: 'ma', label: 'الدارجة', dir: 'rtl', locale: 'en-US', speech: 'ar-MA' }),
  Object.freeze({ code: 'fr', label: 'Français', dir: 'ltr', locale: 'fr-FR', speech: 'fr-FR' }),
  Object.freeze({ code: 'en', label: 'English', dir: 'ltr', locale: 'en-US', speech: 'en-US' }),
  Object.freeze({ code: 'es', label: 'Español', dir: 'ltr', locale: 'es-ES', speech: 'es-ES' }),
  Object.freeze({ code: 'zh', label: '中文', dir: 'ltr', locale: 'zh-CN', speech: 'zh-CN' })
]);

export function normalizeCategoryKey(catKey) {
  if (!catKey || typeof catKey !== 'string') return 'التقدية';
  return LEGACY_CATEGORY_ALIASES[catKey] || catKey;
}

export function normalizeGroupKey(grp) {
  return LEGACY_GROUP_MAP[grp] || CATEGORY_GROUPS.NECESSITIES;
}

export function getCategoryColor(catKey, customCategories = []) {
  const normalized = normalizeCategoryKey(catKey);
  const builtIn = DEFAULT_CATEGORIES.find((c) => c.key === normalized);
  if (builtIn) return builtIn.color;
  const idx = customCategories.findIndex((c) => c.key === normalized);
  if (idx >= 0) return CATEGORY_PALETTE[idx % CATEGORY_PALETTE.length];
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = ((hash << 5) - hash + normalized.charCodeAt(i)) | 0;
  }
  return CATEGORY_PALETTE[Math.abs(hash) % CATEGORY_PALETTE.length];
}
