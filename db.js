/**
 * FlousPay v12.0 — IndexedDB Persistence Layer (Dexie.js v4)
 * Sequential schema versioning (v1 -> v2), automatic pre-migration backups,
 * and lossless v11.1 localStorage ('budget_mad_v1') migration.
 */

import Dexie from 'https://unpkg.com/dexie@4.0.10/dist/dexie.mjs';
import {
  ACCOUNT_TYPES,
  APP_VERSION,
  DB_NAME,
  DEFAULT_CATEGORIES,
  DEFAULT_EXCHANGE_RATES,
  DEFAULT_FINANCIAL_SETTINGS,
  DEFAULT_QUICK_BUTTONS,
  LEGACY_KEYS,
  TX_TYPES,
  normalizeCategoryKey,
  normalizeGroupKey
} from './constants.js';

export const STORE_NAMES = Object.freeze([
  'accounts',
  'transactions',
  'envelopes',
  'debts',
  'lent',
  'fixed',
  'goals',
  'archive',
  'security',
  'meta'
]);

function uid(prefix = '') {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return prefix ? `${prefix}_${ts}_${rand}` : `${ts}_${rand}`;
}

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch (_err) {
    return fallback;
  }
}

export class FlousPayDB extends Dexie {
  constructor() {
    super(DB_NAME);

    // Schema v1 — foundational multi-store layout
    this.version(1).stores({
      accounts: 'id, type, currency, updatedAt',
      transactions: 'id, type, date, month, category, accountId, toAccountId, updatedAt',
      envelopes: 'id, category, group, month, updatedAt',
      debts: 'id, name, due, updatedAt',
      lent: 'id, name, updatedAt',
      fixed: 'id, name, day, lastMonth, accountId, updatedAt',
      goals: 'id, name, updatedAt',
      archive: 'month, updatedAt',
      security: 'key',
      meta: 'key, updatedAt'
    });

    // Schema v2 — compound indexes, envelope linkage, recurrence, sync/archive fields + automatic pre-migration backup
    this.version(2)
      .stores({
        accounts: 'id, type, currency, isDefault, archived, updatedAt',
        transactions: 'id, type, date, month, category, accountId, toAccountId, envelopeId, fromFixed, [month+category], [type+date], updatedAt',
        envelopes: 'id, category, group, month, [month+category], updatedAt',
        debts: 'id, name, due, isPaidOff, updatedAt',
        lent: 'id, name, isPaidOff, updatedAt',
        fixed: 'id, name, category, accountId, day, lastMonth, recurrence, updatedAt',
        goals: 'id, name, updatedAt',
        archive: 'month, updatedAt',
        security: 'key',
        meta: 'key, updatedAt'
      })
      .upgrade(async (tx) => {
        // 1. Automatic pre-migration snapshot before modifying v1 records
        const snapshot = {
          capturedAt: Date.now(),
          fromSchema: 1,
          toSchema: 2,
          stores: {}
        };

        for (const store of STORE_NAMES) {
          if (store === 'security') continue; // Do not duplicate sensitive key material in backup blobs
          try {
            snapshot.stores[store] = await tx.table(store).toArray();
          } catch (_err) {
            snapshot.stores[store] = [];
          }
        }

        try {
          await tx.table('meta').put({
            key: 'pre_migration_backup_v1',
            value: snapshot,
            updatedAt: Date.now()
          });
        } catch (_err) {
          // Best-effort inside IndexedDB
        }

        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem('flouspay_pre_migration_backup_v1', JSON.stringify(snapshot));
          }
        } catch (_err) {
          // Ignore localStorage quota overflow if receipts are large
        }

        // 2. Backfill v2 fields non-destructively
        await tx.table('accounts').toCollection().modify((acc) => {
          if (typeof acc.isDefault !== 'boolean') acc.isDefault = false;
          if (typeof acc.archived !== 'boolean') acc.archived = false;
          if (!acc.updatedAt) acc.updatedAt = Date.now();
        });

        await tx.table('transactions').toCollection().modify((item) => {
          item.category = normalizeCategoryKey(item.category);
          if (!item.month && typeof item.date === 'string') {
            item.month = item.date.slice(0, 7);
          }
          if (typeof item.fromFixed !== 'boolean') item.fromFixed = false;
          if (typeof item.envelopeId === 'undefined') item.envelopeId = null;
          if (!item.updatedAt) item.updatedAt = Date.now();
        });

        await tx.table('envelopes').toCollection().modify((env) => {
          env.category = normalizeCategoryKey(env.category);
          env.group = normalizeGroupKey(env.group);
          if (typeof env.rollover !== 'number') env.rollover = 0;
          if (!env.updatedAt) env.updatedAt = Date.now();
        });

        await tx.table('debts').toCollection().modify((d) => {
          const rem = Math.max(0, (Number(d.total) || 0) - (Number(d.paid) || 0));
          d.isPaidOff = (Number(d.total) || 0) > 0 && rem <= 0.001;
          if (!d.updatedAt) d.updatedAt = Date.now();
        });

        await tx.table('lent').toCollection().modify((d) => {
          const rem = Math.max(0, (Number(d.total) || 0) - (Number(d.paid) || 0));
          d.isPaidOff = (Number(d.total) || 0) > 0 && rem <= 0.001;
          if (!d.updatedAt) d.updatedAt = Date.now();
        });

        await tx.table('fixed').toCollection().modify((f) => {
          f.category = normalizeCategoryKey(f.category || f.cat);
          if (!f.recurrence) f.recurrence = 'monthly';
          if (!f.updatedAt) f.updatedAt = Date.now();
        });
      });
  }
}

export const db = new FlousPayDB();

/**
 * Normalizes v11.1 localStorage payload (equivalent to legacy mig()).
 */
function normalizeV11Payload(raw) {
  const s = (raw && typeof raw === 'object') ? raw : {};
  const settingsIn = (s.settings && typeof s.settings === 'object') ? s.settings : {};

  const splitRaw = Array.isArray(settingsIn.split) ? settingsIn.split.map(Number) : [60, 20, 20];
  const validSplit = splitRaw.length === 3
    && splitRaw.every((n) => Number.isFinite(n) && n >= 0)
    && (splitRaw[0] + splitRaw[1] + splitRaw[2] === 100);

  const caps = {};
  if (settingsIn.caps && typeof settingsIn.caps === 'object') {
    for (const [k, v] of Object.entries(settingsIn.caps)) {
      const nk = normalizeCategoryKey(k);
      const val = Number(v);
      if (Number.isFinite(val) && val > 0) {
        caps[nk] = (caps[nk] || 0) + val;
      }
    }
  }

  const normalizedSettings = {
    cur: (typeof settingsIn.cur === 'string' && settingsIn.cur.trim()) ? settingsIn.cur.trim().slice(0, 6) : 'MAD',
    split: validSplit ? splitRaw : [60, 20, 20],
    pd: Math.min(31, Math.max(1, parseInt(settingsIn.pd, 10) || 1)),
    pay: Math.max(0, Number(settingsIn.pay) || 0),
    snow: Boolean(settingsIn.snow),
    lw: settingsIn.lw === 'card' ? 'card' : 'cash',
    caps,
    exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...(settingsIn.exchangeRates || {}) }
  };

  const exp = Array.isArray(s.exp)
    ? s.exp.map((e) => ({
        ...e,
        id: e?.id || uid('tx'),
        amount: Math.max(0, Number(e?.amount) || 0),
        cat: normalizeCategoryKey(e?.cat),
        date: (typeof e?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date)) ? e.date : todayIso(),
        w: e?.w === 'card' ? 'card' : 'cash'
      }))
    : [];

  const fixed = Array.isArray(s.fixed)
    ? s.fixed.map((f) => ({
        ...f,
        id: f?.id || uid('fx'),
        name: String(f?.name || '').trim(),
        amount: Math.max(0, Number(f?.amount) || 0),
        cat: normalizeCategoryKey(f?.cat || 'فواتير وتعبئة'),
        w: f?.w === 'card' ? 'card' : 'cash',
        day: Math.min(31, Math.max(0, parseInt(f?.day, 10) || 0)),
        last: typeof f?.last === 'string' ? f.last : ''
      }))
    : [];

  const archive = Array.isArray(s.archive)
    ? s.archive.map((a) => {
        const mergedCats = {};
        if (a?.cats && typeof a.cats === 'object') {
          for (const [k, v] of Object.entries(a.cats)) {
            const nk = normalizeCategoryKey(k);
            mergedCats[nk] = (mergedCats[nk] || 0) + (Number(v) || 0);
          }
        }
        return {
          month: String(a?.month || ''),
          income: Math.max(0, Number(a?.income) || 0),
          spent: Math.max(0, Number(a?.spent) || 0),
          nec: Math.max(0, Number(a?.nec) || 0),
          sav: Math.max(0, Number(a?.sav) || 0),
          per: Math.max(0, Number(a?.per) || 0),
          cats: mergedCats
        };
      }).filter((a) => a.month)
    : [];

  return {
    income: Math.max(0, Number(s.income) || 0),
    exp,
    debts: Array.isArray(s.debts) ? s.debts : [],
    lent: Array.isArray(s.lent) ? s.lent : [],
    fixed,
    goals: Array.isArray(s.goals) ? s.goals : [],
    wd: Array.isArray(s.wd) ? s.wd : [],
    settings: normalizedSettings,
    applied: (s.applied && typeof s.applied === 'object') ? s.applied : {},
    custom: Array.isArray(s.custom)
      ? s.custom.map((c) => ({
          key: c.key || uid('c'),
          ar: String(c.ar || ''),
          fr: String(c.fr || ''),
          grp: normalizeGroupKey(c.grp)
        }))
      : [],
    quick: (Array.isArray(s.quick) && s.quick.length > 0) ? s.quick : DEFAULT_QUICK_BUTTONS.map((q) => ({ ...q })),
    archive
  };
}

/**
 * Captures a pre-migration backup snapshot across all IndexedDB stores into meta + localStorage.
 */
export async function createPreMigrationBackup(label = 'manual') {
  const snapshot = {
    appVersion: APP_VERSION,
    label,
    createdAt: Date.now(),
    stores: {}
  };

  for (const store of STORE_NAMES) {
    if (store === 'security') continue;
    snapshot.stores[store] = await db.table(store).toArray();
  }

  await db.meta.put({
    key: `backup_${label}`,
    value: snapshot,
    updatedAt: Date.now()
  });

  return snapshot;
}

/**
 * Ensures baseline accounts and meta settings exist for fresh v12.0 installs.
 */
export async function ensureDefaultSeeds() {
  const now = Date.now();
  const accountCount = await db.accounts.count();

  if (accountCount === 0) {
    await db.accounts.bulkPut([
      {
        id: 'acc_cash',
        name: 'Cash',
        type: ACCOUNT_TYPES.CASH,
        currency: DEFAULT_FINANCIAL_SETTINGS.cur,
        initialBalance: 0,
        isDefault: true,
        archived: false,
        updatedAt: now
      },
      {
        id: 'acc_bank',
        name: 'Bank',
        type: ACCOUNT_TYPES.BANK,
        currency: DEFAULT_FINANCIAL_SETTINGS.cur,
        initialBalance: 0,
        isDefault: true,
        archived: false,
        updatedAt: now
      }
    ]);
  }

  const existingSettings = await db.meta.get('settings');
  if (!existingSettings) {
    await db.meta.put({
      key: 'settings',
      value: {
        income: 0,
        incomeByMonth: {},
        currency: DEFAULT_FINANCIAL_SETTINGS.cur,
        split: [...DEFAULT_FINANCIAL_SETTINGS.split],
        payday: DEFAULT_FINANCIAL_SETTINGS.pd,
        debtMonthlyPay: DEFAULT_FINANCIAL_SETTINGS.pay,
        snowball: DEFAULT_FINANCIAL_SETTINGS.snow,
        lastAccountId: 'acc_cash',
        caps: {},
        exchangeRates: { ...DEFAULT_EXCHANGE_RATES },
        applied: {},
        customCategories: [],
        quickButtons: DEFAULT_QUICK_BUTTONS.map((q) => ({ ...q }))
      },
      updatedAt: now
    });
  }
}

/**
 * Safely imports v11.1 localStorage ('budget_mad_v1', 'budget_ui', 'budget_sync_v1') into IndexedDB.
 * Idempotent: records migration completion in meta('v11_migration') and keeps a backup copy so zero data is lost.
 */
export async function migrateFromV11() {
  if (typeof localStorage === 'undefined') {
    await ensureDefaultSeeds();
    return { migrated: false, reason: 'no_localstorage' };
  }

  const existingMigration = await db.meta.get('v11_migration');
  if (existingMigration?.value?.completed) {
    await ensureDefaultSeeds();
    return { migrated: false, reason: 'already_migrated' };
  }

  const rawStateStr = localStorage.getItem(LEGACY_KEYS.STATE);
  const rawUiStr = localStorage.getItem(LEGACY_KEYS.UI);
  const rawSyncStr = localStorage.getItem(LEGACY_KEYS.SYNC);

  if (!rawStateStr && !rawUiStr && !rawSyncStr) {
    await ensureDefaultSeeds();
    await db.meta.put({
      key: 'v11_migration',
      value: { completed: true, hadLegacyData: false, migratedAt: Date.now() },
      updatedAt: Date.now()
    });
    return { migrated: false, reason: 'fresh_install' };
  }

  // Backup raw localStorage keys before touching IndexedDB
  if (rawStateStr) {
    try {
      localStorage.setItem(LEGACY_KEYS.STATE_BACKUP, rawStateStr);
    } catch (_err) {
      // Proceed safely even if localStorage is tight; rawStateStr remains in memory & meta backup
    }
  }

  const parsedV11 = safeJsonParse(rawStateStr, {});
  const uiV11 = safeJsonParse(rawUiStr, null);
  const syncV11 = safeJsonParse(rawSyncStr, null);
  const s = normalizeV11Payload(parsedV11);
  const now = Date.now();
  const curMonth = todayIso().slice(0, 7);

  // Build v12.0 accounts preserving Cash and Bank wallets
  const accounts = [
    {
      id: 'acc_cash',
      name: 'Cash',
      type: ACCOUNT_TYPES.CASH,
      currency: s.settings.cur,
      initialBalance: 0,
      isDefault: true,
      archived: false,
      updatedAt: now
    },
    {
      id: 'acc_bank',
      name: 'Bank',
      type: ACCOUNT_TYPES.BANK,
      currency: s.settings.cur,
      initialBalance: 0,
      isDefault: true,
      archived: false,
      updatedAt: now
    }
  ];

  // Map v11.1 expenses -> transactions (type: 'expense')
  const expenseTxs = s.exp.map((e) => ({
    id: e.id,
    type: TX_TYPES.EXPENSE,
    amount: e.amount,
    currency: s.settings.cur,
    category: e.cat,
    date: e.date,
    month: e.date.slice(0, 7),
    note: e.note || '',
    accountId: e.w === 'card' ? 'acc_bank' : 'acc_cash',
    toAccountId: null,
    envelopeId: null,
    fromFixed: Boolean(e.fx),
    autoDeducted: Boolean(e.auto),
    splitOther: typeof e.split === 'number' ? e.split : null,
    receiptImg: e.img || null,
    updatedAt: Number(e.updatedAt) || now
  }));

  // Map v11.1 cash withdrawals (wd) -> bank-to-cash transfer transactions
  const transferTxs = s.wd.map((w) => {
    const d = (typeof w?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(w.date)) ? w.date : todayIso();
    return {
      id: w?.id || uid('tr'),
      type: TX_TYPES.TRANSFER,
      amount: Math.max(0, Number(w?.amount) || 0),
      currency: s.settings.cur,
      category: 'transfer',
      date: d,
      month: d.slice(0, 7),
      note: 'Cash withdrawal',
      accountId: 'acc_bank',
      toAccountId: 'acc_cash',
      envelopeId: null,
      fromFixed: false,
      autoDeducted: false,
      splitOther: null,
      receiptImg: null,
      updatedAt: Number(w?.updatedAt) || now
    };
  });

  const transactions = [...expenseTxs, ...transferTxs];

  // Seed envelopes from v11.1 category caps (or default ratio quotas when caps are configured)
  const envelopes = Object.entries(s.settings.caps).map(([catKey, capAmount]) => {
    const builtIn = DEFAULT_CATEGORIES.find((c) => c.key === catKey);
    const customMatch = s.custom.find((c) => c.key === catKey);
    const grp = builtIn ? builtIn.group : normalizeGroupKey(customMatch?.grp);
    return {
      id: `env_${curMonth}_${catKey}`,
      category: catKey,
      group: grp,
      month: curMonth,
      allocated: capAmount,
      rollover: 0,
      updatedAt: now
    };
  });

  const mapDebt = (d, prefix) => {
    const total = Math.max(0, Number(d?.total) || 0);
    const paid = Math.min(total, Math.max(0, Number(d?.paid) || 0));
    return {
      id: d?.id || uid(prefix),
      name: String(d?.name || ''),
      total,
      paid,
      note: String(d?.note || ''),
      due: typeof d?.due === 'string' ? d.due : '',
      isPaidOff: total > 0 && (total - paid) <= 0.001,
      updatedAt: Number(d?.updatedAt) || now
    };
  };

  const debts = s.debts.map((d) => mapDebt(d, 'dbt'));
  const lent = s.lent.map((d) => mapDebt(d, 'lnt'));

  const fixed = s.fixed.map((f) => ({
    id: f.id,
    name: f.name,
    amount: f.amount,
    category: f.cat,
    accountId: f.w === 'card' ? 'acc_bank' : 'acc_cash',
    day: f.day,
    lastMonth: f.last,
    recurrence: 'monthly',
    updatedAt: Number(f.updatedAt) || now
  }));

  const goals = s.goals.map((g) => ({
    id: g?.id || uid('gol'),
    name: String(g?.name || ''),
    target: Math.max(1, Number(g?.target) || 100),
    saved: Math.max(0, Number(g?.saved) || 0),
    updatedAt: Number(g?.updatedAt) || now
  }));

  const archive = s.archive.map((a) => ({
    ...a,
    updatedAt: now
  }));

  const settingsRecord = {
    key: 'settings',
    value: {
      income: s.income,
      incomeByMonth: s.income > 0 ? { [curMonth]: s.income } : {},
      currency: s.settings.cur,
      split: s.settings.split,
      payday: s.settings.pd,
      debtMonthlyPay: s.settings.pay,
      snowball: s.settings.snow,
      lastAccountId: s.settings.lw === 'card' ? 'acc_bank' : 'acc_cash',
      caps: s.settings.caps,
      exchangeRates: s.settings.exchangeRates,
      applied: s.applied,
      customCategories: s.custom,
      quickButtons: s.quick
    },
    updatedAt: now
  };

  await db.transaction(
    'rw',
    [db.accounts, db.transactions, db.envelopes, db.debts, db.lent, db.fixed, db.goals, db.archive, db.security, db.meta],
    async () => {
      // Save pre-v12 raw snapshot in IndexedDB meta before writing
      await db.meta.put({
        key: 'pre_v12_migration_backup',
        value: { rawState: parsedV11, rawUi: uiV11, rawSync: syncV11, capturedAt: now },
        updatedAt: now
      });

      await db.accounts.bulkPut(accounts);
      if (transactions.length) await db.transactions.bulkPut(transactions);
      if (envelopes.length) await db.envelopes.bulkPut(envelopes);
      if (debts.length) await db.debts.bulkPut(debts);
      if (lent.length) await db.lent.bulkPut(lent);
      if (fixed.length) await db.fixed.bulkPut(fixed);
      if (goals.length) await db.goals.bulkPut(goals);
      if (archive.length) await db.archive.bulkPut(archive);

      await db.meta.put(settingsRecord);

      if (uiV11 && typeof uiV11 === 'object') {
        await db.meta.put({
          key: 'ui_prefs',
          value: {
            lang: uiV11.lang || 'ar',
            theme: uiV11.theme || 'system',
            hideNumbers: Boolean(uiV11.hide),
            lastBackupDate: uiV11.lastBak || null,
            sinceDate: uiV11.since || todayIso(),
            snoozeDate: uiV11.snz || null,
            onboarded: Boolean(uiV11.ob || s.income > 0 || s.exp.length > 0)
          },
          updatedAt: now
        });

        await db.security.put({
          key: 'auth_lock',
          pin: uiV11.pin || null,
          bioId: uiV11.bioId || null,
          pinVersion: uiV11.pinV || 10,
          updatedAt: now
        });
      }

      if (syncV11 && typeof syncV11 === 'object') {
        await db.meta.put({
          key: 'sync_state',
          value: syncV11,
          updatedAt: now
        });
      }

      await db.meta.put({
        key: 'v11_migration',
        value: {
          completed: true,
          hadLegacyData: true,
          counts: {
            transactions: transactions.length,
            debts: debts.length,
            lent: lent.length,
            fixed: fixed.length,
            goals: goals.length,
            archive: archive.length
          },
          migratedAt: now
        },
        updatedAt: now
      });
    }
  );

  return {
    migrated: true,
    counts: {
      transactions: transactions.length,
      debts: debts.length,
      lent: lent.length,
      fixed: fixed.length,
      goals: goals.length,
      archive: archive.length
    }
  };
}

/**
 * Opens IndexedDB, runs schema upgrades & v11 migration, and returns db readiness summary.
 */
export async function initDatabase() {
  await db.open();
  const migrationResult = await migrateFromV11();
  return { db, migrationResult };
}

export async function exportAllStores() {
  const payload = {
    appVersion: APP_VERSION,
    schemaVersion: DB_VERSION,
    exportedAt: new Date().toISOString(),
    stores: {}
  };
  for (const store of STORE_NAMES) {
    if (store === 'security') continue;
    payload.stores[store] = await db.table(store).toArray();
  }
  return payload;
}

export async function restoreAllStores(backupPayload) {
  if (!backupPayload || typeof backupPayload !== 'object' || !backupPayload.stores) {
    throw new Error('Invalid v12 backup payload');
  }
  await createPreMigrationBackup('pre_restore');

  const targetStores = STORE_NAMES.filter((s) => s !== 'security');
  await db.transaction('rw', targetStores.map((s) => db.table(s)), async () => {
    for (const store of targetStores) {
      const rows = backupPayload.stores[store];
      if (!Array.isArray(rows)) continue;
      await db.table(store).clear();
      if (rows.length > 0) {
        await db.table(store).bulkPut(rows);
      }
    }
  });
}
