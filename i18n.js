/**
 * FlousPay v12.0 — Internationalization (i18n), Currency Formatting & Smart Voice Parser
 * Native ES Module (flat root structure).
 *
 * Features:
 * - Fetches and caches './locales.json' (with localStorage fallback for instant/offline boot)
 * - Automatic RTL/LTR switching via applyLang() ('ar', 'ma', 'fr', 'en', 'es', 'zh')
 * - Translation lookup t(), category localization cn(), pluralization helpers, and currency formatting (MAD -> 'درهم' in ar/ma)
 * - Multilingual Smart Voice Parser (startVoiceInput, w2n, voiceItems, guessCategory) with Levenshtein fuzzy matching
 */

import {
  CURRENCIES,
  DEFAULT_CATEGORIES,
  LEGACY_KEYS,
  SUPPORTED_LANGUAGES,
  normalizeCategoryKey,
  normalizeGroupKey
} from './constants.js';
import { nd } from './crypto.js';

const LOCALES_URL = './locales.json';
const LOCALES_CACHE_KEY = 'flouspay_locales_cache_v12';
const DEFAULT_LANG = 'ar';

const SUPPORTED_CODE_SET = new Set(SUPPORTED_LANGUAGES.map((l) => l.code));

let localesData = null;
let loadPromise = null;
let currentLang = detectInitialLang();

// ---------------- Language Persistence & Detection ----------------

function detectInitialLang() {
  try {
    const rawUi = globalThis.localStorage?.getItem(LEGACY_KEYS.UI);
    if (rawUi) {
      const parsed = JSON.parse(rawUi);
      if (parsed?.lang && SUPPORTED_CODE_SET.has(parsed.lang)) {
        return parsed.lang;
      }
    }
    const directLang = globalThis.localStorage?.getItem('flouspay_lang');
    if (directLang && SUPPORTED_CODE_SET.has(directLang)) {
      return directLang;
    }
  } catch (_err) {
    // ignore storage errors
  }

  const navLang = String(globalThis.navigator?.language || 'ar').toLowerCase();
  if (navLang.startsWith('fr')) return 'fr';
  if (navLang.startsWith('es')) return 'es';
  if (navLang.startsWith('zh')) return 'zh';
  if (navLang.startsWith('en')) return 'en';
  if (navLang === 'ar-ma') return 'ma';
  return DEFAULT_LANG;
}

function persistLangPreference(langCode) {
  try {
    globalThis.localStorage?.setItem('flouspay_lang', langCode);
    const rawUi = globalThis.localStorage?.getItem(LEGACY_KEYS.UI);
    const uiObj = rawUi ? JSON.parse(rawUi) : {};
    if (uiObj && typeof uiObj === 'object') {
      uiObj.lang = langCode;
      globalThis.localStorage?.setItem(LEGACY_KEYS.UI, JSON.stringify(uiObj));
    }
  } catch (_err) {
    // ignore storage errors
  }
}

function hydrateCachedLocales() {
  if (localesData) return localesData;
  try {
    const raw = globalThis.localStorage?.getItem(LOCALES_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.strings) {
        localesData = parsed;
      }
    }
  } catch (_err) {
    // ignore cache parse errors
  }
  return localesData;
}

/**
 * Fetches and caches './locales.json' in memory and localStorage.
 * Safe to call repeatedly; concurrent calls share the same promise.
 * @param {boolean} [forceRefresh]
 * @returns {Promise<object>}
 */
export async function loadLocales(forceRefresh = false) {
  if (localesData && !forceRefresh) {
    return localesData;
  }
  if (!forceRefresh) {
    hydrateCachedLocales();
  }
  if (loadPromise && !forceRefresh) {
    return loadPromise;
  }

  loadPromise = (async () => {
    try {
      const res = await fetch(LOCALES_URL, { cache: forceRefresh ? 'reload' : 'default' });
      if (!res.ok) {
        throw new Error(`Failed to fetch ${LOCALES_URL}: HTTP ${res.status}`);
      }
      const json = await res.json();
      if (json && typeof json === 'object') {
        localesData = json;
        try {
          globalThis.localStorage?.setItem(LOCALES_CACHE_KEY, JSON.stringify(json));
        } catch (_err) {
          // ignore quota errors
        }
      }
    } catch (err) {
      if (!localesData) {
        console.warn('[i18n] Using fallback dictionary; could not load locales.json:', err?.message || err);
        localesData = { languages: {}, category_groups: {}, categories: {}, weekdays_short: {}, strings: {} };
      }
    } finally {
      loadPromise = null;
    }
    return localesData;
  })();

  return loadPromise;
}

export function getLocales() {
  return hydrateCachedLocales() || { languages: {}, category_groups: {}, categories: {}, weekdays_short: {}, strings: {} };
}

export function getLang() {
  return currentLang;
}

export function getLangMeta(langCode = currentLang) {
  const code = SUPPORTED_CODE_SET.has(langCode) ? langCode : DEFAULT_LANG;
  return SUPPORTED_LANGUAGES.find((l) => l.code === code) || SUPPORTED_LANGUAGES[0];
}

export function getDirection(langCode = currentLang) {
  return getLangMeta(langCode).dir;
}

/**
 * Switches the active language, updates <html> lang/dir attributes (RTL/LTR),
 * translates DOM elements tagged with [data-i], [data-p], [data-t], and notifies listeners.
 * @param {string} langCode
 * @returns {string} Active normalized language code
 */
export function applyLang(langCode = currentLang) {
  const normalized = SUPPORTED_CODE_SET.has(langCode) ? langCode : DEFAULT_LANG;
  currentLang = normalized;
  persistLangPreference(normalized);

  const meta = getLangMeta(normalized);
  const doc = globalThis.document;
  if (doc?.documentElement) {
    doc.documentElement.lang = normalized === 'ma' ? 'ar-MA' : normalized;
    doc.documentElement.dir = meta.dir;
    doc.documentElement.dataset.lang = normalized;
  }

  if (doc?.querySelectorAll) {
    doc.querySelectorAll('[data-i]').forEach((el) => {
      const key = el.getAttribute('data-i');
      if (key) el.textContent = t(key, {}, normalized);
    });
    doc.querySelectorAll('[data-p]').forEach((el) => {
      const key = el.getAttribute('data-p');
      if (key) el.setAttribute('placeholder', t(key, {}, normalized));
    });
    doc.querySelectorAll('[data-t]').forEach((el) => {
      const key = el.getAttribute('data-t');
      if (key) {
        const label = t(key, {}, normalized);
        el.setAttribute('title', label);
        el.setAttribute('aria-label', label);
      }
    });
  }

  if (typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    globalThis.dispatchEvent(new CustomEvent('flouspay:langchange', {
      detail: { lang: normalized, dir: meta.dir, locale: meta.locale }
    }));
  }

  return normalized;
}

// ---------------- Translation & Formatting Helpers ----------------

/**
 * Looks up a localized UI string by key and interpolates {var} or '#' placeholders.
 * Supports t('key'), t('key', { c: 5 }), t('key', { c: 5 }, 'fr'), and t('key', 'fr').
 * @param {string} key
 * @param {Record<string, any>|string} [varsOrLang]
 * @param {string} [langOverride]
 * @returns {string}
 */
export function t(key, varsOrLang = {}, langOverride = undefined) {
  let vars = {};
  let lang = currentLang;

  if (typeof varsOrLang === 'string') {
    lang = SUPPORTED_CODE_SET.has(varsOrLang) ? varsOrLang : currentLang;
  } else if (varsOrLang && typeof varsOrLang === 'object') {
    vars = varsOrLang;
  }

  if (langOverride && SUPPORTED_CODE_SET.has(langOverride)) {
    lang = langOverride;
  }

  const dict = getLocales().strings || {};
  const entry = dict[key];
  let template = entry?.[lang] || entry?.en || entry?.ar || key;

  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      const valStr = v === null || v === undefined ? '' : String(v);
      template = template.replaceAll(`{${k}}`, valStr);
    }
    if (template.includes('#') && (vars.c !== undefined || vars.n !== undefined)) {
      template = template.replaceAll('#', String(vars.c ?? vars.n));
    }
  }

  return template;
}

/**
 * Resolves a localized category name for built-in v11.1 keys or user custom categories.
 * @param {string} catKey
 * @param {Array<{ key: string, ar?: string, fr?: string, name?: string }>} [customCategories]
 * @param {string} [langOverride]
 * @returns {string}
 */
export function cn(catKey, customCategories = [], langOverride = currentLang) {
  const lang = SUPPORTED_CODE_SET.has(langOverride) ? langOverride : currentLang;
  const normalizedKey = normalizeCategoryKey(catKey);
  const catDict = getLocales().categories || {};

  if (catDict[normalizedKey]) {
    return catDict[normalizedKey][lang]
      || catDict[normalizedKey].en
      || catDict[normalizedKey].ar
      || normalizedKey;
  }

  const custom = (customCategories || []).find(
    (c) => c && (c.key === catKey || c.key === normalizedKey)
  );
  if (custom) {
    if (lang === 'ar' || lang === 'ma') {
      return (custom.ar || custom.name || custom.fr || normalizedKey).trim();
    }
    return (custom.fr || custom.name || custom.ar || normalizedKey).trim();
  }

  return normalizedKey;
}

export function groupLabel(groupKey, langOverride = currentLang) {
  const lang = SUPPORTED_CODE_SET.has(langOverride) ? langOverride : currentLang;
  const normalized = normalizeGroupKey(groupKey);
  const grpDict = getLocales().category_groups || {};
  const entry = grpDict[normalized];
  return entry?.[lang] || entry?.en || entry?.ar || normalized;
}

/**
 * Returns the currency display label. 'MAD' renders as 'درهم' in 'ar' and 'ma'.
 * @param {string} [cur]
 * @param {string} [langOverride]
 * @returns {string}
 */
export function currencyLabel(cur = 'MAD', langOverride = currentLang) {
  const code = String(cur || 'MAD').toUpperCase();
  const lang = SUPPORTED_CODE_SET.has(langOverride) ? langOverride : currentLang;
  if (code === 'MAD' && (lang === 'ar' || lang === 'ma')) {
    return CURRENCIES.MAD.arLabel; // 'درهم'
  }
  return CURRENCIES[code]?.code || code;
}

export function formatNumber(value, langOverride = currentLang, maxDecimals = 2) {
  const num = Number(value) || 0;
  const meta = getLangMeta(langOverride);
  const hasFraction = Math.round((Math.abs(num) * 100)) % 100 !== 0;
  try {
    return new Intl.NumberFormat(meta.locale, {
      minimumFractionDigits: hasFraction ? Math.min(2, maxDecimals) : 0,
      maximumFractionDigits: maxDecimals
    }).format(num);
  } catch (_err) {
    return hasFraction ? num.toFixed(2) : String(Math.round(num));
  }
}

/**
 * Formats a monetary value with localized digits/separators and currency label.
 * MAD renders as 'درهم' in Arabic ('ar') and Moroccan Darija ('ma').
 */
export function formatMoney(amount, currency = 'MAD', hideNumbers = false, langOverride = currentLang) {
  if (hideNumbers) return '••••';
  const num = Number(amount) || 0;
  const formatted = formatNumber(num, langOverride, CURRENCIES[currency]?.decimals ?? 2);
  return `${formatted} ${currencyLabel(currency, langOverride)}`;
}

// ---------------- Pluralization & Calendar Helpers ----------------

export function dayTxt(days, langOverride = currentLang) {
  const n = Math.max(0, Math.round(Number(days) || 0));
  const lang = SUPPORTED_CODE_SET.has(langOverride) ? langOverride : currentLang;
  switch (lang) {
    case 'ar':
      if (n === 0) return 'آخر يوم';
      if (n === 1) return 'يوم واحد متبقٍ';
      if (n === 2) return 'يومان متبقيان';
      if (n >= 3 && n <= 10) return `${n} أيام متبقية`;
      return `${n} يوماً متبقياً`;
    case 'ma':
      if (n === 0) return 'آخر نهار';
      return `${n} نهار بقى`;
    case 'fr':
      return n <= 1 ? `${n} jour restant` : `${n} jours restants`;
    case 'es':
      return n === 1 ? `${n} día restante` : `${n} días restantes`;
    case 'zh':
      return `剩余 ${n} 天`;
    case 'en':
    default:
      return n === 1 ? `${n} day left` : `${n} days left`;
  }
}

export function monthsTxt(months, langOverride = currentLang) {
  const n = Math.max(0, Math.round(Number(months) || 0));
  const lang = SUPPORTED_CODE_SET.has(langOverride) ? langOverride : currentLang;
  switch (lang) {
    case 'ar':
      if (n === 1) return 'شهر واحد';
      if (n === 2) return 'شهران';
      if (n >= 3 && n <= 10) return `${n} أشهر`;
      return `${n} شهراً`;
    case 'ma':
      if (n === 2) return 'شهرين';
      return `${n} شهور`;
    case 'fr':
      return `${n} mois`;
    case 'es':
      return n === 1 ? `${n} mes` : `${n} meses`;
    case 'zh':
      return `${n} 个月`;
    case 'en':
    default:
      return n === 1 ? `${n} month` : `${n} months`;
  }
}

export function itemsCountTxt(count, langOverride = currentLang) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  const lang = SUPPORTED_CODE_SET.has(langOverride) ? langOverride : currentLang;
  switch (lang) {
    case 'ar':
      if (n === 1) return 'عنصر واحد';
      if (n === 2) return 'عنصران';
      if (n >= 3 && n <= 10) return `${n} عناصر`;
      return `${n} عنصراً`;
    case 'ma':
      return `${n} حاجات`;
    case 'fr':
      return n <= 1 ? `${n} élément` : `${n} éléments`;
    case 'es':
      return n === 1 ? `${n} elemento` : `${n} elementos`;
    case 'zh':
      return `${n} 项`;
    case 'en':
    default:
      return n === 1 ? `${n} item` : `${n} items`;
  }
}

export function weekdayShort(dayIndexSun0, langOverride = currentLang) {
  const idx = ((Number(dayIndexSun0) % 7) + 7) % 7;
  const lang = SUPPORTED_CODE_SET.has(langOverride) ? langOverride : currentLang;
  const map = getLocales().weekdays_short || {};
  const list = map[lang] || map.en;
  if (Array.isArray(list) && list[idx]) {
    return list[idx];
  }
  const fallback = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return fallback[idx];
}

// ---------------- Text Normalization & Levenshtein ----------------

export function normalizeArabic(text) {
  if (!text) return '';
  return nd(String(text))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const dp = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) dp[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length];
}

// ---------------- Smart Voice Parser (6 Languages) ----------------

const WORD_NUMBERS = Object.freeze({
  // Arabic & Moroccan Darija
  'واحد': 1, 'واحدة': 1, 'وحده': 1, 'جوج': 2, 'زوج': 2, 'اثنين': 2, 'اتنين': 2,
  'تلاتة': 3, 'ثلاثة': 3, 'تلاته': 3, 'ثلاثه': 3, 'ربعة': 4, 'أربعة': 4, 'اربعة': 4, 'اربعه': 4,
  'خمسة': 5, 'خمسه': 5, 'ستة': 6, 'سته': 6, 'سبعة': 7, 'سبعه': 7,
  'تمنية': 8, 'ثمانية': 8, 'تمنيه': 8, 'ثمانيه': 8, 'تسعود': 9, 'تسعة': 9, 'تسعه': 9,
  'عشرة': 10, 'عشره': 10, 'حدعش': 11, 'احد عشر': 11, 'طناش': 12, 'اثنا عشر': 12,
  'تلطعش': 13, 'ربعطعش': 14, 'خمسطعش': 15, 'خمسة عشر': 15, 'سطعش': 16,
  'سبعطعش': 17, 'تمنطعش': 18, 'تسعطعش': 19,
  'عشرين': 20, 'عشرون': 20, 'تلاتين': 30, 'ثلاثين': 30, 'ثلاثون': 30,
  'ربعين': 40, 'أربعين': 40, 'اربعين': 40, 'أربعون': 40,
  'خمسين': 50, 'خمسون': 50, 'ستين': 60, 'ستون': 60,
  'سبعين': 70, 'سبعون': 70, 'تمانين': 80, 'ثمانين': 80, 'ثمانون': 80,
  'تسعين': 90, 'تسعون': 90,
  'مية': 100, 'مائة': 100, 'ميه': 100, 'مياتين': 200, 'مئتين': 200, 'ميتين': 200,
  'تلاتمية': 300, 'ثلاثمائة': 300, 'ربعمية': 400, 'أربعمائة': 400,
  'خمسمية': 500, 'خمسمائة': 500, 'ستمية': 600, 'سبعمية': 700, 'تمنمية': 800, 'تسعمية': 900,
  'الف': 1000, 'ألف': 1000, 'الفين': 2000, 'ألفين': 2000,
  // French
  un: 1, une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5,
  six: 6, sept: 7, huit: 8, neuf: 9, dix: 10,
  onze: 11, douze: 12, treize: 13, quatorze: 14, quinze: 15,
  seize: 16, vingt: 20, trente: 30, quarante: 40, cinquante: 50,
  soixante: 60, cent: 100, cents: 100, mille: 1000,
  // English
  one: 1, two: 2, three: 3, four: 4, five: 5,
  seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
  // Spanish
  uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5,
  seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
  veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50,
  sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, quinientos: 500, mil: 1000
});

const CONNECTOR_WORDS = new Set(['و', 'et', 'and', 'y']);

const ZH_DIGITS = Object.freeze({
  '零': 0, '〇': 0,
  '一': 1, '壹': 1,
  '二': 2, '两': 2, '兩': 2, '贰': 2,
  '三': 3, '叁': 3,
  '四': 4, '肆': 4,
  '五': 5, '伍': 5,
  '六': 6, '陆': 6,
  '七': 7, '柒': 7,
  '八': 8, '捌': 8,
  '九': 9, '玖': 9
});

const ZH_UNITS = Object.freeze({
  '十': 10, '拾': 10,
  '百': 100, '佰': 100,
  '千': 1000, '仟': 1000,
  '万': 10000, '萬': 10000
});

function parseChineseNumeral(zhStr) {
  let total = 0;
  let section = 0;
  let current = 0;

  for (const ch of zhStr) {
    if (Object.prototype.hasOwnProperty.call(ZH_DIGITS, ch)) {
      current = ZH_DIGITS[ch];
    } else if (Object.prototype.hasOwnProperty.call(ZH_UNITS, ch)) {
      const unit = ZH_UNITS[ch];
      if (unit === 10000) {
        section = (section + current) * unit;
        total += section;
        section = 0;
        current = 0;
      } else {
        if (current === 0 && unit === 10 && section === 0) {
          current = 1;
        }
        section += current * unit;
        current = 0;
      }
    }
  }
  return total + section + current;
}

const CATEGORY_SYNONYMS = [
  // Groceries / التقدية
  ['تقدية', 'التقدية'], ['خضرة', 'التقدية'], ['خضر', 'التقدية'], ['فواكه', 'التقدية'],
  ['سوق', 'التقدية'], ['لحم', 'التقدية'], ['دجاج', 'التقدية'], ['حوت', 'التقدية'],
  ['خبز', 'التقدية'], ['حليب', 'التقدية'], ['أكل', 'التقدية'], ['ماكلة', 'التقدية'],
  ['غداء', 'التقدية'], ['عشاء', 'التقدية'], ['فطور', 'التقدية'], ['حانوت', 'التقدية'],
  ['supermarket', 'التقدية'], ['groceries', 'التقدية'], ['grocery', 'التقدية'],
  ['marjane', 'التقدية'], ['carrefour', 'التقدية'], ['courses', 'التقدية'],
  ['nourriture', 'التقدية'], ['épicerie', 'التقدية'], ['epicerie', 'التقدية'],
  ['supermarché', 'التقدية'], ['food', 'التقدية'], ['lunch', 'التقدية'], ['dinner', 'التقدية'],
  ['compras', 'التقدية'], ['supermercado', 'التقدية'], ['comida', 'التقدية'],
  ['买菜', 'التقدية'], ['超市', 'التقدية'], ['菜市场', 'التقدية'], ['午饭', 'التقدية'], ['晚饭', 'التقدية'],

  // Rent / الكراء
  ['كراء', 'الكراء'], ['كرا', 'الكراء'], ['إيجار', 'الكراء'], ['سكن', 'الكراء'],
  ['loyer', 'الكراء'], ['appartement', 'الكراء'], ['rent', 'الكراء'],
  ['alquiler', 'الكراء'], ['renta', 'الكراء'], ['房租', 'الكراء'],

  // Bills & Top-up / فواتير وتعبئة
  ['فاتورة', 'فواتير وتعبئة'], ['فواتير', 'فواتير وتعبئة'], ['تعبئة', 'فواتير وتعبئة'],
  ['روشارج', 'فواتير وتعبئة'], ['الضو', 'فواتير وتعبئة'], ['كهرباء', 'فواتير وتعبئة'],
  ['ماء', 'فواتير وتعبئة'], ['انترنت', 'فواتير وتعبئة'], ['ويفي', 'فواتير وتعبئة'],
  ['تلفون', 'فواتير وتعبئة'], ['اتصالات', 'فواتير وتعبئة'], ['أورنج', 'فواتير وتعبئة'], ['إنوي', 'فواتير وتعبئة'],
  ['recharge', 'فواتير وتعبئة'], ['facture', 'فواتير وتعبئة'], ['électricité', 'فواتير وتعبئة'],
  ['wifi', 'فواتير وتعبئة'], ['internet', 'فواتير وتعبئة'], ['mobile', 'فواتير وتعبئة'],
  ['bill', 'فواتير وتعبئة'], ['bills', 'فواتير وتعبئة'], ['topup', 'فواتير وتعبئة'], ['top-up', 'فواتير وتعبئة'],
  ['factura', 'فواتير وتعبئة'], ['recarga', 'فواتير وتعبئة'], ['luz', 'فواتير وتعبئة'],
  ['电费', 'فواتير وتعبئة'], ['水费', 'فواتير وتعبئة'], ['话费', 'فواتير وتعبئة'], ['网费', 'فواتير وتعبئة'], ['充值', 'فواتير وتعبئة'],

  // Transport & Fuel / طرونسبور/مازوط
  ['طرونسبور', 'طرونسبور/مازوط'], ['طاكسي', 'طرونسبور/مازوط'], ['تاكسي', 'طرونسبور/مازوط'],
  ['طوبيس', 'طرونسبور/مازوط'], ['حافلة', 'طرونسبور/مازوط'], ['مازوط', 'طرونسبور/مازوط'],
  ['بنزين', 'طرونسبور/مازوط'], ['ليصانص', 'طرونسبور/مازوط'], ['وقود', 'طرونسبور/مازوط'],
  ['نقل', 'طرونسبور/مازوط'], ['طرام', 'طرونسبور/مازوط'], ['قطار', 'طرونسبور/مازوط'],
  ['باركينغ', 'طرونسبور/مازوط'], ['بونص', 'طرونسبور/مازوط'],
  ['taxi', 'طرونسبور/مازوط'], ['uber', 'طرونسبور/مازوط'], ['indrive', 'طرونسبور/مازوط'],
  ['careem', 'طرونسبور/مازوط'], ['transport', 'طرونسبور/مازوط'], ['essence', 'طرونسبور/مازوط'],
  ['carburant', 'طرونسبور/مازوط'], ['gasoil', 'طرونسبور/مازوط'], ['péage', 'طرونسبور/مازوط'],
  ['fuel', 'طرونسبور/مازوط'], ['gas', 'طرونسبور/مازوط'], ['bus', 'طرونسبور/مازوط'], ['train', 'طرونسبور/مازوط'],
  ['transporte', 'طرونسبور/مازوط'], ['gasolina', 'طرونسبور/مازوط'],
  ['出租车', 'طرونسبور/مازوط'], ['打车', 'طرونسبور/مازوط'], ['加油', 'طرونسبور/مازوط'], ['交通', 'طرونسبور/مازوط'], ['地铁', 'طرونسبور/مازوط'], ['公交', 'طرونسبور/مازوط'],

  // Health / صحة
  ['صحة', 'صحة'], ['طبيب', 'صحة'], ['دكتور', 'صحة'], ['دواء', 'صحة'], ['دوا', 'صحة'],
  ['فرماسيان', 'صحة'], ['صيدلية', 'صحة'], ['تحاليل', 'صحة'], ['سبيطار', 'صحة'], ['مستشفى', 'صحة'],
  ['pharmacie', 'صحة'], ['médecin', 'صحة'], ['medecin', 'صحة'], ['santé', 'صحة'], ['sante', 'صحة'],
  ['médicament', 'صحة'], ['doctor', 'صحة'], ['health', 'صحة'], ['pharmacy', 'صحة'], ['medicine', 'صحة'],
  ['salud', 'صحة'], ['farmacia', 'صحة'], ['médico', 'صحة'],
  ['医院', 'صحة'], ['药店', 'صحة'], ['看病', 'صحة'], ['买药', 'صحة'], ['医疗', 'صحة'],

  // Loan / السلف
  ['سلف', 'السلف'], ['قرض', 'السلف'], ['تسليف', 'السلف'],
  ['prêt', 'السلف'], ['pret', 'السلف'], ['loan', 'السلف'], ['préstamo', 'السلف'], ['借款', 'السلف'],

  // Debt Payment / تسديد ديون
  ['تسديد ديون', 'تسديد ديون'], ['خلاص الكريدي', 'تسديد ديون'], ['دين', 'تسديد ديون'], ['ديون', 'تسديد ديون'], ['كريدي', 'تسديد ديون'],
  ['remboursement', 'تسديد ديون'], ['dette', 'تسديد ديون'], ['crédit', 'تسديد ديون'],
  ['debt', 'تسديد ديون'], ['deuda', 'تسديد ديون'], ['还债', 'تسديد ديون'], ['还款', 'تسديد ديون'],

  // Occasions / مناسبات
  ['مناسبة', 'مناسبات'], ['مناسبات', 'مناسبات'], ['هدية', 'مناسبات'], ['كادو', 'مناسبات'],
  ['عيد', 'مناسبات'], ['عرس', 'مناسبات'], ['حفلة', 'مناسبات'],
  ['cadeau', 'مناسبات'], ['occasion', 'مناسبات'], ['fête', 'مناسبات'],
  ['gift', 'مناسبات'], ['birthday', 'مناسبات'], ['regalo', 'مناسبات'], ['fiesta', 'مناسبات'],
  ['礼物', 'مناسبات'], ['聚会', 'مناسبات'], ['红包', 'مناسبات'],

  // Coffee & Leisure / مقهى وترفيه
  ['قهوة', 'مقهى وترفيه'], ['كافي', 'مقهى وترفيه'], ['مقهى', 'مقهى وترفيه'], ['أتاي', 'مقهى وترفيه'],
  ['ترفيه', 'مقهى وترفيه'], ['سينما', 'مقهى وترفيه'], ['نشاط', 'مقهى وترفيه'], ['خرجة', 'مقهى وترفيه'], ['ريسطو', 'مقهى وترفيه'],
  ['café', 'مقهى وترفيه'], ['cafe', 'مقهى وترفيه'], ['coffee', 'مقهى وترفيه'], ['restaurant', 'مقهى وترفيه'],
  ['loisirs', 'مقهى وترفيه'], ['cinéma', 'مقهى وترفيه'], ['cinema', 'مقهى وترفيه'], ['leisure', 'مقهى وترفيه'],
  ['ocio', 'مقهى وترفيه'], ['咖啡', 'مقهى وترفيه'], ['奶茶', 'مقهى وترفيه'], ['电影', 'مقهى وترفيه'], ['娱乐', 'مقهى وترفيه']
].sort((a, b) => b[0].length - a[0].length);

const CURRENCY_NOISE_REGEX = /\b(درهم|دراهم|dh|dhs|mad|dirham|dirhams|eur|euro|euros|usd|dollar|dollars|sar|aed|gbp|cny|yuan|rmb)\b|[¥€$£块元]/gi;

/**
 * Converts spoken number words in Arabic, Darija, French, English, Spanish, and Chinese
 * into numeric digits while normalizing Arabic-Indic/Persian numerals.
 * @param {string} rawText
 * @returns {string}
 */
export function w2n(rawText) {
  if (!rawText) return '';
  let text = nd(String(rawText));

  // Normalize comma decimals like 12,50 -> 12.50
  text = text.replace(/(\d),(\d)/g, '$1.$2');

  // French compound number phrases (multi-word & hyphenated)
  text = text
    .replace(/\bquatre[-\s]vingts?[-\s]dix(?:[-\s](un|deux|trois|quatre|cinq|six|sept|huit|neuf))?\b/gi, (_, unit) => {
      const u = unit ? WORD_NUMBERS[unit.toLowerCase()] || 0 : 0;
      return String(90 + u);
    })
    .replace(/\bquatre[-\s]vingts?(?:[-\s](un|deux|trois|quatre|cinq|six|sept|huit|neuf))?\b/gi, (_, unit) => {
      const u = unit ? WORD_NUMBERS[unit.toLowerCase()] || 0 : 0;
      return String(80 + u);
    })
    .replace(/\bsoixante[-\s]dix(?:[-\s](?:et[-\s])?(un|deux|trois|quatre|cinq|six|sept|huit|neuf|onze|douze|treize|quatorze|quinze|seize))?\b/gi, (_, unit) => {
      const u = unit ? WORD_NUMBERS[unit.toLowerCase()] || 0 : 0;
      return String(70 + u);
    });

  // Chinese numeral sequences (e.g., 二十五 -> 25, 两百 -> 200, 十五 -> 15)
  text = text.replace(/[零〇一壹二两兩贰三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟万萬]+/g, (match) => {
    const val = parseChineseNumeral(match);
    return val > 0 ? ` ${val} ` : match;
  });

  // Tokenize word numbers (Arabic/Darija/FR/EN/ES)
  const tokens = text.split(/\s+/).filter(Boolean);
  const out = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const rawTok = tokens[i];
    const clean = normalizeArabic(rawTok.replace(/[,،.;:!?()]/g, ''));
    const num = WORD_NUMBERS[clean];

    if (num !== undefined) {
      let total = 0;
      let current = num;

      while (i + 1 < tokens.length) {
        const nextNorm = normalizeArabic(tokens[i + 1].replace(/[,،.;:!?()]/g, ''));

        if (CONNECTOR_WORDS.has(nextNorm) && i + 2 < tokens.length) {
          const afterNorm = normalizeArabic(tokens[i + 2].replace(/[,،.;:!?()]/g, ''));
          const afterVal = WORD_NUMBERS[afterNorm];
          if (afterVal !== undefined) {
            if (afterVal >= 100 && afterVal > current) {
              current *= afterVal;
            } else {
              current += afterVal;
            }
            i += 2;
            continue;
          }
        }

        const directVal = WORD_NUMBERS[nextNorm];
        if (directVal !== undefined) {
          if (directVal === 1000) {
            total += (current || 1) * 1000;
            current = 0;
            i += 1;
            continue;
          }
          if (directVal === 100 && current < 10) {
            current *= 100;
            i += 1;
            continue;
          }
          if (directVal < 100 && current >= 20) {
            current += directVal;
            i += 1;
            continue;
          }
        }
        break;
      }

      out.push(String(total + current));
    } else {
      out.push(rawTok);
    }
  }

  return out.join(' ');
}

/**
 * Matches a spoken phrase against custom categories, multilingual synonyms,
 * localized category names, and Levenshtein fuzzy tokens.
 * @param {string} phrase
 * @param {Array<{ key: string, ar?: string, fr?: string, name?: string }>} [customCategories]
 * @returns {{ cat: string, guessedFallback: boolean }}
 */
export function guessCategory(phrase, customCategories = []) {
  const norm = normalizeArabic(phrase);
  if (!norm) return { cat: 'التقدية', guessedFallback: true };

  // 1. Custom categories first
  for (const c of customCategories || []) {
    if (!c || !c.key) continue;
    const arN = normalizeArabic(c.ar || '');
    const frN = normalizeArabic(c.fr || '');
    const nameN = normalizeArabic(c.name || '');
    if (
      (arN.length >= 2 && norm.includes(arN))
      || (frN.length >= 2 && norm.includes(frN))
      || (nameN.length >= 2 && norm.includes(nameN))
    ) {
      return { cat: c.key, guessedFallback: false };
    }
  }

  // 2. Longest substring match from multilingual synonym table
  for (const [syn, catKey] of CATEGORY_SYNONYMS) {
    const sNorm = normalizeArabic(syn);
    if (sNorm && norm.includes(sNorm)) {
      return { cat: catKey, guessedFallback: false };
    }
  }

  // 3. Built-in localized category names in all 6 languages
  const selectableBuiltIns = DEFAULT_CATEGORIES.filter((c) => c.selectable);
  for (const cat of selectableBuiltIns) {
    for (const langMeta of SUPPORTED_LANGUAGES) {
      const localized = normalizeArabic(cn(cat.key, customCategories, langMeta.code));
      if (localized.length >= 2 && norm.includes(localized)) {
        return { cat: cat.key, guessedFallback: false };
      }
    }
  }

  // 4. Fuzzy Levenshtein matching for tokens of length >= 4
  const tokens = norm.split(/[\s,،.;:!?/\\-]+/).filter((tok) => tok.length >= 4);
  for (const tok of tokens) {
    for (const [syn, catKey] of CATEGORY_SYNONYMS) {
      const sNorm = normalizeArabic(syn);
      if (sNorm.length < 4) continue;
      const maxDist = sNorm.length >= 7 ? 2 : 1;
      if (levenshtein(tok, sNorm) <= maxDist) {
        return { cat: catKey, guessedFallback: false };
      }
    }
  }

  // 5. Fallback to default category ('التقدية')
  return { cat: 'التقدية', guessedFallback: true };
}

/**
 * Extracts one or more expense items from spoken text in any supported language.
 * Example: "قهوة 15 وطاكسي 25" -> [{ amount: 15, cat: 'مقهى وترفيه', ... }, { amount: 25, cat: 'طرونسبور/مازوط', ... }]
 * @param {string} spokenText
 * @param {Array} [customCategories]
 * @returns {Array<{ amount: number, cat: string, guessedFallback: boolean, note: string, originalPhrase: string }>}
 */
export function voiceItems(spokenText, customCategories = []) {
  if (!spokenText || typeof spokenText !== 'string') return [];

  const converted = w2n(spokenText);
  const numRegex = /\d+(?:\.\d+)?/g;
  const matches = [];
  let m;
  while ((m = numRegex.exec(converted)) !== null) {
    const amount = parseFloat(m[0]);
    if (Number.isFinite(amount) && amount > 0) {
      matches.push({
        amount,
        index: m.index,
        end: m.index + m[0].length
      });
    }
  }

  if (!matches.length) return [];

  const items = [];
  for (let i = 0; i < matches.length; i += 1) {
    const cur = matches[i];
    const segStart = i === 0 ? 0 : matches[i - 1].end;
    const segEnd = i === matches.length - 1 ? converted.length : matches[i + 1].index;

    const before = converted.slice(segStart, cur.index).trim();
    const after = converted.slice(cur.end, segEnd).trim();

    // Strip leading conjunctions/currency noise to isolate the most relevant category clue
    const cleanAfter = after.replace(CURRENCY_NOISE_REGEX, '').replace(/^[\s,،]+/, '').trim();
    const cleanBefore = before.replace(CURRENCY_NOISE_REGEX, '').trim();

    let cluePhrase = '';
    if (cleanBefore && !/^(و|et|and|y|plus)$/i.test(cleanBefore)) {
      cluePhrase = cleanBefore;
    }
    if (cleanAfter && !/^(و|et|and|y|plus)$/i.test(cleanAfter)) {
      cluePhrase = cluePhrase ? `${cluePhrase} ${cleanAfter}` : cleanAfter;
    }
    if (!cluePhrase) {
      cluePhrase = `${before} ${after}`.trim() || converted;
    }

    const guessed = guessCategory(cluePhrase, customCategories);
    const cleanedNote = cluePhrase
      .replace(/^(و|et|and|y)\s+/i, '')
      .replace(/\s+(و|et|and|y)$/i, '')
      .trim();

    items.push({
      amount: Math.round((cur.amount + Number.EPSILON) * 100) / 100,
      cat: guessed.cat,
      guessedFallback: guessed.guessedFallback,
      note: cleanedNote || spokenText.trim(),
      originalPhrase: spokenText.trim()
    });
  }

  return items;
}

export function isVoiceSupported() {
  return typeof globalThis !== 'undefined'
    && Boolean(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition);
}

/**
 * Starts Web Speech API recognition configured for the active language, evaluates
 * up to 3 alternatives with voiceItems(), and invokes callbacks.
 * @param {{
 *   lang?: string,
 *   customCategories?: Array,
 *   continuous?: boolean,
 *   interimResults?: boolean,
 *   maxAlternatives?: number,
 *   onStart?: () => void,
 *   onInterim?: (transcript: string) => void,
 *   onResult?: (payload: { transcript: string, items: Array, alternatives: string[] }) => void,
 *   onError?: (err: { code: string, message: string }) => void,
 *   onEnd?: () => void
 * }} [options]
 */
export function startVoiceInput(options = {}) {
  const SpeechRec = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
  if (!SpeechRec) {
    const err = {
      code: 'UNSUPPORTED',
      message: t('voice_unsupported', {}, options.lang || currentLang)
    };
    options.onError?.(err);
    return { supported: false, recognition: null, stop: () => {} };
  }

  const langMeta = getLangMeta(options.lang || currentLang);
  const recognition = new SpeechRec();
  recognition.lang = langMeta.speech || 'ar-SA';
  recognition.continuous = Boolean(options.continuous);
  recognition.interimResults = Boolean(options.interimResults);
  recognition.maxAlternatives = options.maxAlternatives || 3;

  recognition.onstart = () => {
    options.onStart?.();
  };

  recognition.onresult = (event) => {
    const results = event?.results;
    if (!results || !results.length) return;

    const latest = results[results.length - 1];
    const alternatives = [];
    for (let i = 0; i < latest.length; i += 1) {
      const tr = latest[i]?.transcript?.trim();
      if (tr) alternatives.push(tr);
    }

    const primaryTranscript = alternatives[0] || '';
    if (!latest.isFinal) {
      options.onInterim?.(primaryTranscript);
      return;
    }

    // Evaluate all alternatives and pick the transcript that yields the richest parsed items
    let bestTranscript = primaryTranscript;
    let bestItems = voiceItems(primaryTranscript, options.customCategories || []);

    for (let i = 1; i < alternatives.length; i += 1) {
      const altItems = voiceItems(alternatives[i], options.customCategories || []);
      const altMatchedCount = altItems.filter((x) => !x.guessedFallback).length;
      const bestMatchedCount = bestItems.filter((x) => !x.guessedFallback).length;
      if (
        altItems.length > bestItems.length
        || (altItems.length === bestItems.length && altMatchedCount > bestMatchedCount)
      ) {
        bestItems = altItems;
        bestTranscript = alternatives[i];
      }
    }

    options.onResult?.({
      transcript: bestTranscript,
      items: bestItems,
      alternatives
    });
  };

  recognition.onerror = (event) => {
    options.onError?.({
      code: event?.error || 'SPEECH_ERROR',
      message: event?.message || event?.error || 'Speech recognition error'
    });
  };

  recognition.onend = () => {
    options.onEnd?.();
  };

  try {
    recognition.start();
  } catch (err) {
    options.onError?.({
      code: 'START_FAILED',
      message: err?.message || 'Unable to start speech recognition'
    });
  }

  return {
    supported: true,
    recognition,
    stop: () => {
      try {
        recognition.stop();
      } catch (_err) {
        // ignore if already stopped
      }
    }
  };
}
