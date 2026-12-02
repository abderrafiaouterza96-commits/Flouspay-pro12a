/**
 * FlousPay v12.0 — Pure Financial & Accounting Engine
 * Native ES Module (flat root structure), importing from './db.js' and './constants.js'.
 *
 * Covers:
 * 1. Multi-Account & Multi-Currency Ledger (bank, cash, credit_card, savings + internal transfers)
 * 2. Variable Monthly Income + optional automatic salary carry-forward
 * 3. Dual Budget Modes: Smart Split (60/20/20) & Zero-Based Envelopes with monthly rollover
 * 4. Snowball Debt Payoff, Lent tracking, Flexible Recurring Bills (autoFixed), Linked Savings Goals
 * 5. Analytics: Net Worth, Cash Flow, Safe Daily Budget, End-of-Month Forecast, MoM Comparison
 */

import {
  ACCOUNT_TYPES,
  CATEGORY_GROUPS,
  DEFAULT_CATEGORIES,
  DEFAULT_EXCHANGE_RATES,
  DEFAULT_FINANCIAL_SETTINGS,
  TX_TYPES,
  normalizeCategoryKey,
  normalizeGroupKey
} from './constants.js';
import { db, ensureDefaultSeeds } from './db.js';

// ---------------- Date & Math Utilities ----------------

export function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function uid(prefix = '') {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return prefix ? `${prefix}_${ts}_${rand}` : `${ts}_${rand}`;
}

export function todayIso(nowDate = new Date()) {
  const y = nowDate.getFullYear();
  const m = String(nowDate.getMonth() + 1).padStart(2, '0');
  const d = String(nowDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function currentMonthIso(nowDate = new Date()) {
  return todayIso(nowDate).slice(0, 7);
}

export function daysInMonth(ym) {
  const [yStr, mStr] = String(ym || '').split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  if (!y || !m) return 30;
  return new Date(y, m, 0).getDate();
}

export function shiftMonth(ym, deltaMonths) {
  const [yStr, mStr] = String(ym || currentMonthIso()).split('-');
  const y = parseInt(yStr, 10) || new Date().getFullYear();
  const m = parseInt(mStr, 10) || 1;
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function addMonthsToToday(months, baseDate = new Date()) {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth() + months, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function parseIsoDate(iso) {
  const [y, m, d] = String(iso || '').split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function formatDateObj(dateObj) {
  return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}-${String(dateObj.getDate()).padStart(2, '0')}`;
}

function addDaysIso(iso, days) {
  const dt = parseIsoDate(iso);
  if (!dt) return iso;
  dt.setDate(dt.getDate() + days);
  return formatDateObj(dt);
}

function addMonthsClampedIso(iso, months, preferredDay = null) {
  const dt = parseIsoDate(iso);
  if (!dt) return iso;
  const targetYear = dt.getFullYear();
  const targetMonthZeroIdx = dt.getMonth() + months;
  const normalized = new Date(targetYear, targetMonthZeroIdx, 1);
  const maxDay = new Date(normalized.getFullYear(), normalized.getMonth() + 1, 0).getDate();
  const day = Math.min(preferredDay || dt.getDate(), maxDay);
  return `${normalized.getFullYear()}-${String(normalized.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// ---------------- Currency & Category Helpers ----------------

/**
 * Converts an amount from `fromCurrency` to `toCurrency` using `rates` (units of MAD per 1 unit of currency).
 */
export function convertCurrency(amount, fromCurrency = 'MAD', toCurrency = 'MAD', rates = DEFAULT_EXCHANGE_RATES) {
  const val = Number(amount) || 0;
  if (!val || fromCurrency === toCurrency) return round2(val);
  const mergedRates = { ...DEFAULT_EXCHANGE_RATES, ...(rates || {}) };
  const fromRate = Number(mergedRates[fromCurrency]) || 1;
  const toRate = Number(mergedRates[toCurrency]) || 1;
  const inBaseMad = val * fromRate;
  return round2(inBaseMad / toRate);
}

export function getCategoryGroup(catKey, customCategories = []) {
  const normalized = normalizeCategoryKey(catKey);
  const builtIn = DEFAULT_CATEGORIES.find((c) => c.key === normalized);
  if (builtIn) return builtIn.group;
  const custom = (customCategories || []).find((c) => c.key === normalized);
  if (custom) return normalizeGroupKey(custom.grp || custom.group);
  return CATEGORY_GROUPS.NECESSITIES;
}

// ---------------- 1. Multi-Account & Multi-Currency Ledger ----------------

/**
 * Computes the live balance of a single account (in its native currency and converted to `mainCurrency`).
 * Internal transfers credit target account and debit source account without counting toward income/expenses.
 */
export function computeAccountBalance(account, transactions = [], rates = DEFAULT_EXCHANGE_RATES, mainCurrency = 'MAD', upToDate = null) {
  if (!account) return { balance: 0, balanceInMain: 0 };
  const accCur = account.currency || mainCurrency || 'MAD';
  let balance = Number(account.initialBalance) || 0;

  for (const tx of transactions) {
    if (!tx) continue;
    if (upToDate && tx.date > upToDate) continue;

    const txCur = tx.currency || accCur;
    const rawAmt = Number(tx.amount) || 0;

    if (tx.type === TX_TYPES.INCOME && tx.accountId === account.id) {
      balance += convertCurrency(rawAmt, txCur, accCur, rates);
    } else if (tx.type === TX_TYPES.EXPENSE && tx.accountId === account.id) {
      balance -= convertCurrency(rawAmt, txCur, accCur, rates);
    } else if (tx.type === TX_TYPES.TRANSFER) {
      if (tx.accountId === account.id) {
        balance -= convertCurrency(rawAmt, txCur, accCur, rates);
      }
      if (tx.toAccountId === account.id) {
        const credited = tx.targetAmount != null
          ? Number(tx.targetAmount) || 0
          : convertCurrency(rawAmt, txCur, accCur, rates);
        balance += credited;
      }
    }
  }

  const rounded = round2(balance);
  return {
    balance: rounded,
    balanceInMain: convertCurrency(rounded, accCur, mainCurrency, rates)
  };
}

export function computeAllAccountBalances(accounts = [], transactions = [], settings = DEFAULT_FINANCIAL_SETTINGS, upToDate = null) {
  const mainCur = settings.currency || settings.cur || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const byId = {};

  const enriched = accounts.map((acc) => {
    const res = computeAccountBalance(acc, transactions, rates, mainCur, upToDate);
    const entry = { ...acc, ...res };
    byId[acc.id] = entry;
    return entry;
  });

  return { accounts: enriched, byId };
}

export async function getSettings() {
  await ensureDefaultSeeds();
  const rec = await db.meta.get('settings');
  const val = rec?.value || {};
  return {
    income: Number(val.income) || 0,
    incomeByMonth: val.incomeByMonth || {},
    currency: val.currency || val.cur || 'MAD',
    budgetMode: val.budgetMode === 'envelopes' ? 'envelopes' : 'split',
    split: Array.isArray(val.split) && val.split.length === 3 ? val.split : [60, 20, 20],
    payday: Math.min(31, Math.max(1, parseInt(val.payday ?? val.pd, 10) || 1)),
    debtMonthlyPay: Math.max(0, Number(val.debtMonthlyPay ?? val.pay) || 0),
    snowball: Boolean(val.snowball ?? val.snow),
    lastAccountId: val.lastAccountId || 'acc_cash',
    caps: val.caps || {},
    exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...(val.exchangeRates || {}) },
    applied: val.applied || {},
    customCategories: val.customCategories || [],
    quickButtons: val.quickButtons || [],
    autoCarryForwardIncome: val.autoCarryForwardIncome !== false
  };
}

export async function updateSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await db.meta.put({
    key: 'settings',
    value: next,
    updatedAt: Date.now()
  });
  return next;
}

export async function createAccount({ name, type = ACCOUNT_TYPES.BANK, currency = 'MAD', initialBalance = 0, isDefault = false }) {
  const acc = {
    id: uid('acc'),
    name: String(name || 'Account').trim().slice(0, 60),
    type,
    currency: String(currency || 'MAD').toUpperCase().slice(0, 6),
    initialBalance: round2(initialBalance),
    isDefault: Boolean(isDefault),
    archived: false,
    updatedAt: Date.now()
  };
  await db.accounts.put(acc);
  return acc;
}

export async function recordTransaction({
  type = TX_TYPES.EXPENSE,
  amount,
  currency,
  category = 'التقدية',
  date = todayIso(),
  note = '',
  accountId = 'acc_cash',
  toAccountId = null,
  targetAmount = null,
  envelopeId = null,
  fromFixed = false,
  autoDeducted = false,
  fixedId = null,
  splitOther = null,
  splitPerson = null,
  receiptImg = null,
  carryForward = false
}) {
  const cleanAmt = round2(Math.max(0, Number(amount) || 0));
  if (cleanAmt <= 0) throw new Error('Transaction amount must be positive.');

  const settings = await getSettings();
  const acc = await db.accounts.get(accountId);
  const txCurrency = currency || acc?.currency || settings.currency;
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date)) ? date : todayIso();
  const month = cleanDate.slice(0, 7);

  let userAmount = cleanAmt;
  let otherShare = splitOther != null ? round2(splitOther) : null;

  // Support 50/50 split when splitPerson is provided on a new expense
  if (type === TX_TYPES.EXPENSE && splitPerson && String(splitPerson).trim()) {
    userAmount = round2(cleanAmt / 2);
    otherShare = round2(cleanAmt - userAmount);
  }

  let resolvedTargetAmt = targetAmount;
  if (type === TX_TYPES.TRANSFER && toAccountId && resolvedTargetAmt == null) {
    const destAcc = await db.accounts.get(toAccountId);
    const destCur = destAcc?.currency || txCurrency;
    resolvedTargetAmt = convertCurrency(userAmount, txCurrency, destCur, settings.exchangeRates);
  }

  const txRecord = {
    id: uid('tx'),
    type,
    amount: userAmount,
    currency: txCurrency,
    category: type === TX_TYPES.TRANSFER ? 'transfer' : (type === TX_TYPES.INCOME ? (category || 'income') : normalizeCategoryKey(category)),
    date: cleanDate,
    month,
    note: String(note || '').trim().slice(0, 500),
    accountId,
    toAccountId: type === TX_TYPES.TRANSFER ? toAccountId : null,
    targetAmount: type === TX_TYPES.TRANSFER ? round2(resolvedTargetAmt ?? userAmount) : null,
    envelopeId,
    fromFixed: Boolean(fromFixed),
    autoDeducted: Boolean(autoDeducted),
    fixedId,
    splitOther: otherShare,
    receiptImg,
    carryForward: Boolean(carryForward),
    updatedAt: Date.now()
  };

  await db.transaction('rw', [db.transactions, db.lent, db.meta], async () => {
    await db.transactions.put(txRecord);

    if (type === TX_TYPES.EXPENSE && splitPerson && String(splitPerson).trim() && otherShare > 0) {
      await db.lent.put({
        id: uid('lnt'),
        name: String(splitPerson).trim().slice(0, 120),
        total: otherShare,
        paid: 0,
        note: txRecord.note,
        due: '',
        isPaidOff: false,
        updatedAt: Date.now()
      });
    }

    if (accountId && type !== TX_TYPES.TRANSFER) {
      const curSettings = await getSettings();
      if (curSettings.lastAccountId !== accountId) {
        await db.meta.put({
          key: 'settings',
          value: { ...curSettings, lastAccountId: accountId },
          updatedAt: Date.now()
        });
      }
    }
  });

  return txRecord;
}

export async function recordTransfer({ fromAccountId, toAccountId, amount, date = todayIso(), note = 'Transfer' }) {
  if (!fromAccountId || !toAccountId || fromAccountId === toAccountId) {
    throw new Error('Source and destination accounts must be distinct.');
  }
  return recordTransaction({
    type: TX_TYPES.TRANSFER,
    amount,
    date,
    note,
    accountId: fromAccountId,
    toAccountId
  });
}

// ---------------- 2. Variable Monthly Income ----------------

/**
 * Computes effective monthly income for `month`:
 * 1) Real `income` transactions in `month` (converted to main currency).
 * 2) Explicit per-month override in `settings.incomeByMonth[month]` if no income tx exists.
 * 3) Optional carry-forward from most recent prior month salary (`carryForward: true`) or legacy `settings.income`.
 */
export function getMonthlyIncome(month, transactions = [], settings = DEFAULT_FINANCIAL_SETTINGS, carryForwardEnabled = true) {
  const mainCur = settings.currency || settings.cur || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;

  const monthIncomeTxs = transactions.filter((t) => t && t.type === TX_TYPES.INCOME && (t.month || t.date?.slice(0, 7)) === month);
  const fromTransactions = round2(
    monthIncomeTxs.reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0)
  );

  if (fromTransactions > 0) {
    return {
      total: fromTransactions,
      fromTransactions,
      carriedForwardAmount: 0,
      isCarriedForward: false
    };
  }

  const explicitMonthIncome = Number(settings.incomeByMonth?.[month]);
  if (Number.isFinite(explicitMonthIncome) && explicitMonthIncome > 0) {
    return {
      total: round2(explicitMonthIncome),
      fromTransactions: 0,
      carriedForwardAmount: round2(explicitMonthIncome),
      isCarriedForward: false
    };
  }

  if (carryForwardEnabled) {
    const priorFixedSalaries = transactions
      .filter((t) => t && t.type === TX_TYPES.INCOME && t.carryForward && (t.month || t.date?.slice(0, 7)) < month)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));

    if (priorFixedSalaries.length > 0) {
      const latestMonth = priorFixedSalaries[0].month || priorFixedSalaries[0].date.slice(0, 7);
      const salarySum = round2(
        priorFixedSalaries
          .filter((t) => (t.month || t.date.slice(0, 7)) === latestMonth)
          .reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0)
      );
      if (salarySum > 0) {
        return {
          total: salarySum,
          fromTransactions: 0,
          carriedForwardAmount: salarySum,
          isCarriedForward: true
        };
      }
    }

    const legacyIncome = Number(settings.income) || 0;
    if (legacyIncome > 0) {
      return {
        total: round2(legacyIncome),
        fromTransactions: 0,
        carriedForwardAmount: round2(legacyIncome),
        isCarriedForward: true
      };
    }
  }

  return { total: 0, fromTransactions: 0, carriedForwardAmount: 0, isCarriedForward: false };
}

export async function recordIncome({ amount, accountId = 'acc_bank', date = todayIso(), note = 'Salary', category = 'salary', currency, carryForward = true }) {
  return recordTransaction({
    type: TX_TYPES.INCOME,
    amount,
    currency,
    category,
    date,
    note,
    accountId,
    carryForward
  });
}

/**
 * Automatically clones recurring (`carryForward: true`) salary transactions from the latest prior month
 * into `targetMonth` if `targetMonth` has no carry-forward salary yet (idempotent).
 */
export async function applyMonthlySalaryCarryForward(targetMonth = currentMonthIso()) {
  const settings = await getSettings();
  if (!settings.autoCarryForwardIncome) return [];

  const allTxs = await db.transactions.toArray();
  const alreadyHasTargetIncome = allTxs.some(
    (t) => t.type === TX_TYPES.INCOME && (t.month || t.date?.slice(0, 7)) === targetMonth
  );
  if (alreadyHasTargetIncome) return [];

  const priorSalaries = allTxs
    .filter((t) => t.type === TX_TYPES.INCOME && t.carryForward && (t.month || t.date?.slice(0, 7)) < targetMonth)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  if (priorSalaries.length === 0) return [];

  const sourceMonth = priorSalaries[0].month || priorSalaries[0].date.slice(0, 7);
  const toClone = priorSalaries.filter((t) => (t.month || t.date.slice(0, 7)) === sourceMonth);
  const dim = daysInMonth(targetMonth);
  const created = [];

  for (const sal of toClone) {
    const origDay = parseInt(String(sal.date).slice(8, 10), 10) || settings.payday || 1;
    const clampedDay = Math.min(origDay, dim);
    const txDate = `${targetMonth}-${String(clampedDay).padStart(2, '0')}`;
    const inserted = await recordTransaction({
      type: TX_TYPES.INCOME,
      amount: sal.amount,
      currency: sal.currency,
      category: sal.category || 'salary',
      date: txDate,
      note: sal.note || 'Salary',
      accountId: sal.accountId,
      carryForward: true
    });
    created.push(inserted);
  }

  return created;
}

// ---------------- 3. Dual Budget Modes: Smart Split & Zero-Based Envelopes ----------------

export function computeSmartSplitSummary(monthIncome, expensesInMonth, settings, customCategories = []) {
  const [rNec, rSav, rPer] = settings.split || [60, 20, 20];
  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;

  let necSpent = 0;
  let savSpent = 0;
  let perSpent = 0;
  const byCategory = {};

  for (const tx of expensesInMonth) {
    const amt = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
    const cat = normalizeCategoryKey(tx.category);
    byCategory[cat] = round2((byCategory[cat] || 0) + amt);
    const grp = getCategoryGroup(cat, customCategories);
    if (grp === CATEGORY_GROUPS.NECESSITIES) necSpent += amt;
    else if (grp === CATEGORY_GROUPS.DEBTS_SAVINGS) savSpent += amt;
    else perSpent += amt;
  }

  return {
    ratios: { necessities: rNec, debts_savings: rSav, personal: rPer },
    spent: {
      necessities: round2(necSpent),
      debts_savings: round2(savSpent),
      personal: round2(perSpent)
    },
    quotas: {
      necessities: round2(monthIncome * (rNec / 100)),
      debts_savings: round2(monthIncome * (rSav / 100)),
      personal: round2(monthIncome * (rPer / 100))
    },
    byCategory
  };
}

export function computeEnvelopesForMonth(month, envelopes = [], transactions = [], settings = DEFAULT_FINANCIAL_SETTINGS, customCategories = []) {
  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const monthEnvelopes = envelopes.filter((e) => e.month === month);
  const monthExpenses = transactions.filter((t) => t.type === TX_TYPES.EXPENSE && (t.month || t.date?.slice(0, 7)) === month);

  const spentByCat = {};
  for (const tx of monthExpenses) {
    const cat = normalizeCategoryKey(tx.category);
    const amt = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
    spentByCat[cat] = round2((spentByCat[cat] || 0) + amt);
  }

  let totalAllocated = 0;
  let totalRollover = 0;
  let totalSpent = 0;

  const items = monthEnvelopes.map((env) => {
    const cat = normalizeCategoryKey(env.category);
    const allocated = round2(Number(env.allocated) || 0);
    const rollover = round2(Number(env.rollover) || 0);
    const available = round2(allocated + rollover);
    const spent = spentByCat[cat] || 0;
    const remaining = round2(available - spent);

    totalAllocated += allocated;
    totalRollover += rollover;
    totalSpent += spent;

    return {
      ...env,
      category: cat,
      group: getCategoryGroup(cat, customCategories),
      allocated,
      rollover,
      available,
      spent,
      remaining
    };
  });

  return {
    month,
    items,
    totalAllocated: round2(totalAllocated),
    totalRollover: round2(totalRollover),
    totalAvailable: round2(totalAllocated + totalRollover),
    totalSpent: round2(totalSpent),
    totalRemaining: round2(totalAllocated + totalRollover - totalSpent)
  };
}

export async function upsertEnvelope({ category, month = currentMonthIso(), allocated, rollover = 0 }) {
  const cleanCat = normalizeCategoryKey(category);
  const settings = await getSettings();
  const group = getCategoryGroup(cleanCat, settings.customCategories);
  const id = `env_${month}_${cleanCat}`;
  const existing = await db.envelopes.get(id);

  const record = {
    id,
    category: cleanCat,
    group,
    month,
    allocated: round2(Math.max(0, Number(allocated) || 0)),
    rollover: existing ? (Number(existing.rollover) || 0) : round2(rollover),
    updatedAt: Date.now()
  };

  await db.envelopes.put(record);
  return record;
}

/**
 * Rolls over unused balances (surpluses) AND deficits from `fromMonth` into `toMonth`.
 */
export async function rolloverEnvelopes(fromMonth, toMonth = shiftMonth(fromMonth, 1)) {
  const [envelopes, transactions, settings] = await Promise.all([
    db.envelopes.toArray(),
    db.transactions.toArray(),
    getSettings()
  ]);

  const summary = computeEnvelopesForMonth(fromMonth, envelopes, transactions, settings, settings.customCategories);
  const now = Date.now();
  const updated = [];

  await db.transaction('rw', [db.envelopes], async () => {
    for (const item of summary.items) {
      const targetId = `env_${toMonth}_${item.category}`;
      const existingNext = await db.envelopes.get(targetId);
      const nextEnv = {
        id: targetId,
        category: item.category,
        group: item.group,
        month: toMonth,
        allocated: existingNext ? Number(existingNext.allocated) || 0 : item.allocated,
        rollover: item.remaining, // carries positive surplus OR negative deficit
        updatedAt: now
      };
      await db.envelopes.put(nextEnv);
      updated.push(nextEnv);
    }
  });

  return updated;
}

/**
 * Moves budget allocation from one envelope to another within the same month (Zero-Based Budgeting).
 */
export async function transferBetweenEnvelopes({ fromCategory, toCategory, month = currentMonthIso(), amount }) {
  const cleanAmt = round2(Number(amount) || 0);
  if (cleanAmt <= 0) throw new Error('Transfer amount must be positive.');

  const srcCat = normalizeCategoryKey(fromCategory);
  const dstCat = normalizeCategoryKey(toCategory);
  if (srcCat === dstCat) throw new Error('Source and target envelopes must be different.');

  const settings = await getSettings();
  const srcId = `env_${month}_${srcCat}`;
  const dstId = `env_${month}_${dstCat}`;
  const now = Date.now();

  await db.transaction('rw', [db.envelopes], async () => {
    const srcEnv = (await db.envelopes.get(srcId)) || {
      id: srcId,
      category: srcCat,
      group: getCategoryGroup(srcCat, settings.customCategories),
      month,
      allocated: 0,
      rollover: 0
    };
    const dstEnv = (await db.envelopes.get(dstId)) || {
      id: dstId,
      category: dstCat,
      group: getCategoryGroup(dstCat, settings.customCategories),
      month,
      allocated: 0,
      rollover: 0
    };

    const nextSrcAllocated = round2((Number(srcEnv.allocated) || 0) - cleanAmt);
    const nextDstAllocated = round2((Number(dstEnv.allocated) || 0) + cleanAmt);

    await db.envelopes.put({ ...srcEnv, allocated: nextSrcAllocated, updatedAt: now });
    await db.envelopes.put({ ...dstEnv, allocated: nextDstAllocated, updatedAt: now });
  });
}

// ---------------- 4. Debts (Snowball), Lent, Fixed Bills (autoFixed) & Goals ----------------

/**
 * Simulates Snowball payoff (smallest remaining balance first, cascading freed monthly payments).
 */
export function computeSnowballPlan(debts = [], monthlyBudget = 0, baseDate = new Date()) {
  const budget = Number(monthlyBudget) || 0;
  const active = debts
    .map((d) => ({
      ...d,
      remaining: round2(Math.max(0, (Number(d.total) || 0) - (Number(d.paid) || 0)))
    }))
    .filter((d) => d.remaining > 0.001)
    .sort((a, b) => a.remaining - b.remaining);

  if (active.length === 0 || budget <= 0) {
    return { items: [], totalRemaining: round2(active.reduce((s, d) => s + d.remaining, 0)), totalMonths: 0, debtFreeMonthIso: null };
  }

  let cumulativeRemaining = 0;
  const items = active.map((debt, idx) => {
    cumulativeRemaining += debt.remaining;
    const monthsToPayoff = Math.max(1, Math.ceil(cumulativeRemaining / budget));
    return {
      order: idx + 1,
      debt,
      monthsToPayoff,
      payoffMonthIso: addMonthsToToday(monthsToPayoff, baseDate)
    };
  });

  const last = items[items.length - 1];
  return {
    items,
    totalRemaining: round2(cumulativeRemaining),
    totalMonths: last.monthsToPayoff,
    debtFreeMonthIso: last.payoffMonthIso
  };
}

export function getDebtFreeDate(debts = [], monthlyBudget = 0, baseDate = new Date()) {
  const plan = computeSnowballPlan(debts, monthlyBudget, baseDate);
  if (!plan.debtFreeMonthIso) return null;
  return {
    months: plan.totalMonths,
    monthIso: plan.debtFreeMonthIso,
    totalRemaining: plan.totalRemaining
  };
}

export function computeDueAlertDebts(debts = [], refDate = todayIso()) {
  const todayDt = parseIsoDate(refDate);
  if (!todayDt) return [];
  const alerts = [];

  for (const d of debts) {
    const rem = round2(Math.max(0, (Number(d.total) || 0) - (Number(d.paid) || 0)));
    if (rem <= 0.001 || !d.due || !/^\d{4}-\d{2}-\d{2}$/.test(d.due)) continue;
    const dueDt = parseIsoDate(d.due);
    if (!dueDt) continue;
    const diffDays = Math.round((dueDt.getTime() - todayDt.getTime()) / 86_400_000);
    if (diffDays <= 3) {
      alerts.push({ debt: d, remaining: rem, daysUntilDue: diffDays });
    }
  }
  return alerts.sort((a, b) => a.daysUntilDue - b.daysUntilDue);
}

/**
 * Records a payment toward a debt ('debts') or a repayment received for money lent ('lent').
 * Paying a debt creates an expense transaction ('تسديد ديون') and triggers `paidOffNow: true` when settled.
 */
export async function recordDebtPayment({ isLent = false, id, amount, accountId = null, date = todayIso() }) {
  const cleanPay = round2(Number(amount) || 0);
  if (cleanPay <= 0) throw new Error('Payment amount must be positive.');

  const table = isLent ? db.lent : db.debts;
  const item = await table.get(id);
  if (!item) throw new Error('Debt/Lent record not found.');

  const remaining = Math.max(0, (Number(item.total) || 0) - (Number(item.paid) || 0));
  const applied = round2(Math.min(cleanPay, remaining));
  if (applied <= 0) return { item, applied: 0, paidOffNow: false };

  const newPaid = round2((Number(item.paid) || 0) + applied);
  const paidOffNow = (Number(item.total) || 0) > 0 && (Number(item.total) - newPaid) <= 0.001;
  const updatedItem = {
    ...item,
    paid: newPaid,
    isPaidOff: paidOffNow,
    updatedAt: Date.now()
  };

  await table.put(updatedItem);

  const settings = await getSettings();
  const targetAccountId = accountId || settings.lastAccountId || 'acc_cash';

  if (!isLent) {
    await recordTransaction({
      type: TX_TYPES.EXPENSE,
      amount: applied,
      category: 'تسديد ديون',
      date,
      note: item.name,
      accountId: targetAccountId
    });
  } else if (accountId) {
    // Optional explicit account credit when receiving lent money back
    await recordTransaction({
      type: TX_TYPES.INCOME,
      amount: applied,
      category: 'lent_repayment',
      date,
      note: item.name,
      accountId,
      carryForward: false
    });
  }

  return { item: updatedItem, applied, paidOffNow };
}

function getNextOccurrenceDate(prevIso, recurrence, preferredDay = 1) {
  switch (recurrence) {
    case 'weekly':
      return addDaysIso(prevIso, 7);
    case 'quarterly':
      return addMonthsClampedIso(prevIso, 3, preferredDay);
    case 'yearly':
      return addMonthsClampedIso(prevIso, 12, preferredDay);
    case 'monthly':
    default:
      return addMonthsClampedIso(prevIso, 1, preferredDay);
  }
}

function resolveInitialBillAnchor(bill, referenceDate) {
  if (bill.lastAppliedDate && /^\d{4}-\d{2}-\d{2}$/.test(bill.lastAppliedDate)) {
    return getNextOccurrenceDate(bill.lastAppliedDate, bill.recurrence || 'monthly', bill.day || 1);
  }
  if (bill.lastMonth && /^\d{4}-\d{2}$/.test(bill.lastMonth)) {
    const dim = daysInMonth(bill.lastMonth);
    const d = Math.min(Math.max(1, bill.day || 1), dim);
    const lastIso = `${bill.lastMonth}-${String(d).padStart(2, '0')}`;
    return getNextOccurrenceDate(lastIso, bill.recurrence || 'monthly', bill.day || 1);
  }
  if (bill.startDate && /^\d{4}-\d{2}-\d{2}$/.test(bill.startDate)) {
    return bill.startDate;
  }
  const refMonth = referenceDate.slice(0, 7);
  const dim = daysInMonth(refMonth);
  if ((bill.day || 0) > 0) {
    return `${refMonth}-${String(Math.min(bill.day, dim)).padStart(2, '0')}`;
  }
  return null;
}

/**
 * Smart catch-up recurring bill deduction supporting weekly, monthly, quarterly, and yearly schedules.
 * Automatically catches up missed occurrences up to `referenceDate` without duplicating already deducted dates.
 */
export async function autoFixed(referenceDate = todayIso()) {
  const [bills, settings, existingTxs] = await Promise.all([
    db.fixed.toArray(),
    getSettings(),
    db.transactions.toArray()
  ]);

  const existingFixedSignatures = new Set(
    existingTxs
      .filter((t) => t.fromFixed && t.fixedId)
      .map((t) => `${t.fixedId}|${t.date}`)
  );

  const created = [];
  const now = Date.now();

  for (const bill of bills) {
    const recurrence = bill.recurrence || 'monthly';
    if (recurrence === 'monthly' && (!bill.day || bill.day <= 0) && !bill.startDate) {
      continue; // Manual-only fixed bill with day = 0
    }

    let nextDue = resolveInitialBillAnchor(bill, referenceDate);
    if (!nextDue) continue;

    let latestApplied = bill.lastAppliedDate || '';
    let latestMonth = bill.lastMonth || '';
    let guard = 0;

    while (nextDue <= referenceDate && guard < 24) {
      guard += 1;
      const sig = `${bill.id}|${nextDue}`;
      if (!existingFixedSignatures.has(sig)) {
        const tx = await recordTransaction({
          type: TX_TYPES.EXPENSE,
          amount: bill.amount,
          currency: bill.currency || settings.currency,
          category: normalizeCategoryKey(bill.category || bill.cat || 'فواتير وتعبئة'),
          date: nextDue,
          note: bill.name,
          accountId: bill.accountId || 'acc_bank',
          fromFixed: true,
          autoDeducted: true,
          fixedId: bill.id
        });
        created.push(tx);
        existingFixedSignatures.add(sig);
      }

      latestApplied = nextDue;
      latestMonth = nextDue.slice(0, 7);
      nextDue = getNextOccurrenceDate(nextDue, recurrence, bill.day || 1);
    }

    if (latestApplied && latestApplied !== bill.lastAppliedDate) {
      await db.fixed.put({
        ...bill,
        lastAppliedDate: latestApplied,
        lastMonth: latestMonth,
        updatedAt: now
      });
    }
  }

  return created;
}

export async function deductFixedForMonth(month = currentMonthIso()) {
  const [bills, settings] = await Promise.all([db.fixed.toArray(), getSettings()]);
  const dim = daysInMonth(month);
  const created = [];
  const now = Date.now();

  for (const bill of bills) {
    if (bill.lastMonth === month) continue;
    const day = bill.day > 0 ? Math.min(bill.day, dim) : 1;
    const txDate = `${month}-${String(day).padStart(2, '0')}`;
    const tx = await recordTransaction({
      type: TX_TYPES.EXPENSE,
      amount: bill.amount,
      currency: bill.currency || settings.currency,
      category: normalizeCategoryKey(bill.category || bill.cat || 'فواتير وتعبئة'),
      date: txDate,
      note: bill.name,
      accountId: bill.accountId || 'acc_bank',
      fromFixed: true,
      autoDeducted: false,
      fixedId: bill.id
    });
    created.push(tx);
    await db.fixed.put({
      ...bill,
      lastAppliedDate: txDate,
      lastMonth: month,
      updatedAt: now
    });
  }

  if (created.length > 0) {
    const nextApplied = { ...(settings.applied || {}), [month]: true };
    await updateSettings({ applied: nextApplied });
  }
  return created;
}

/**
 * Deposits funds into a Savings Goal.
 * If the goal is linked to a dedicated savings account and `fromAccountId` differs, records an internal transfer;
 * otherwise records a savings expense ('ادخار') from the chosen account.
 */
export async function depositToGoal({ goalId, amount, fromAccountId = null, date = todayIso() }) {
  const cleanAmt = round2(Number(amount) || 0);
  if (cleanAmt <= 0) throw new Error('Deposit amount must be positive.');

  const goal = await db.goals.get(goalId);
  if (!goal) throw new Error('Savings goal not found.');

  const settings = await getSettings();
  const sourceAccId = fromAccountId || settings.lastAccountId || 'acc_cash';

  const updatedGoal = {
    ...goal,
    saved: round2((Number(goal.saved) || 0) + cleanAmt),
    updatedAt: Date.now()
  };
  await db.goals.put(updatedGoal);

  let tx;
  if (goal.accountId && goal.accountId !== sourceAccId) {
    tx = await recordTransfer({
      fromAccountId: sourceAccId,
      toAccountId: goal.accountId,
      amount: cleanAmt,
      date,
      note: goal.name
    });
  } else {
    tx = await recordTransaction({
      type: TX_TYPES.EXPENSE,
      amount: cleanAmt,
      category: 'ادخار',
      date,
      note: goal.name,
      accountId: sourceAccId
    });
  }

  return { goal: updatedGoal, transaction: tx, goalReached: updatedGoal.saved >= updatedGoal.target };
}

// ---------------- 5. Analytics Helpers ----------------

/**
 * Net Worth = Total Assets (positive account balances) + Lent - Debts (debts + credit card liabilities).
 */
export function computeNetWorth(accounts = [], transactions = [], debts = [], lent = [], settings = DEFAULT_FINANCIAL_SETTINGS) {
  const { accounts: enriched } = computeAllAccountBalances(accounts, transactions, settings);

  let totalAssets = 0;
  let cardLiabilities = 0;

  for (const acc of enriched) {
    if (acc.balanceInMain >= 0) {
      totalAssets += acc.balanceInMain;
    } else {
      cardLiabilities += Math.abs(acc.balanceInMain);
    }
  }

  const totalLent = lent.reduce(
    (sum, item) => sum + Math.max(0, (Number(item.total) || 0) - (Number(item.paid) || 0)),
    0
  );
  const totalUnpaidDebts = debts.reduce(
    (sum, item) => sum + Math.max(0, (Number(item.total) || 0) - (Number(item.paid) || 0)),
    0
  );

  const totalLiabilities = round2(totalUnpaidDebts + cardLiabilities);
  const netWorth = round2(totalAssets + totalLent - totalLiabilities);

  return {
    totalAssets: round2(totalAssets),
    totalLent: round2(totalLent),
    totalDebts: round2(totalUnpaidDebts),
    cardLiabilities: round2(cardLiabilities),
    totalLiabilities,
    netWorth,
    accounts: enriched
  };
}

export function computeCashFlow(month, transactions = [], settings = DEFAULT_FINANCIAL_SETTINGS) {
  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const incomeInfo = getMonthlyIncome(month, transactions, settings, settings.autoCarryForwardIncome !== false);

  const monthTxs = transactions.filter((t) => (t.month || t.date?.slice(0, 7)) === month);

  const outflow = round2(
    monthTxs
      .filter((t) => t.type === TX_TYPES.EXPENSE)
      .reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0)
  );

  const transferVolume = round2(
    monthTxs
      .filter((t) => t.type === TX_TYPES.TRANSFER)
      .reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0)
  );

  const inflow = incomeInfo.total;
  const netCashFlow = round2(inflow - outflow);
  const savingsRatePct = inflow > 0 ? round2((netCashFlow / inflow) * 100) : 0;

  return {
    month,
    inflow,
    outflow,
    netCashFlow,
    savingsRatePct,
    transferVolume,
    incomeDetails: incomeInfo
  };
}

export function computeSafeDailyBudget(month, monthIncome, totalSpent, transactions = [], settings = DEFAULT_FINANCIAL_SETTINGS, nowDate = new Date()) {
  const curMonth = currentMonthIso(nowDate);
  const today = todayIso(nowDate);
  const todayDay = nowDate.getDate();
  const dim = daysInMonth(month);

  if (month < curMonth) return { safeDailyBudget: null, remainingDaysInCycle: 0 };
  if (month > curMonth) {
    const rem = Math.max(0, monthIncome);
    return { safeDailyBudget: round2(rem / dim), remainingDaysInCycle: dim };
  }

  const pd = Math.min(31, Math.max(1, parseInt(settings.payday, 10) || 1));
  if (pd <= 1) {
    const remDays = Math.max(1, dim - todayDay + 1);
    const remaining = Math.max(0, monthIncome - totalSpent);
    return { safeDailyBudget: round2(remaining / remDays), remainingDaysInCycle: remDays };
  }

  const startDt = new Date(nowDate.getFullYear(), nowDate.getMonth(), 1);
  if (todayDay < pd) startDt.setMonth(startDt.getMonth() - 1);
  const startDim = new Date(startDt.getFullYear(), startDt.getMonth() + 1, 0).getDate();
  startDt.setDate(Math.min(pd, startDim));

  const nextDt = new Date(startDt.getFullYear(), startDt.getMonth() + 1, 1);
  const nextDim = new Date(nextDt.getFullYear(), nextDt.getMonth() + 1, 0).getDate();
  nextDt.setDate(Math.min(pd, nextDim));

  const startIso = formatDateObj(startDt);
  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;

  const cycleSpent = transactions
    .filter((t) => t.type === TX_TYPES.EXPENSE && t.date >= startIso && t.date <= today)
    .reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0);

  const cycleRemaining = Math.max(0, monthIncome - cycleSpent);
  const todayMidnight = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const diffDays = Math.max(1, Math.round((nextDt.getTime() - todayMidnight.getTime()) / 86_400_000));

  return {
    safeDailyBudget: round2(cycleRemaining / diffDays),
    remainingDaysInCycle: diffDays
  };
}

export function computeEndOfMonthForecast(month, totalSpent, transactions = [], fixedBills = [], settings = DEFAULT_FINANCIAL_SETTINGS, nowDate = new Date()) {
  const curMonth = currentMonthIso(nowDate);
  if (month !== curMonth) return null;

  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const dim = daysInMonth(month);
  const todayDay = nowDate.getDate();
  const elapsedDays = Math.max(1, todayDay);
  const remMonthDays = Math.max(0, dim - todayDay);

  const varSpent = transactions
    .filter((t) => t.type === TX_TYPES.EXPENSE && !t.fromFixed && (t.month || t.date?.slice(0, 7)) === month)
    .reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0);

  const varDailyAvg = varSpent / elapsedDays;

  const unappliedMonthlyFixed = fixedBills
    .filter((f) => (f.recurrence || 'monthly') === 'monthly' && f.lastMonth !== month)
    .reduce((sum, f) => sum + convertCurrency(f.amount, f.currency || mainCur, mainCur, rates), 0);

  return round2(totalSpent + (varDailyAvg * remMonthDays) + unappliedMonthlyFixed);
}

export function computeMonthOverMonthComparison(month, totalSpent, transactions = [], settings = DEFAULT_FINANCIAL_SETTINGS, nowDate = new Date()) {
  const curMonth = currentMonthIso(nowDate);
  const prevMonth = shiftMonth(month, -1);
  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;

  const prevExpenses = transactions.filter(
    (t) => t.type === TX_TYPES.EXPENSE && (t.month || t.date?.slice(0, 7)) === prevMonth
  );

  let prevComparable = 0;
  if (month === curMonth) {
    const cutoffDay = Math.min(nowDate.getDate(), daysInMonth(prevMonth));
    const cutoffDate = `${prevMonth}-${String(cutoffDay).padStart(2, '0')}`;
    prevComparable = prevExpenses
      .filter((t) => t.date <= cutoffDate)
      .reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0);
  } else {
    prevComparable = prevExpenses
      .reduce((sum, t) => sum + convertCurrency(t.amount, t.currency || mainCur, mainCur, rates), 0);
  }

  prevComparable = round2(prevComparable);
  const pctChange = prevComparable > 0 ? round2(((totalSpent - prevComparable) / prevComparable) * 100) : null;

  return { prevMonth, prevComparableSpent: prevComparable, pctChange };
}

/**
 * Computes a comprehensive monthly dashboard summary combining Ledger, Dual Budget, Cash Flow, Forecast, and Stats.
 */
export function computeMonthSummary(month, { accounts = [], transactions = [], envelopes = [], debts = [], lent = [], fixed = [], settings = DEFAULT_FINANCIAL_SETTINGS }, nowDate = new Date()) {
  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const customCats = settings.customCategories || [];

  const cashFlow = computeCashFlow(month, transactions, settings);
  const monthIncome = cashFlow.inflow;
  const totalSpent = cashFlow.outflow;
  const remaining = round2(monthIncome - totalSpent);

  const monthExpenses = transactions.filter(
    (t) => t.type === TX_TYPES.EXPENSE && (t.month || t.date?.slice(0, 7)) === month
  );

  const smartSplit = computeSmartSplitSummary(monthIncome, monthExpenses, settings, customCats);
  const envelopeSummary = computeEnvelopesForMonth(month, envelopes, transactions, settings, customCats);
  const netWorth = computeNetWorth(accounts, transactions, debts, lent, settings);
  const daily = computeSafeDailyBudget(month, monthIncome, totalSpent, transactions, settings, nowDate);
  const forecastEndOfMonth = computeEndOfMonthForecast(month, totalSpent, transactions, fixed, settings, nowDate);
  const momComparison = computeMonthOverMonthComparison(month, totalSpent, transactions, settings, nowDate);

  const curMonth = currentMonthIso(nowDate);
  const dim = daysInMonth(month);
  const elapsedDays = month === curMonth ? Math.max(1, nowDate.getDate()) : (month < curMonth ? dim : 0);
  const dailyAverage = elapsedDays > 0 ? round2(totalSpent / elapsedDays) : 0;

  let largestExpense = null;
  const byWeekday = {};
  for (const tx of monthExpenses) {
    const amtMain = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
    if (!largestExpense || amtMain > largestExpense.amountInMain) {
      largestExpense = { ...tx, amountInMain: amtMain };
    }
    const dt = parseIsoDate(tx.date);
    if (dt) {
      const dow = dt.getDay(); // 0 (Sun) .. 6 (Sat)
      byWeekday[dow] = (byWeekday[dow] || 0) + amtMain;
    }
  }

  let topSpendingWeekday = null;
  let topVal = -1;
  for (const [dow, val] of Object.entries(byWeekday)) {
    if (val > topVal) {
      topVal = val;
      topSpendingWeekday = Number(dow);
    }
  }

  return {
    month,
    currency: mainCur,
    budgetMode: settings.budgetMode || 'split',
    income: monthIncome,
    totalSpent,
    remaining,
    cashFlow,
    smartSplit,
    envelopes: envelopeSummary,
    netWorth,
    safeDailyBudget: daily.safeDailyBudget,
    remainingDaysInCycle: daily.remainingDaysInCycle,
    forecastEndOfMonth,
    momComparison,
    dailyAverage,
    largestExpense,
    topSpendingWeekday,
    dueAlerts: computeDueAlertDebts(debts, todayIso(nowDate)),
    snowballPlan: computeSnowballPlan(debts, settings.debtMonthlyPay, nowDate)
  };
}

export async function closeMonth(month = currentMonthIso()) {
  const [accounts, transactions, envelopes, debts, lent, fixed, settings] = await Promise.all([
    db.accounts.toArray(),
    db.transactions.toArray(),
    db.envelopes.toArray(),
    db.debts.toArray(),
    db.lent.toArray(),
    db.fixed.toArray(),
    getSettings()
  ]);

  const summary = computeMonthSummary(month, { accounts, transactions, envelopes, debts, lent, fixed, settings });

  const archiveRecord = {
    month,
    income: summary.income,
    spent: summary.totalSpent,
    nec: summary.smartSplit.spent.necessities,
    sav: summary.smartSplit.spent.debts_savings,
    per: summary.smartSplit.spent.personal,
    cats: summary.smartSplit.byCategory,
    netWorth: summary.netWorth.netWorth,
    updatedAt: Date.now()
  };

  await db.archive.put(archiveRecord);

  // If using Zero-Based Envelopes, automatically carry unused/deficit balances to next month
  const nextMonth = shiftMonth(month, 1);
  if (settings.budgetMode === 'envelopes') {
    await rolloverEnvelopes(month, nextMonth);
  }

  return { archived: archiveRecord, nextMonth };
}
