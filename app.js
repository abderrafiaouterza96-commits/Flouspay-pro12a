/**
 * FlousPay v12.0 — Main Application Entrypoint & Reactive UI Controller
 * Native ES Module (flat root structure).
 */

import {
  ACCOUNT_TYPE_META,
  APP_VERSION,
  CATEGORY_GROUPS,
  CURRENCY_CODES,
  DEFAULT_CATEGORIES,
  DEFAULT_EXCHANGE_RATES,
  TX_TYPES,
  getCategoryColor,
  normalizeCategoryKey
} from './constants.js';
import {
  bioRegister,
  bioUnlock,
  changePinLock,
  clearSecurityLock,
  disableBiometric,
  disablePinLock,
  getLockoutStatus,
  hasBiometricEnabled,
  hasPinLock,
  isBiometricAvailable,
  nd,
  setupPinLock,
  verifyPin
} from './crypto.js';
import {
  db,
  initDatabase
} from './db.js';
import {
  applyMonthlySalaryCarryForward,
  autoFixed,
  closeMonth,
  computeAllAccountBalances,
  computeMonthSummary,
  createAccount,
  currentMonthIso,
  daysInMonth,
  deductFixedForMonth,
  depositToGoal,
  getSettings,
  recordDebtPayment,
  recordIncome,
  recordTransaction,
  recordTransfer,
  rolloverEnvelopes,
  round2,
  shiftMonth,
  todayIso,
  transferBetweenEnvelopes,
  uid,
  updateSettings,
  upsertEnvelope
} from './finance.js';
import {
  attachAndUploadReceipt,
  compressReceiptImage,
  initCloudSync,
  markSoftDeleted,
  reauthenticateForForgotPin,
  scheduleSync,
  signInWithGoogle,
  signOutUser,
  syncNow
} from './sync.js';
import {
  applyLang,
  cn,
  currencyLabel,
  dayTxt,
  formatMoney,
  getLang,
  groupLabel,
  isVoiceSupported,
  loadLocales,
  monthsTxt,
  startVoiceInput,
  t,
  voiceItems,
  weekdayShort
} from './i18n.js';
import {
  celebrateDebtPayoff,
  exportCSV,
  exportJSON,
  exportXLSX,
  generatePdfReport,
  importJSON,
  renderCalendar,
  renderDonutChart,
  renderSankeyChart,
  renderYearlyChart
} from './charts.js';

// ---------------- DOM & Security Escaping ----------------

const $ = (id) => document.getElementById(id);

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------------- Application State ----------------

const appState = {
  ready: false,
  unlocked: false,
  cryptoKey: null,
  activeTab: 'dashboard',
  selectedMonth: currentMonthIso(),
  debtTab: 'owe',
  theme: 'system',
  hideNumbers: false,
  cloudUser: null,
  syncStatus: 'off',
  uiPrefs: {},
  settings: null,
  accounts: [],
  transactions: [],
  envelopes: [],
  debts: [],
  lent: [],
  fixed: [],
  goals: [],
  archive: [],
  summary: null,
  // Modal / interaction contexts
  pinBuffer: '',
  lockoutTimer: null,
  editingTxId: null,
  editingTxType: TX_TYPES.EXPENSE,
  pendingReceiptFile: null,
  pendingReceiptClear: false,
  editingAccId: null,
  editingDebtId: null,
  editingDebtIsLent: false,
  payingDebtId: null,
  payingDebtIsLent: false,
  editingFixedId: null,
  editingGoalId: null,
  depositingGoalId: null,
  pinModalMode: 'set', // 'set' | 'change' | 'disable'
  voiceParsed: [],
  voiceSession: null,
  undoTimer: null,
  undoAction: null
};

// ---------------- Theme & UI Preferences ----------------

async function loadUiPrefs() {
  const rec = await db.meta.get('ui_prefs');
  appState.uiPrefs = rec?.value || {};
  appState.theme = appState.uiPrefs.theme || 'system';
  appState.hideNumbers = Boolean(appState.uiPrefs.hideNumbers);
  applyTheme(appState.theme);
  return appState.uiPrefs;
}

async function saveUiPrefs(patch) {
  const next = { ...(appState.uiPrefs || {}), ...patch };
  appState.uiPrefs = next;
  await db.meta.put({ key: 'ui_prefs', value: next, updatedAt: Date.now() });
}

function applyTheme(theme) {
  const valid = theme === 'light' || theme === 'dark' ? theme : 'system';
  appState.theme = valid;
  document.documentElement.setAttribute('data-theme', valid);
  const sel = $('selTheme');
  if (sel) sel.value = valid;
}

// ---------------- Toast Notification & Undo ----------------

function showToast(msg, undoCallback = null) {
  const toastEl = $('toast');
  const msgEl = $('toastMsg');
  const undoBtn = $('bToastUndo');
  if (!toastEl || !msgEl) return;

  if (appState.undoTimer) clearTimeout(appState.undoTimer);
  appState.undoAction = undoCallback;

  msgEl.textContent = msg;
  if (undoBtn) {
    undoBtn.hidden = typeof undoCallback !== 'function';
  }
  toastEl.hidden = false;

  appState.undoTimer = setTimeout(() => {
    toastEl.hidden = true;
    appState.undoAction = null;
  }, undoCallback ? 5000 : 3200);
}

// ---------------- Modal Management ----------------

function closeAllModals() {
  const backdrop = $('modalBackdrop');
  if (!backdrop) return;
  backdrop.querySelectorAll('.modal-panel').forEach((p) => { p.hidden = true; });
  backdrop.hidden = true;
  if (appState.voiceSession) {
    appState.voiceSession.stop();
    appState.voiceSession = null;
  }
}

function openModal(panelId) {
  const backdrop = $('modalBackdrop');
  const panel = $(panelId);
  if (!backdrop || !panel) return;
  backdrop.querySelectorAll('.modal-panel').forEach((p) => { p.hidden = true; });
  panel.hidden = false;
  backdrop.hidden = false;
}

function isModalOpen() {
  const backdrop = $('modalBackdrop');
  return Boolean(backdrop && !backdrop.hidden);
}

// ---------------- Data Hydration & Render Pipeline ----------------

async function reloadDataFromDb() {
  const [accounts, transactions, envelopes, debts, lent, fixed, goals, archive, settings] = await Promise.all([
    db.accounts.toArray(),
    db.transactions.toArray(),
    db.envelopes.toArray(),
    db.debts.toArray(),
    db.lent.toArray(),
    db.fixed.toArray(),
    db.goals.toArray(),
    db.archive.toArray(),
    getSettings()
  ]);

  appState.accounts = accounts;
  appState.transactions = transactions;
  appState.envelopes = envelopes;
  appState.debts = debts;
  appState.lent = lent;
  appState.fixed = fixed;
  appState.goals = goals;
  appState.archive = archive;
  appState.settings = settings;
  appState.summary = computeMonthSummary(appState.selectedMonth, {
    accounts,
    transactions,
    envelopes,
    debts,
    lent,
    fixed,
    settings
  });
}

function getAllSelectableCategories() {
  const custom = (appState.settings?.customCategories || []).map((c) => ({
    key: c.key,
    group: c.grp || c.group || CATEGORY_GROUPS.NECESSITIES,
    color: getCategoryColor(c.key, appState.settings?.customCategories || []),
    icon: '🏷️',
    selectable: true
  }));
  const builtIn = DEFAULT_CATEGORIES.filter((c) => c.selectable);
  return [...builtIn, ...custom];
}

function populateCategorySelect(selectEl, selectedKey = null, includeAll = false) {
  if (!selectEl) return;
  const lang = getLang();
  const custom = appState.settings?.customCategories || [];
  const cats = getAllSelectableCategories();

  let html = includeAll ? `<option value="all">${esc(t('all', {}, lang))}</option>` : '';
  html += cats.map((c) => `<option value="${esc(c.key)}">${esc(c.icon)} ${esc(cn(c.key, custom, lang))}</option>`).join('');
  selectEl.innerHTML = html;

  if (selectedKey && [...selectEl.options].some((o) => o.value === selectedKey)) {
    selectEl.value = selectedKey;
  }
}

function populateAccountSelect(selectEl, selectedId = null, includeAllOrNone = null) {
  if (!selectEl) return;
  const lang = getLang();
  const activeAccs = appState.accounts.filter((a) => !a.archived);
  let html = '';
  if (includeAllOrNone === 'all') {
    html += `<option value="all">${esc(t('all', {}, lang))}</option>`;
  } else if (includeAllOrNone === 'none') {
    html += `<option value="">—</option>`;
  }
  html += activeAccs.map((a) => {
    const meta = ACCOUNT_TYPE_META[a.type] || ACCOUNT_TYPE_META.bank;
    return `<option value="${esc(a.id)}">${esc(meta.icon)} ${esc(a.name)} (${esc(a.currency)})</option>`;
  }).join('');
  selectEl.innerHTML = html;

  if (selectedId && [...selectEl.options].some((o) => o.value === selectedId)) {
    selectEl.value = selectedId;
  }
}

function renderAll() {
  if (!appState.summary) return;
  const lang = getLang();
  const hide = appState.hideNumbers;
  const s = appState.summary;
  const mainCur = s.currency;
  const customCats = appState.settings?.customCategories || [];

  // Month label & topbar state
  if ($('monthLabel')) $('monthLabel').textContent = appState.selectedMonth;
  if ($('bEye')) $('bEye').textContent = hide ? '🙈' : '👁️';

  // Alert Banners (90% budget warning, Due Debt alerts, 7-day backup reminder)
  const warn90 = $('warn90');
  if (warn90) {
    warn90.hidden = !(s.income > 0 && s.totalSpent >= s.income * 0.9);
  }

  const dueBanner = $('dueBanner');
  if (dueBanner) {
    if (s.dueAlerts.length > 0) {
      const first = s.dueAlerts[0];
      $('dueBannerTxt').textContent = `${t('due_alert_title', {}, lang)}: ${first.debt.name} (${formatMoney(first.remaining, mainCur, hide, lang)})`;
      dueBanner.hidden = false;
    } else {
      dueBanner.hidden = true;
    }
  }

  const bakBanner = $('bakBanner');
  if (bakBanner) {
    const lastBak = appState.uiPrefs.lastBackupDate;
    const snooze = appState.uiPrefs.snoozeDate;
    const today = todayIso();
    let showBak = false;
    if (snooze !== today && appState.transactions.length > 0) {
      if (!lastBak) {
        const since = appState.uiPrefs.sinceDate || today;
        const diff = (new Date(today) - new Date(since)) / 86_400_000;
        showBak = diff >= 7;
      } else {
        const diff = (new Date(today) - new Date(lastBak)) / 86_400_000;
        showBak = diff >= 7;
      }
    }
    bakBanner.hidden = !showBak;
  }

  renderDashboardTab(s, mainCur, customCats, hide, lang);
  renderAccountsTab(s, mainCur, hide, lang);
  renderEnvelopesTab(s, mainCur, customCats, hide, lang);
  renderDebtsTab(s, mainCur, hide, lang);
  renderFixedTab(mainCur, customCats, hide, lang);
  renderGoalsTab(mainCur, hide, lang);
  renderCalendarTab(s, mainCur, hide, lang);
  renderSettingsTab(customCats, hide, lang);
}

function renderDashboardTab(s, mainCur, customCats, hide, lang) {
  // Net Worth Card
  if ($('nwVal')) $('nwVal').textContent = formatMoney(s.netWorth.netWorth, mainCur, hide, lang);
  if ($('nwAssets')) $('nwAssets').textContent = formatMoney(s.netWorth.totalAssets + s.netWorth.totalLent, mainCur, hide, lang);
  if ($('nwLiab')) $('nwLiab').textContent = formatMoney(s.netWorth.totalLiabilities, mainCur, hide, lang);
  if ($('nwBadge')) {
    $('nwBadge').textContent = `${s.netWorth.accounts.length} ${t('accounts', {}, lang)}`;
  }

  // Cash Flow Card
  if ($('cfNetVal')) {
    $('cfNetVal').textContent = formatMoney(s.cashFlow.netCashFlow, mainCur, hide, lang);
    $('cfNetVal').className = `num ${s.cashFlow.netCashFlow >= 0 ? 'ok' : 'err'}`;
  }
  if ($('cfIn')) $('cfIn').textContent = formatMoney(s.cashFlow.inflow, mainCur, hide, lang);
  if ($('cfOut')) $('cfOut').textContent = formatMoney(s.cashFlow.outflow, mainCur, hide, lang);
  if ($('cfRateBadge')) $('cfRateBadge').textContent = `${t('savings_rate', {}, lang)}: ${s.cashFlow.savingsRatePct}%`;

  // Hero Income / Spent / Remaining Card
  if ($('heroIncome')) $('heroIncome').textContent = formatMoney(s.income, mainCur, hide, lang);
  if ($('heroSpent')) $('heroSpent').textContent = formatMoney(s.totalSpent, mainCur, hide, lang);
  if ($('heroRem')) {
    $('heroRem').textContent = formatMoney(s.remaining, mainCur, hide, lang);
    $('heroRem').className = `num ${s.remaining >= 0 ? 'ok' : 'err'}`;
  }

  // Quick Accounts Strip
  const dashAccs = $('dashAccounts');
  if (dashAccs) {
    dashAccs.innerHTML = s.netWorth.accounts
      .filter((a) => !a.archived)
      .slice(0, 4)
      .map((acc) => {
        const meta = ACCOUNT_TYPE_META[acc.type] || ACCOUNT_TYPE_META.bank;
        return `
          <div class="list-item" style="padding:10px 12px;">
            <div style="min-width:0;">
              <div style="font-weight:700;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(meta.icon)} ${esc(acc.name)}</div>
              <div class="muted" style="font-size:11.5px;">${esc(t(`account_${acc.type}`, {}, lang))}</div>
            </div>
            <div style="text-align:end;">
              <div class="num" style="font-weight:700;color:${acc.balance >= 0 ? 'var(--text)' : 'var(--err)'};">${esc(formatMoney(acc.balance, acc.currency, hide, lang))}</div>
              ${acc.currency !== mainCur ? `<div class="muted num" style="font-size:11px;">≈ ${esc(formatMoney(acc.balanceInMain, mainCur, hide, lang))}</div>` : ''}
            </div>
          </div>
        `;
      }).join('');
  }

  // Dual Budget Mode Card
  const mode = appState.settings?.budgetMode || 'split';
  document.querySelectorAll('.seg-tab[data-bmode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.bmode === mode);
  });
  if ($('dashBudgetTitle')) {
    $('dashBudgetTitle').textContent = t(mode === 'envelopes' ? 'mode_envelopes' : 'smart_split', {}, lang);
  }
  const budgetBody = $('dashBudgetBody');
  if (budgetBody) {
    if (mode === 'split') {
      const buckets = [
        { key: 'necessities', label: t('grp_nec', {}, lang), color: '#059669' },
        { key: 'debts_savings', label: t('grp_sav', {}, lang), color: '#7C3AED' },
        { key: 'personal', label: t('grp_per', {}, lang), color: '#D97706' }
      ];
      budgetBody.innerHTML = buckets.map((b) => {
        const spent = s.smartSplit.spent[b.key] || 0;
        const quota = s.smartSplit.quotas[b.key] || 0;
        const ratio = s.smartSplit.ratios[b.key] || 0;
        const pct = quota > 0 ? Math.min(100, Math.round((spent / quota) * 100)) : 0;
        const over = quota > 0 && spent > quota;
        return `
          <div>
            <div class="row-between" style="font-size:13px;margin-bottom:4px;">
              <strong>${esc(b.label)} (${ratio}%)</strong>
              <span class="num ${over ? 'err' : ''}">${esc(formatMoney(spent, mainCur, hide, lang))} / ${esc(formatMoney(quota, mainCur, hide, lang))}</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:${pct}%;background:${over ? 'var(--err)' : b.color};"></div>
            </div>
          </div>
        `;
      }).join('');
    } else {
      const topEnvs = s.envelopes.items.slice(0, 4);
      const tbb = round2(s.income - s.envelopes.totalAllocated);
      budgetBody.innerHTML = `
        <div class="row-between" style="font-size:13px;">
          <span class="muted">${esc(t('to_be_budgeted', {}, lang))}</span>
          <strong class="num ${tbb < 0 ? 'err' : 'ok'}">${esc(formatMoney(tbb, mainCur, hide, lang))}</strong>
        </div>
        ${topEnvs.length === 0 ? `<div class="muted">${esc(t('envelopes', {}, lang))} (0)</div>` : topEnvs.map((env) => {
          const pct = env.available > 0 ? Math.min(100, Math.round((env.spent / env.available) * 100)) : 0;
          const over = env.remaining < 0;
          return `
            <div>
              <div class="row-between" style="font-size:13px;margin-bottom:4px;">
                <span>${esc(cn(env.category, customCats, lang))}</span>
                <span class="num ${over ? 'err' : 'ok'}">${esc(formatMoney(env.remaining, mainCur, hide, lang))}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width:${pct}%;background:${over ? 'var(--err)' : 'var(--primary)'};"></div>
              </div>
            </div>
          `;
        }).join('')}
      `;
    }
  }

  // Analytics & Stats Row
  if ($('safeDailyVal')) {
    $('safeDailyVal').textContent = s.safeDailyBudget !== null
      ? `${formatMoney(s.safeDailyBudget, mainCur, hide, lang)} (${dayTxt(s.remainingDaysInCycle, lang)})`
      : '—';
  }
  if ($('forecastVal')) {
    $('forecastVal').textContent = s.forecastEndOfMonth !== null
      ? formatMoney(s.forecastEndOfMonth, mainCur, hide, lang)
      : '—';
  }
  if ($('momVal')) {
    if (s.momComparison.pctChange !== null) {
      const sign = s.momComparison.pctChange > 0 ? '+' : '';
      $('momVal').textContent = `${sign}${s.momComparison.pctChange}%`;
      $('momVal').className = `num ${s.momComparison.pctChange > 0 ? 'err' : 'ok'}`;
    } else {
      $('momVal').textContent = '—';
      $('momVal').className = 'num';
    }
  }
  if ($('dailyAvgVal')) $('dailyAvgVal').textContent = formatMoney(s.dailyAverage, mainCur, hide, lang);
  if ($('largestExpVal')) {
    $('largestExpVal').textContent = s.largestExpense
      ? `${formatMoney(s.largestExpense.amountInMain, mainCur, hide, lang)} (${cn(s.largestExpense.category, customCats, lang)})`
      : '—';
  }
  if ($('topDayVal')) {
    $('topDayVal').textContent = s.topSpendingWeekday !== null
      ? weekdayShort(s.topSpendingWeekday, lang)
      : '—';
  }

  // Hand-Crafted SVG Charts
  renderDonutChart($('chartDonut'), {
    byCategory: s.smartSplit.byCategory,
    currency: mainCur,
    customCategories: customCats,
    hideNumbers: hide,
    lang
  });
  renderSankeyChart($('chartSankey'), {
    income: s.income,
    byCategory: s.smartSplit.byCategory,
    currency: mainCur,
    customCategories: customCats,
    hideNumbers: hide,
    lang
  });
  renderYearlyChart($('chartYearly'), {
    endMonth: appState.selectedMonth,
    accounts: appState.accounts,
    transactions: appState.transactions,
    debts: appState.debts,
    lent: appState.lent,
    archive: appState.archive,
    settings: appState.settings,
    hideNumbers: hide,
    lang
  });

  // Quick Entry Buttons
  const qWrap = $('quickButtons');
  if (qWrap) {
    const qList = appState.settings?.quickButtons || [];
    qWrap.innerHTML = qList.map((q) => `
      <button type="button" class="btn btn-sm btn-soft" data-quick="${esc(q.id)}">
        ${esc(q.ic)} ${esc(q.nk ? t(q.nk, {}, lang) : q.name)} (${esc(formatMoney(q.amt, mainCur, hide, lang))})
      </button>
    `).join('');
  }

  // Filters & Transactions List
  const prevCatFilter = $('txCatFilter')?.value || 'all';
  const prevAccFilter = $('txAccFilter')?.value || 'all';
  populateCategorySelect($('txCatFilter'), prevCatFilter, true);
  populateAccountSelect($('txAccFilter'), prevAccFilter, 'all');
  renderTransactionsList();
}

function renderTransactionsList() {
  const listEl = $('txList');
  if (!listEl) return;
  const lang = getLang();
  const hide = appState.hideNumbers;
  const mainCur = appState.settings?.currency || 'MAD';
  const customCats = appState.settings?.customCategories || [];
  const accMap = Object.fromEntries(appState.accounts.map((a) => [a.id, a]));

  const q = ($('txSearch')?.value || '').trim().toLowerCase();
  const typeF = $('txTypeFilter')?.value || 'all';
  const catF = $('txCatFilter')?.value || 'all';
  const accF = $('txAccFilter')?.value || 'all';

  const items = appState.transactions
    .filter((tx) => (tx.month || tx.date?.slice(0, 7)) === appState.selectedMonth)
    .filter((tx) => typeF === 'all' || tx.type === typeF)
    .filter((tx) => catF === 'all' || normalizeCategoryKey(tx.category) === catF)
    .filter((tx) => accF === 'all' || tx.accountId === accF || tx.toAccountId === accF)
    .filter((tx) => {
      if (!q) return true;
      const catLabel = cn(tx.category, customCats, lang).toLowerCase();
      return String(tx.note || '').toLowerCase().includes(q) || catLabel.includes(q);
    })
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));

  if (items.length === 0) {
    listEl.innerHTML = `<div class="muted" style="text-align:center;padding:18px;">${esc(t('no_transactions', {}, lang))}</div>`;
    return;
  }

  listEl.innerHTML = items.map((tx) => {
    const isIncome = tx.type === TX_TYPES.INCOME;
    const isTransfer = tx.type === TX_TYPES.TRANSFER;
    const catName = isTransfer
      ? t('transfer', {}, lang)
      : (isIncome ? (tx.note || t('tx_type_income', {}, lang)) : cn(tx.category, customCats, lang));
    const color = isIncome ? '#059669' : (isTransfer ? '#2563EB' : getCategoryColor(tx.category, customCats));
    const iconChar = isIncome ? '💰' : (isTransfer ? '🔁' : (DEFAULT_CATEGORIES.find((c) => c.key === normalizeCategoryKey(tx.category))?.icon || '💸'));
    const accName = accMap[tx.accountId]?.name || '';
    const toAccName = tx.toAccountId ? (accMap[tx.toAccountId]?.name || '') : '';
    const accSub = isTransfer ? `${accName} → ${toAccName}` : accName;
    const receiptSrc = tx.localReceiptData || tx.receiptUrl || tx.receiptImg || '';

    return `
      <div class="list-item tx-row" data-txid="${esc(tx.id)}" style="touch-action:pan-y;transition:transform 0.18s ease;">
        <div class="row" style="min-width:0;flex:1;">
          <div class="tx-icon" style="background:${esc(color)}20;color:${esc(color)};">${iconChar}</div>
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${esc(catName)}
              ${tx.fromFixed ? '<span class="badge" style="font-size:10px;padding:1px 6px;">FX</span>' : ''}
              ${tx.splitOther ? '<span class="badge" style="font-size:10px;padding:1px 6px;">50/50</span>' : ''}
            </div>
            <div class="muted" style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${esc(tx.date)}${accSub ? ` · ${esc(accSub)}` : ''}${tx.note && !isIncome ? ` · ${esc(tx.note)}` : ''}
            </div>
          </div>
        </div>
        <div class="row" style="gap:6px;">
          ${receiptSrc ? `<button type="button" class="icon-btn" style="width:34px;height:34px;font-size:14px;" data-view-receipt="${esc(tx.id)}" title="${esc(t('receipt_view', {}, lang))}">🧾</button>` : ''}
          <div class="num" style="font-weight:800;text-align:end;color:${isIncome ? 'var(--ok)' : (isTransfer ? 'var(--info)' : 'var(--text)')};">
            ${isIncome ? '+' : (isTransfer ? '' : '-')}${esc(formatMoney(tx.amount, tx.currency || mainCur, hide, lang))}
          </div>
          <button type="button" class="icon-btn" style="width:34px;height:34px;font-size:14px;" data-edit-tx="${esc(tx.id)}" title="${esc(t('edit', {}, lang))}">✎</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderAccountsTab(s, mainCur, hide, lang) {
  const listEl = $('accountsList');
  if (listEl) {
    listEl.innerHTML = s.netWorth.accounts
      .filter((a) => !a.archived)
      .map((acc) => {
        const meta = ACCOUNT_TYPE_META[acc.type] || ACCOUNT_TYPE_META.bank;
        return `
          <article class="card stack">
            <div class="row-between">
              <div class="row">
                <div class="tx-icon" style="background:${esc(meta.color)}20;color:${esc(meta.color)};">${esc(meta.icon)}</div>
                <div>
                  <div style="font-weight:700;font-size:16px;">${esc(acc.name)}</div>
                  <div class="muted">${esc(t(`account_${acc.type}`, {}, lang))} · ${esc(acc.currency)}</div>
                </div>
              </div>
              <button type="button" class="btn btn-sm btn-outline" data-edit-acc="${esc(acc.id)}">${esc(t('edit', {}, lang))}</button>
            </div>
            <div class="row-between">
              <span class="muted">${esc(t('current_balance', {}, lang))}</span>
              <strong class="num" style="font-size:20px;color:${acc.balance >= 0 ? 'var(--ok)' : 'var(--err)'};">${esc(formatMoney(acc.balance, acc.currency, hide, lang))}</strong>
            </div>
            ${acc.currency !== mainCur ? `
              <div class="row-between muted" style="font-size:12px;">
                <span>${esc(currencyLabel(mainCur, lang))}</span>
                <span class="num">≈ ${esc(formatMoney(acc.balanceInMain, mainCur, hide, lang))}</span>
              </div>
            ` : ''}
          </article>
        `;
      }).join('');
  }

  const trEl = $('transfersList');
  if (trEl) {
    const accMap = Object.fromEntries(appState.accounts.map((a) => [a.id, a]));
    const transfers = appState.transactions
      .filter((tx) => tx.type === TX_TYPES.TRANSFER)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .slice(0, 20);

    trEl.innerHTML = transfers.length === 0
      ? `<div class="muted">${esc(t('no_transactions', {}, lang))}</div>`
      : transfers.map((tx) => `
          <div class="list-item">
            <div>
              <div style="font-weight:600;">${esc(accMap[tx.accountId]?.name || tx.accountId)} → ${esc(accMap[tx.toAccountId]?.name || tx.toAccountId)}</div>
              <div class="muted">${esc(tx.date)}${tx.note ? ` · ${esc(tx.note)}` : ''}</div>
            </div>
            <div class="row">
              <strong class="num">${esc(formatMoney(tx.amount, tx.currency || mainCur, hide, lang))}</strong>
              <button type="button" class="icon-btn" style="width:34px;height:34px;font-size:14px;" data-edit-tx="${esc(tx.id)}">✎</button>
            </div>
          </div>
        `).join('');
  }
}

function renderEnvelopesTab(s, mainCur, customCats, hide, lang) {
  const tbb = round2(s.income - s.envelopes.totalAllocated);
  if ($('tbbVal')) {
    $('tbbVal').textContent = formatMoney(tbb, mainCur, hide, lang);
    $('tbbVal').className = `num ${tbb < 0 ? 'err' : 'ok'}`;
  }

  const envListEl = $('envelopesList');
  if (!envListEl) return;

  const envMap = Object.fromEntries(s.envelopes.items.map((e) => [e.category, e]));
  const cats = getAllSelectableCategories();

  envListEl.innerHTML = cats.map((c) => {
    const env = envMap[c.key] || {
      category: c.key,
      allocated: 0,
      rollover: 0,
      available: 0,
      spent: s.smartSplit.byCategory[c.key] || 0,
      remaining: -(s.smartSplit.byCategory[c.key] || 0)
    };
    const pct = env.available > 0 ? Math.min(100, Math.round((env.spent / env.available) * 100)) : 0;
    const over = env.remaining < 0;

    return `
      <article class="card stack">
        <div class="row-between">
          <div style="font-weight:700;">${esc(c.icon)} ${esc(cn(c.key, customCats, lang))}</div>
          <span class="badge ${over ? 'badge-err' : 'badge-ok'} num">${esc(t('available', {}, lang))}: ${esc(formatMoney(env.remaining, mainCur, hide, lang))}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%;background:${over ? 'var(--err)' : esc(c.color)};"></div>
        </div>
        <div class="row-between muted" style="font-size:12px;">
          <span>${esc(t('rollover', {}, lang))}: <strong class="num">${esc(formatMoney(env.rollover, mainCur, hide, lang))}</strong></span>
          <span>${esc(t('spent', {}, lang))}: <strong class="num">${esc(formatMoney(env.spent, mainCur, hide, lang))}</strong></span>
        </div>
        <div class="row" style="gap:8px;">
          <input type="number" min="0" step="any" value="${env.allocated}" data-env-alloc="${esc(c.key)}" aria-label="${esc(t('allocated', {}, lang))}" />
          <button type="button" class="btn btn-sm btn-primary" data-env-save="${esc(c.key)}">${esc(t('save', {}, lang))}</button>
        </div>
      </article>
    `;
  }).join('');
}

function renderDebtsTab(s, mainCur, hide, lang) {
  const isLent = appState.debtTab === 'lent';
  document.querySelectorAll('.seg-tab[data-dkind]').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.dkind === 'lent') === isLent);
  });

  // Snowball summary card
  const snowballCard = $('snowballCard');
  if (snowballCard) {
    snowballCard.hidden = isLent;
    const plan = s.snowballPlan;
    if ($('debtFreeBadge')) {
      $('debtFreeBadge').textContent = plan.debtFreeMonthIso
        ? `${t('debt_free_date', {}, lang)}: ${plan.debtFreeMonthIso} (${monthsTxt(plan.totalMonths, lang)})`
        : `${t('total_liabilities', {}, lang)}: ${formatMoney(plan.totalRemaining, mainCur, hide, lang)}`;
    }
    if ($('snowballBody')) {
      $('snowballBody').innerHTML = plan.items.length === 0
        ? `<div class="muted">${esc(t('monthly_debt_pay', {}, lang))}: ${esc(formatMoney(appState.settings?.debtMonthlyPay || 0, mainCur, hide, lang))}</div>`
        : plan.items.map((item) => `
            <div class="row-between" style="font-size:13px;">
              <span>#${item.order} <strong>${esc(item.debt.name)}</strong> (${esc(formatMoney(item.debt.remaining, mainCur, hide, lang))})</span>
              <span class="badge">${esc(item.payoffMonthIso)}</span>
            </div>
          `).join('');
    }
  }

  const listEl = $('debtsList');
  if (!listEl) return;
  const rows = (isLent ? appState.lent : appState.debts).slice().sort((a, b) => {
    const ra = (Number(a.total) || 0) - (Number(a.paid) || 0);
    const rb = (Number(b.total) || 0) - (Number(b.paid) || 0);
    return rb - ra;
  });

  if (rows.length === 0) {
    listEl.innerHTML = `<div class="card muted" style="text-align:center;">—</div>`;
    return;
  }

  listEl.innerHTML = rows.map((d) => {
    const total = Number(d.total) || 0;
    const paid = Number(d.paid) || 0;
    const rem = round2(Math.max(0, total - paid));
    const pct = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
    return `
      <article class="card stack">
        <div class="row-between">
          <div>
            <div style="font-weight:700;font-size:16px;">${esc(d.name)}</div>
            <div class="muted">${d.due ? `${esc(t('due_date', {}, lang))}: ${esc(d.due)}` : ''}${d.note ? ` · ${esc(d.note)}` : ''}</div>
          </div>
          <button type="button" class="btn btn-sm btn-outline" data-edit-debt="${esc(d.id)}" data-lent="${isLent ? '1' : '0'}">${esc(t('edit', {}, lang))}</button>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%;background:${rem <= 0 ? 'var(--ok)' : 'var(--purple)'};"></div>
        </div>
        <div class="row-between" style="font-size:13px;">
          <span class="muted">${esc(t('saved', {}, lang))}: <strong class="num">${esc(formatMoney(paid, mainCur, hide, lang))}</strong> / ${esc(formatMoney(total, mainCur, hide, lang))}</span>
          <strong class="num ${rem <= 0 ? 'ok' : 'err'}">${esc(t('remaining', {}, lang))}: ${esc(formatMoney(rem, mainCur, hide, lang))}</strong>
        </div>
        ${rem > 0 ? `
          <button type="button" class="btn btn-sm btn-primary" data-pay-debt="${esc(d.id)}" data-lent="${isLent ? '1' : '0'}">
            ${esc(t(isLent ? 'receive_payment' : 'pay_debt', {}, lang))}
          </button>
        ` : `<span class="badge badge-ok">✓ 100%</span>`}
      </article>
    `;
  }).join('');
}

function renderFixedTab(mainCur, customCats, hide, lang) {
  const listEl = $('fixedList');
  if (!listEl) return;
  const accMap = Object.fromEntries(appState.accounts.map((a) => [a.id, a]));

  if (appState.fixed.length === 0) {
    listEl.innerHTML = `<div class="card muted" style="text-align:center;">—</div>`;
    return;
  }

  listEl.innerHTML = appState.fixed.map((fx) => {
    const recKey = `freq_${fx.recurrence || 'monthly'}`;
    return `
      <article class="card stack">
        <div class="row-between">
          <div>
            <div style="font-weight:700;font-size:15px;">${esc(fx.name)}</div>
            <div class="muted">${esc(cn(fx.category || fx.cat, customCats, lang))} · ${esc(accMap[fx.accountId]?.name || '')}</div>
          </div>
          <button type="button" class="btn btn-sm btn-outline" data-edit-fixed="${esc(fx.id)}">${esc(t('edit', {}, lang))}</button>
        </div>
        <div class="row-between">
          <span class="badge">${esc(t(recKey, {}, lang))} (${esc(String(fx.day || 1))})</span>
          <strong class="num" style="font-size:17px;">${esc(formatMoney(fx.amount, fx.currency || mainCur, hide, lang))}</strong>
        </div>
        <div class="muted" style="font-size:12px;">${fx.lastAppliedDate ? `${esc(t('date', {}, lang))}: ${esc(fx.lastAppliedDate)}` : ''}</div>
      </article>
    `;
  }).join('');
}

function renderGoalsTab(mainCur, hide, lang) {
  const listEl = $('goalsList');
  if (!listEl) return;
  const accMap = Object.fromEntries(appState.accounts.map((a) => [a.id, a]));

  if (appState.goals.length === 0) {
    listEl.innerHTML = `<div class="card muted" style="text-align:center;">—</div>`;
    return;
  }

  listEl.innerHTML = appState.goals.map((g) => {
    const target = Math.max(1, Number(g.target) || 1);
    const saved = Number(g.saved) || 0;
    const pct = Math.min(100, Math.round((saved / target) * 100));
    return `
      <article class="card stack">
        <div class="row-between">
          <div>
            <div style="font-weight:700;font-size:16px;">🎯 ${esc(g.name)}</div>
            ${g.accountId ? `<div class="muted">${esc(t('linked_account', {}, lang))}: ${esc(accMap[g.accountId]?.name || '')}</div>` : ''}
          </div>
          <button type="button" class="btn btn-sm btn-outline" data-edit-goal="${esc(g.id)}">${esc(t('edit', {}, lang))}</button>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%;"></div>
        </div>
        <div class="row-between" style="font-size:13px;">
          <span class="num"><strong>${esc(formatMoney(saved, mainCur, hide, lang))}</strong> / ${esc(formatMoney(target, mainCur, hide, lang))}</span>
          <span class="badge badge-ok num">${pct}%</span>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-dep-goal="${esc(g.id)}">${esc(t('deposit_budget', {}, lang))}</button>
      </article>
    `;
  }).join('');
}

function renderCalendarTab(s, mainCur, hide, lang) {
  renderCalendar($('calendarBox'), {
    month: appState.selectedMonth,
    income: s.income,
    dailyLimit: s.income > 0 ? round2(s.income / daysInMonth(appState.selectedMonth)) : 0,
    transactions: appState.transactions,
    debts: appState.debts,
    settings: appState.settings,
    hideNumbers: hide,
    lang,
    onDayClick: (dateIso, dayMeta) => {
      const detailEl = $('calDayDetail');
      if (!detailEl) return;
      const customCats = appState.settings?.customCategories || [];
      const dayTxs = appState.transactions.filter((tx) => tx.date === dateIso);
      const dueList = dayMeta.dueDebts || [];

      detailEl.innerHTML = `
        <div class="list-item" style="flex-direction:column;align-items:stretch;">
          <div class="row-between">
            <strong>${esc(dateIso)}</strong>
            <strong class="num">${esc(formatMoney(dayMeta.spent, mainCur, hide, lang))}</strong>
          </div>
          ${dueList.map((d) => `<div class="err" style="font-size:12.5px;">⏰ ${esc(d.name)}: ${esc(formatMoney(d.remaining, mainCur, hide, lang))}</div>`).join('')}
          ${dayTxs.map((tx) => `
            <div class="row-between" style="font-size:13px;">
              <span>${esc(tx.type === TX_TYPES.TRANSFER ? t('transfer', {}, lang) : cn(tx.category, customCats, lang))}${tx.note ? ` · ${esc(tx.note)}` : ''}</span>
              <span class="num">${esc(formatMoney(tx.amount, tx.currency || mainCur, hide, lang))}</span>
            </div>
          `).join('') || `<div class="muted">${esc(t('no_spend_day', {}, lang))}</div>`}
        </div>
      `;
    }
  });

  const archEl = $('archiveList');
  if (archEl) {
    const sorted = appState.archive.slice().sort((a, b) => String(b.month).localeCompare(String(a.month)));
    archEl.innerHTML = sorted.length === 0
      ? `<div class="muted">—</div>`
      : sorted.map((a) => `
          <div class="list-item">
            <div>
              <strong>${esc(a.month)}</strong>
              <div class="muted">${esc(t('income', {}, lang))}: <span class="num">${esc(formatMoney(a.income, mainCur, hide, lang))}</span></div>
            </div>
            <div style="text-align:end;">
              <div class="num" style="font-weight:700;">${esc(t('spent', {}, lang))}: ${esc(formatMoney(a.spent, mainCur, hide, lang))}</div>
              ${typeof a.netWorth === 'number' ? `<div class="muted num">${esc(t('net_worth', {}, lang))}: ${esc(formatMoney(a.netWorth, mainCur, hide, lang))}</div>` : ''}
            </div>
          </div>
        `).join('');
  }
}

function renderSettingsTab(customCats, hide, lang) {
  const settings = appState.settings;
  if (!settings) return;

  if ($('selLang')) $('selLang').value = lang;
  if ($('selTheme')) $('selTheme').value = appState.theme;
  if ($('selCurrency')) $('selCurrency').value = settings.currency;
  if ($('inpPayday')) $('inpPayday').value = String(settings.payday);
  if ($('inpDebtPay')) $('inpDebtPay').value = String(settings.debtMonthlyPay);
  if ($('inpCarrySalary')) $('inpCarrySalary').checked = settings.autoCarryForwardIncome !== false;
  if ($('splitNec')) $('splitNec').value = String(settings.split[0]);
  if ($('splitSav')) $('splitSav').value = String(settings.split[1]);
  if ($('splitPer')) $('splitPer').value = String(settings.split[2]);

  // Exchange rates grid
  const ratesGrid = $('ratesGrid');
  if (ratesGrid) {
    ratesGrid.innerHTML = CURRENCY_CODES.filter((c) => c !== 'MAD').map((code) => `
      <div class="field" style="margin-bottom:0;">
        <label for="rate_${esc(code)}">1 ${esc(code)} = MAD</label>
        <input id="rate_${esc(code)}" data-rate-code="${esc(code)}" type="number" min="0.001" step="any" value="${esc(settings.exchangeRates?.[code] ?? DEFAULT_EXCHANGE_RATES[code])}" />
      </div>
    `).join('');
  }

  // Custom categories badges
  const customWrap = $('customCatsList');
  if (customWrap) {
    customWrap.innerHTML = customCats.map((c) => `
      <span class="badge">
        ${esc(cn(c.key, customCats, lang))}
        <button type="button" data-del-cat="${esc(c.key)}" style="min-height:20px;padding:0 4px;font-weight:700;" aria-label="Delete">×</button>
      </span>
    `).join('');
  }

  // Category Caps inputs
  const capsWrap = $('capsList');
  if (capsWrap) {
    capsWrap.innerHTML = getAllSelectableCategories().map((c) => `
      <div class="field" style="margin-bottom:0;">
        <label for="cap_${esc(c.key)}">${esc(c.icon)} ${esc(cn(c.key, customCats, lang))}</label>
        <input id="cap_${esc(c.key)}" data-cap-key="${esc(c.key)}" type="number" min="0" step="any" value="${esc(settings.caps?.[c.key] || '')}" placeholder="0" />
      </div>
    `).join('');
  }

  // Cloud user display
  const cloudInfo = $('cloudUserInfo');
  if (cloudInfo) {
    cloudInfo.textContent = appState.cloudUser
      ? `${appState.cloudUser.displayName || ''} (${appState.cloudUser.email || ''})`
      : t('sync_off', {}, lang);
  }
  if ($('bGoogleAuth')) $('bGoogleAuth').hidden = Boolean(appState.cloudUser);
  if ($('bSyncNow')) $('bSyncNow').hidden = !appState.cloudUser;
  if ($('bSignOut')) $('bSignOut').hidden = !appState.cloudUser;
}

async function refreshSecurityButtons() {
  const [hasPin, bioAvail, bioOn] = await Promise.all([
    hasPinLock(),
    isBiometricAvailable(),
    hasBiometricEnabled()
  ]);

  if ($('bSetPin')) $('bSetPin').hidden = hasPin;
  if ($('bChangePin')) $('bChangePin').hidden = !hasPin;
  if ($('bDisablePin')) $('bDisablePin').hidden = !hasPin;
  if ($('bToggleBio')) {
    $('bToggleBio').hidden = !(hasPin && bioAvail);
    if (hasPin && bioAvail) {
      $('bToggleBio').textContent = `${t('biometric_unlock')} (${bioOn ? 'ON' : 'OFF'})`;
    }
  }
}

function updateSyncBadge({ status }) {
  appState.syncStatus = status;
  const badge = $('syncBadge');
  const txt = $('syncStatusTxt');
  if (!badge || !txt) return;

  const keyMap = { ok: 'sync_ok', sy: 'sync_sy', off: 'sync_off', err: 'sync_err', na: 'sync_off' };
  txt.textContent = t(keyMap[status] || 'sync_off');
  badge.className = `badge ${status === 'ok' ? 'badge-ok' : (status === 'err' ? 'badge-err' : (status === 'sy' ? 'badge-warn' : ''))}`;
}

// ---------------- Tab Navigation ----------------

function switchTab(tabId) {
  appState.activeTab = tabId;
  document.querySelectorAll('.view').forEach((v) => {
    v.hidden = v.id !== `view-${tabId}`;
  });
  document.querySelectorAll('#nav .nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
}

// ---------------- Lock Screen & Biometric Flow ----------------

function updatePinDots() {
  const dots = $('pinDots')?.querySelectorAll('.pin-dot') || [];
  dots.forEach((dot, idx) => {
    dot.classList.toggle('filled', idx < appState.pinBuffer.length);
  });
}

async function updateLockoutBanner() {
  const status = await getLockoutStatus();
  const banner = $('lockBanner');
  if (!banner) return status;

  if (appState.lockoutTimer) {
    clearInterval(appState.lockoutTimer);
    appState.lockoutTimer = null;
  }

  if (status.isLocked) {
    banner.hidden = false;
    banner.textContent = t('pin_locked', { c: status.remainingSeconds });
    appState.lockoutTimer = setInterval(async () => {
      const next = await getLockoutStatus();
      if (!next.isLocked) {
        banner.hidden = true;
        clearInterval(appState.lockoutTimer);
        appState.lockoutTimer = null;
      } else {
        banner.textContent = t('pin_locked', { c: next.remainingSeconds });
      }
    }, 1000);
  } else {
    banner.hidden = true;
  }
  return status;
}

async function submitPinUnlock(pinStr) {
  const errEl = $('lockErr');
  const res = await verifyPin(pinStr);
  appState.pinBuffer = '';
  updatePinDots();

  if (res.ok && res.key) {
    appState.cryptoKey = res.key;
    appState.unlocked = true;
    if (errEl) errEl.textContent = '';
    $('lock').hidden = true;
    await onAppUnlocked();
    return;
  }

  if (res.locked) {
    await updateLockoutBanner();
    if (errEl) errEl.textContent = t('pin_locked', { c: res.remainingSeconds || 30 });
  } else {
    if (errEl) errEl.textContent = t('wrong_pin');
  }
}

async function attemptBiometricUnlock() {
  const res = await bioUnlock();
  if (res.ok && res.key) {
    appState.cryptoKey = res.key;
    appState.unlocked = true;
    $('lock').hidden = true;
    await onAppUnlocked();
  } else if (!res.cancelled && res.error) {
    if ($('lockErr')) $('lockErr').textContent = t('bio_failed');
  }
}

// ---------------- Modals: Transaction, Account, Envelope, Debt, Fixed, Goal, Voice, PIN ----------------

function updateTxModalFields() {
  const type = appState.editingTxType;
  document.querySelectorAll('[data-txtype]').forEach((b) => {
    b.classList.toggle('active', b.dataset.txtype === type);
  });

  const isTransfer = type === TX_TYPES.TRANSFER;
  const isIncome = type === TX_TYPES.INCOME;

  if ($('txToAccWrap')) $('txToAccWrap').hidden = !isTransfer;
  if ($('txTargetAmtWrap')) $('txTargetAmtWrap').hidden = !isTransfer;
  if ($('txCatWrap')) $('txCatWrap').hidden = isTransfer || isIncome;
  if ($('txExpenseOpts')) $('txExpenseOpts').hidden = isTransfer || isIncome;
  if ($('txIncomeOpts')) $('txIncomeOpts').hidden = !isIncome;
  if ($('txAccLabel')) $('txAccLabel').textContent = t(isTransfer ? 'from_account' : 'account');
}

function openTxModal(txId = null, defaultType = TX_TYPES.EXPENSE) {
  const existing = txId ? appState.transactions.find((x) => x.id === txId) : null;
  appState.editingTxId = existing ? existing.id : null;
  appState.editingTxType = existing ? existing.type : defaultType;
  appState.pendingReceiptFile = null;
  appState.pendingReceiptClear = false;

  const settings = appState.settings;
  populateAccountSelect($('txAcc'), existing?.accountId || settings?.lastAccountId || 'acc_cash');
  populateAccountSelect($('txToAcc'), existing?.toAccountId || appState.accounts.find((a) => a.id !== ($('txAcc')?.value))?.id || 'acc_bank');
  populateCategorySelect($('txCat'), existing?.category || 'التقدية');

  $('mTxTitle').textContent = t(existing ? 'edit_expense' : 'add_expense');
  $('txAmt').value = existing ? String(existing.amount) : '';
  $('txCur').value = existing?.currency || settings?.currency || 'MAD';
  $('txTargetAmt').value = existing?.targetAmount != null ? String(existing.targetAmount) : '';
  $('txDate').value = existing?.date || todayIso();
  $('txNote').value = existing?.note || '';
  $('txCarryForward').checked = existing ? Boolean(existing.carryForward) : true;
  $('txSplit50').checked = false;
  $('txSplitPersonWrap').hidden = true;
  $('txSplitPerson').value = '';
  $('bDeleteTx').hidden = !existing;

  const recImg = existing?.localReceiptData || existing?.receiptUrl || existing?.receiptImg || '';
  $('txReceiptInput').value = '';
  if (recImg) {
    $('txReceiptPreview').src = recImg;
    $('txReceiptPreview').hidden = false;
    $('bClearReceipt').hidden = false;
  } else {
    $('txReceiptPreview').hidden = true;
    $('bClearReceipt').hidden = true;
  }

  updateTxModalFields();
  openModal('mTx');
  setTimeout(() => $('txAmt')?.focus(), 50);
}

async function saveTxModal() {
  const amt = round2(Number(nd($('txAmt').value)) || 0);
  if (amt <= 0) {
    showToast(t('amount'));
    return;
  }

  const type = appState.editingTxType;
  const currency = $('txCur').value;
  const accountId = $('txAcc').value;
  const toAccountId = type === TX_TYPES.TRANSFER ? $('txToAcc').value : null;
  const targetAmtRaw = $('txTargetAmt').value ? Number(nd($('txTargetAmt').value)) : null;
  const category = type === TX_TYPES.TRANSFER ? 'transfer' : (type === TX_TYPES.INCOME ? 'salary' : $('txCat').value);
  const date = $('txDate').value || todayIso();
  const note = $('txNote').value.trim();

  if (type === TX_TYPES.TRANSFER && accountId === toAccountId) {
    showToast(t('same_account_err'));
    return;
  }

  let savedTxId = appState.editingTxId;

  if (savedTxId) {
    const existing = await db.transactions.get(savedTxId);
    if (existing) {
      const updated = {
        ...existing,
        type,
        amount: amt,
        currency,
        category: type === TX_TYPES.TRANSFER ? 'transfer' : (type === TX_TYPES.INCOME ? 'salary' : normalizeCategoryKey(category)),
        date,
        month: date.slice(0, 7),
        note,
        accountId,
        toAccountId,
        targetAmount: type === TX_TYPES.TRANSFER ? targetAmtRaw : null,
        carryForward: type === TX_TYPES.INCOME ? Boolean($('txCarryForward').checked) : false,
        updatedAt: Date.now()
      };
      if (appState.pendingReceiptClear) {
        updated.receiptUrl = null;
        updated.receiptImg = null;
        updated.localReceiptData = null;
      }
      await db.transactions.put(updated);
    }
  } else {
    const splitPerson = type === TX_TYPES.EXPENSE && $('txSplit50').checked ? $('txSplitPerson').value.trim() : '';
    const created = await recordTransaction({
      type,
      amount: amt,
      currency,
      category,
      date,
      note,
      accountId,
      toAccountId,
      targetAmount: targetAmtRaw,
      splitPerson: splitPerson || null,
      carryForward: type === TX_TYPES.INCOME ? Boolean($('txCarryForward').checked) : false
    });
    savedTxId = created.id;
  }

  if (savedTxId && appState.pendingReceiptFile) {
    const upRes = await attachAndUploadReceipt(savedTxId, appState.pendingReceiptFile);
    if (upRes.queued) {
      showToast(t('receipt_queued'));
    }
  }

  closeAllModals();
  await reloadDataFromDb();
  renderAll();
  scheduleSync();
  showToast(t('saved_toast'));
}

async function deleteTransactionWithUndo(txId) {
  const existing = await db.transactions.get(txId);
  if (!existing) return;

  await db.transactions.delete(txId);
  await markSoftDeleted('transactions', txId);
  await reloadDataFromDb();
  renderAll();

  showToast(t('deleted_toast'), async () => {
    await db.transactions.put({ ...existing, updatedAt: Date.now() });
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
  });
}

function openAccountModal(accId = null) {
  const existing = accId ? appState.accounts.find((a) => a.id === accId) : null;
  appState.editingAccId = existing ? existing.id : null;
  $('mAccTitle').textContent = t(existing ? 'edit_account' : 'add_account');
  $('accName').value = existing?.name || '';
  $('accType').value = existing?.type || 'bank';
  $('accCur').value = existing?.currency || appState.settings?.currency || 'MAD';
  $('accInitBal').value = existing ? String(existing.initialBalance || 0) : '0';
  $('bDeleteAcc').hidden = !existing || existing.id === 'acc_cash' || existing.id === 'acc_bank';
  openModal('mAcc');
}

function openEnvelopeTransferModal() {
  populateCategorySelect($('envFrom'));
  populateCategorySelect($('envTo'));
  if ($('envTo').options.length > 1) {
    $('envTo').selectedIndex = 1;
  }
  $('envTransAmt').value = '';
  openModal('mEnvTransfer');
}

function openDebtModal(id = null, isLent = false) {
  const list = isLent ? appState.lent : appState.debts;
  const existing = id ? list.find((d) => d.id === id) : null;
  appState.editingDebtId = existing ? existing.id : null;
  appState.editingDebtIsLent = isLent;

  $('mDebtTitle').textContent = t(isLent ? 'add_lent' : 'add_debt');
  $('dbtName').value = existing?.name || '';
  $('dbtTotal').value = existing ? String(existing.total) : '';
  $('dbtPaid').value = existing ? String(existing.paid || 0) : '0';
  $('dbtDue').value = existing?.due || '';
  $('dbtNote').value = existing?.note || '';
  $('bDeleteDebt').hidden = !existing;
  openModal('mDebt');
}

function openDebtPayModal(id, isLent = false) {
  const list = isLent ? appState.lent : appState.debts;
  const item = list.find((d) => d.id === id);
  if (!item) return;

  appState.payingDebtId = id;
  appState.payingDebtIsLent = isLent;
  const rem = round2(Math.max(0, (Number(item.total) || 0) - (Number(item.paid) || 0)));

  $('mDebtPayTitle').textContent = `${t(isLent ? 'receive_payment' : 'pay_debt')}: ${item.name}`;
  $('dbtPayAmt').value = String(rem);
  populateAccountSelect($('dbtPayAcc'), appState.settings?.lastAccountId || 'acc_cash');
  $('dbtPayDate').value = todayIso();
  openModal('mDebtPay');
}

function openFixedModal(id = null) {
  const existing = id ? appState.fixed.find((f) => f.id === id) : null;
  appState.editingFixedId = existing ? existing.id : null;

  $('fxName').value = existing?.name || '';
  $('fxAmt').value = existing ? String(existing.amount) : '';
  $('fxCur').value = existing?.currency || appState.settings?.currency || 'MAD';
  populateCategorySelect($('fxCat'), existing?.category || 'فواتير وتعبئة');
  populateAccountSelect($('fxAcc'), existing?.accountId || 'acc_bank');
  $('fxRecurrence').value = existing?.recurrence || 'monthly';
  $('fxDay').value = existing ? String(existing.day ?? 1) : '1';
  $('fxStart').value = existing?.startDate || todayIso();
  $('bDeleteFixed').hidden = !existing;
  openModal('mFixed');
}

function openGoalModal(id = null) {
  const existing = id ? appState.goals.find((g) => g.id === id) : null;
  appState.editingGoalId = existing ? existing.id : null;

  $('glName').value = existing?.name || '';
  $('glTarget').value = existing ? String(existing.target) : '';
  $('glSaved').value = existing ? String(existing.saved || 0) : '0';
  populateAccountSelect($('glAcc'), existing?.accountId || '', 'none');
  $('bDeleteGoal').hidden = !existing;
  openModal('mGoal');
}

function openGoalDepositModal(id) {
  const goal = appState.goals.find((g) => g.id === id);
  if (!goal) return;
  appState.depositingGoalId = id;
  $('glDepAmt').value = '';
  populateAccountSelect($('glDepAcc'), appState.settings?.lastAccountId || 'acc_cash');
  $('glDepDate').value = todayIso();
  openModal('mGoalDeposit');
}

function openPinConfigModal(mode) {
  appState.pinModalMode = mode;
  $('mPinErr').textContent = '';
  $('pinCurrentInput').value = '';
  $('pinNewInput').value = '';
  $('pinConfirmInput').value = '';

  $('pinCurrentWrap').hidden = mode === 'set';
  $('pinNewWrap').hidden = mode === 'disable';
  $('pinConfirmWrap').hidden = mode === 'disable';

  const titleKey = mode === 'set' ? 'set_pin' : (mode === 'change' ? 'change_pin' : 'disable_pin');
  $('mPinTitle').textContent = t(titleKey);
  openModal('mPin');
}

// ---------------- Voice Entry Modal & Parser ----------------

function renderVoicePreview(spokenText) {
  const customCats = appState.settings?.customCategories || [];
  const mainCur = appState.settings?.currency || 'MAD';
  const lang = getLang();
  const items = voiceItems(spokenText, customCats);
  appState.voiceParsed = items;

  const listEl = $('voicePreviewList');
  if (listEl) {
    if (!spokenText.trim()) {
      listEl.innerHTML = '';
    } else if (items.length === 0) {
      listEl.innerHTML = `<div class="muted">${esc(t('voice_no_match', {}, lang))}</div>`;
    } else {
      listEl.innerHTML = items.map((item) => `
        <div class="list-item">
          <div>
            <strong>${esc(cn(item.cat, customCats, lang))}</strong>
            <div class="muted">${esc(item.note)}</div>
          </div>
          <strong class="num">${esc(formatMoney(item.amount, mainCur, false, lang))}</strong>
        </div>
      `).join('');
    }
  }
  $('bVoiceSave').disabled = items.length === 0;
}

function openVoiceModal(autoListen = false) {
  $('voiceManualInput').value = '';
  appState.voiceParsed = [];
  $('voicePreviewList').innerHTML = '';
  $('bVoiceSave').disabled = true;
  openModal('mVoice');

  if (autoListen && isVoiceSupported()) {
    triggerVoiceListen();
  }
}

function triggerVoiceListen() {
  if (!isVoiceSupported()) {
    showToast(t('voice_unsupported'));
    return;
  }
  if (appState.voiceSession) {
    appState.voiceSession.stop();
    appState.voiceSession = null;
  }

  $('bMic')?.classList.add('listening');
  $('bVoiceListen').textContent = t('voice_listening');

  appState.voiceSession = startVoiceInput({
    lang: getLang(),
    customCategories: appState.settings?.customCategories || [],
    onResult: ({ transcript }) => {
      $('voiceManualInput').value = transcript;
      renderVoicePreview(transcript);
    },
    onError: (err) => {
      showToast(err.message || t('voice_unsupported'));
    },
    onEnd: () => {
      $('bMic')?.classList.remove('listening');
      $('bVoiceListen').textContent = `🎙️ ${t('voice_listen')}`;
      appState.voiceSession = null;
    }
  });
}

// ---------------- Event Listeners & Swipe Gestures ----------------

function attachSwipeGestures() {
  const listEl = $('txList');
  if (!listEl) return;

  let startX = 0;
  let startY = 0;
  let activeRow = null;
  let tracking = false;

  listEl.addEventListener('touchstart', (ev) => {
    if (ev.touches.length !== 1) return;
    const row = ev.target?.closest?.('.tx-row[data-txid]');
    if (!row) return;
    startX = ev.touches[0].clientX;
    startY = ev.touches[0].clientY;
    activeRow = row;
    tracking = true;
  }, { passive: true });

  listEl.addEventListener('touchmove', (ev) => {
    if (!tracking || !activeRow || ev.touches.length !== 1) return;
    const dx = ev.touches[0].clientX - startX;
    const dy = ev.touches[0].clientY - startY;
    if (Math.abs(dy) > Math.abs(dx) * 1.2) {
      tracking = false;
      activeRow.style.transform = '';
      return;
    }
    const clamped = Math.max(-110, Math.min(110, dx));
    activeRow.style.transform = `translateX(${clamped}px)`;
  }, { passive: true });

  listEl.addEventListener('touchend', async (ev) => {
    if (!tracking || !activeRow) return;
    tracking = false;
    const endX = ev.changedTouches[0]?.clientX ?? startX;
    const dx = endX - startX;
    const txId = activeRow.getAttribute('data-txid');
    activeRow.style.transform = '';
    activeRow = null;

    if (!txId || Math.abs(dx) < 75) return;
    if (dx < -75) {
      await deleteTransactionWithUndo(txId);
    } else if (dx > 75) {
      openTxModal(txId);
    }
  }, { passive: true });
}

function handleHashShortcut() {
  if (!appState.ready || !appState.unlocked) return;
  const h = (window.location.hash || '').toLowerCase();
  if (h === '#add') {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    openTxModal();
  } else if (h === '#voice') {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    openVoiceModal(true);
  }
}

function bindEvents() {
  // Lock screen keypad & biometric
  document.querySelectorAll('.pad-key[data-pad]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (appState.pinBuffer.length >= 6) return;
      appState.pinBuffer += btn.dataset.pad;
      updatePinDots();
      if (appState.pinBuffer.length === 6) {
        submitPinUnlock(appState.pinBuffer);
      }
    });
  });

  $('bPinBack')?.addEventListener('click', () => {
    appState.pinBuffer = appState.pinBuffer.slice(0, -1);
    updatePinDots();
  });

  $('bBio')?.addEventListener('click', attemptBiometricUnlock);

  $('bForgotPin')?.addEventListener('click', async () => {
    const res = await reauthenticateForForgotPin();
    if (!res.ok) {
      showToast(res.error === 'NO_SIGNED_IN_USER' ? t('sign_in_google') : t('sync_err'));
      return;
    }
    await clearSecurityLock();
    appState.cryptoKey = null;
    appState.unlocked = true;
    $('lock').hidden = true;
    await onAppUnlocked();
    showToast(t('disable_pin'));
  });

  // Onboarding
  $('obLang')?.addEventListener('change', (ev) => applyLang(ev.target.value));
  $('bObGoogle')?.addEventListener('click', async () => {
    const res = await signInWithGoogle();
    if (!res.ok && res.error) showToast(res.error);
  });
  $('bObFinish')?.addEventListener('click', async () => {
    const lang = $('obLang').value;
    const currency = $('obCur').value;
    const incomeVal = round2(Number(nd($('obIncome').value)) || 0);
    const budgetMode = $('obMode').value;

    applyLang(lang);
    await updateSettings({ currency, budgetMode, income: incomeVal });

    // Update default accounts currency if untouched
    const accs = await db.accounts.toArray();
    for (const a of accs) {
      if (a.isDefault && a.initialBalance === 0) {
        await db.accounts.put({ ...a, currency, updatedAt: Date.now() });
      }
    }

    if (incomeVal > 0) {
      await recordIncome({
        amount: incomeVal,
        currency,
        accountId: 'acc_bank',
        date: todayIso(),
        note: t('income', {}, lang),
        carryForward: true
      });
    }

    await saveUiPrefs({ onboarded: true, lang, sinceDate: todayIso() });
    $('ob').hidden = true;
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
  });

  // Topbar & Navigation
  document.querySelectorAll('#nav .nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('bPrevMonth')?.addEventListener('click', async () => {
    appState.selectedMonth = shiftMonth(appState.selectedMonth, -1);
    await reloadDataFromDb();
    renderAll();
  });

  $('bNextMonth')?.addEventListener('click', async () => {
    appState.selectedMonth = shiftMonth(appState.selectedMonth, 1);
    await reloadDataFromDb();
    renderAll();
  });

  $('bEye')?.addEventListener('click', async () => {
    appState.hideNumbers = !appState.hideNumbers;
    await saveUiPrefs({ hideNumbers: appState.hideNumbers });
    renderAll();
  });

  $('bTheme')?.addEventListener('click', async () => {
    const order = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(appState.theme) + 1) % order.length];
    applyTheme(next);
    await saveUiPrefs({ theme: next });
  });

  // FABs & Dashboard Quick Actions
  $('bAdd')?.addEventListener('click', () => openTxModal(null, TX_TYPES.EXPENSE));
  $('bMic')?.addEventListener('click', () => openVoiceModal(true));
  $('bRecordIncome')?.addEventListener('click', () => openTxModal(null, TX_TYPES.INCOME));
  $('bEditIncome')?.addEventListener('click', () => openTxModal(null, TX_TYPES.INCOME));
  $('bDashTransfer')?.addEventListener('click', () => openTxModal(null, TX_TYPES.TRANSFER));
  $('bDashAccManage')?.addEventListener('click', () => openAccountModal(null));
  $('bViewDueDebts')?.addEventListener('click', () => switchTab('debts'));

  $('bBakNow')?.addEventListener('click', async () => {
    await exportJSON();
    await loadUiPrefs();
    renderAll();
  });

  $('bSnoozeBak')?.addEventListener('click', async () => {
    await saveUiPrefs({ snoozeDate: todayIso() });
    renderAll();
  });

  // Budget mode switch on dashboard
  document.querySelectorAll('.seg-tab[data-bmode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await updateSettings({ budgetMode: btn.dataset.bmode });
      await reloadDataFromDb();
      renderAll();
      scheduleSync();
    });
  });

  // Quick Entry buttons delegation
  $('quickButtons')?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-quick]');
    if (!btn) return;
    const q = (appState.settings?.quickButtons || []).find((x) => x.id === btn.dataset.quick);
    if (!q) return;
    await recordTransaction({
      type: TX_TYPES.EXPENSE,
      amount: q.amt,
      category: q.cat,
      date: todayIso(),
      note: q.nk ? t(q.nk) : q.name,
      accountId: appState.settings?.lastAccountId || 'acc_cash'
    });
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });

  // Filters & Close Month
  $('txSearch')?.addEventListener('input', renderTransactionsList);
  $('txTypeFilter')?.addEventListener('change', renderTransactionsList);
  $('txCatFilter')?.addEventListener('change', renderTransactionsList);
  $('txAccFilter')?.addEventListener('change', renderTransactionsList);

  $('bCloseMonth')?.addEventListener('click', async () => {
    if (!window.confirm(t('close_month_confirm'))) return;
    await closeMonth(appState.selectedMonth);
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });

  // Transactions list buttons delegation
  $('txList')?.addEventListener('click', (ev) => {
    const editBtn = ev.target?.closest?.('[data-edit-tx]');
    if (editBtn) {
      openTxModal(editBtn.dataset.editTx);
      return;
    }
    const recBtn = ev.target?.closest?.('[data-view-receipt]');
    if (recBtn) {
      const tx = appState.transactions.find((x) => x.id === recBtn.dataset.viewReceipt);
      const src = tx?.localReceiptData || tx?.receiptUrl || tx?.receiptImg;
      if (src) {
        $('receiptFullImg').src = src;
        openModal('mReceipt');
      }
    }
  });

  // Transfers & Accounts tab actions
  $('bAddAccount')?.addEventListener('click', () => openAccountModal(null));
  $('bNewTransfer')?.addEventListener('click', () => openTxModal(null, TX_TYPES.TRANSFER));
  $('accountsList')?.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-edit-acc]');
    if (btn) openAccountModal(btn.dataset.editAcc);
  });
  $('transfersList')?.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-edit-tx]');
    if (btn) openTxModal(btn.dataset.editTx);
  });

  // Envelopes tab actions
  $('bEnvTransfer')?.addEventListener('click', openEnvelopeTransferModal);
  $('bRolloverEnv')?.addEventListener('click', async () => {
    const prev = shiftMonth(appState.selectedMonth, -1);
    await rolloverEnvelopes(prev, appState.selectedMonth);
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });
  $('bAutoFundEnv')?.addEventListener('click', async () => {
    const s = appState.summary;
    const cats = getAllSelectableCategories();
    const quotas = s.smartSplit.quotas;
    const countByGrp = {
      necessities: cats.filter((c) => c.group === CATEGORY_GROUPS.NECESSITIES).length || 1,
      debts_savings: cats.filter((c) => c.group === CATEGORY_GROUPS.DEBTS_SAVINGS).length || 1,
      personal: cats.filter((c) => c.group === CATEGORY_GROUPS.PERSONAL).length || 1
    };
    for (const c of cats) {
      const share = round2((quotas[c.group] || 0) / (countByGrp[c.group] || 1));
      await upsertEnvelope({ category: c.key, month: appState.selectedMonth, allocated: share });
    }
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });
  $('envelopesList')?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-env-save]');
    if (!btn) return;
    const catKey = btn.dataset.envSave;
    const inp = [...document.querySelectorAll('[data-env-alloc]')].find((el) => el.dataset.envAlloc === catKey);
    const val = round2(Math.max(0, Number(nd(inp?.value || '0')) || 0));
    await upsertEnvelope({ category: catKey, month: appState.selectedMonth, allocated: val });
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });

  // Debts & Lent tab
  document.querySelectorAll('.seg-tab[data-dkind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.debtTab = btn.dataset.dkind;
      renderDebtsTab(appState.summary, appState.summary.currency, appState.hideNumbers, getLang());
    });
  });
  $('bAddDebt')?.addEventListener('click', () => openDebtModal(null, false));
  $('bAddLent')?.addEventListener('click', () => openDebtModal(null, true));
  $('debtsList')?.addEventListener('click', (ev) => {
    const editBtn = ev.target?.closest?.('[data-edit-debt]');
    if (editBtn) {
      openDebtModal(editBtn.dataset.editDebt, editBtn.dataset.lent === '1');
      return;
    }
    const payBtn = ev.target?.closest?.('[data-pay-debt]');
    if (payBtn) {
      openDebtPayModal(payBtn.dataset.payDebt, payBtn.dataset.lent === '1');
    }
  });

  // Fixed Bills tab
  $('bAddFixed')?.addEventListener('click', () => openFixedModal(null));
  $('bDeductFixed')?.addEventListener('click', async () => {
    const created = await deductFixedForMonth(appState.selectedMonth);
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('auto_deducted_msg', { c: created.length }));
  });
  $('fixedList')?.addEventListener('click', (ev) => {
    const btn = ev.target?.closest?.('[data-edit-fixed]');
    if (btn) openFixedModal(btn.dataset.editFixed);
  });

  // Goals tab
  $('bAddGoal')?.addEventListener('click', () => openGoalModal(null));
  $('goalsList')?.addEventListener('click', (ev) => {
    const editBtn = ev.target?.closest?.('[data-edit-goal]');
    if (editBtn) {
      openGoalModal(editBtn.dataset.editGoal);
      return;
    }
    const depBtn = ev.target?.closest?.('[data-dep-goal]');
    if (depBtn) openGoalDepositModal(depBtn.dataset.depGoal);
  });

  // Calendar & Exports tab
  $('bExportPdf')?.addEventListener('click', () => generatePdfReport({
    month: appState.selectedMonth,
    hideNumbers: appState.hideNumbers
  }));
  $('bExportXlsx')?.addEventListener('click', async () => {
    try {
      await exportXLSX({ month: appState.selectedMonth });
    } catch (err) {
      showToast(err?.message || 'XLSX export failed');
    }
  });
  $('bExportCsv')?.addEventListener('click', () => exportCSV({ month: appState.selectedMonth }));
  $('bExportXlsx2')?.addEventListener('click', () => $('bExportXlsx').click());
  $('bExportCsv2')?.addEventListener('click', () => $('bExportCsv').click());

  // Settings Tab
  $('selLang')?.addEventListener('change', async (ev) => {
    const nextLang = applyLang(ev.target.value);
    await saveUiPrefs({ lang: nextLang });
    renderAll();
  });
  $('selTheme')?.addEventListener('change', async (ev) => {
    applyTheme(ev.target.value);
    await saveUiPrefs({ theme: ev.target.value });
  });
  $('bResetRates')?.addEventListener('click', async () => {
    await updateSettings({ exchangeRates: { ...DEFAULT_EXCHANGE_RATES } });
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });
  $('bSaveSettings')?.addEventListener('click', async () => {
    const n1 = parseInt($('splitNec').value, 10) || 0;
    const n2 = parseInt($('splitSav').value, 10) || 0;
    const n3 = parseInt($('splitPer').value, 10) || 0;
    if (n1 + n2 + n3 !== 100) {
      showToast(t('split_err'));
      return;
    }

    const exchangeRates = { ...DEFAULT_EXCHANGE_RATES };
    document.querySelectorAll('[data-rate-code]').forEach((inp) => {
      const val = Number(nd(inp.value));
      if (Number.isFinite(val) && val > 0) {
        exchangeRates[inp.dataset.rateCode] = val;
      }
    });

    const caps = {};
    document.querySelectorAll('[data-cap-key]').forEach((inp) => {
      const val = Number(nd(inp.value));
      if (Number.isFinite(val) && val > 0) {
        caps[inp.dataset.capKey] = round2(val);
      }
    });

    await updateSettings({
      currency: $('selCurrency').value,
      payday: Math.min(31, Math.max(1, parseInt($('inpPayday').value, 10) || 1)),
      debtMonthlyPay: Math.max(0, Number(nd($('inpDebtPay').value)) || 0),
      autoCarryForwardIncome: Boolean($('inpCarrySalary').checked),
      split: [n1, n2, n3],
      exchangeRates,
      caps
    });

    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });

  $('bAddCustomCat')?.addEventListener('click', () => {
    $('catAr').value = '';
    $('catFr').value = '';
    openModal('mCat');
  });
  $('bTxNewCat')?.addEventListener('click', () => {
    $('catAr').value = '';
    $('catFr').value = '';
    openModal('mCat');
  });
  $('customCatsList')?.addEventListener('click', async (ev) => {
    const btn = ev.target?.closest?.('[data-del-cat]');
    if (!btn) return;
    const next = (appState.settings?.customCategories || []).filter((c) => c.key !== btn.dataset.delCat);
    await updateSettings({ customCategories: next });
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
  });

  // Cloud & Security Buttons
  $('bGoogleAuth')?.addEventListener('click', async () => {
    const res = await signInWithGoogle();
    if (!res.ok && res.error) showToast(res.error);
  });
  $('bSyncNow')?.addEventListener('click', async () => {
    await syncNow();
    await reloadDataFromDb();
    renderAll();
  });
  $('bSignOut')?.addEventListener('click', signOutUser);

  $('bSetPin')?.addEventListener('click', () => openPinConfigModal('set'));
  $('bChangePin')?.addEventListener('click', () => openPinConfigModal('change'));
  $('bDisablePin')?.addEventListener('click', () => openPinConfigModal('disable'));
  $('bToggleBio')?.addEventListener('click', async () => {
    const bioOn = await hasBiometricEnabled();
    if (bioOn) {
      await disableBiometric();
      showToast(t('saved_toast'));
    } else if (appState.cryptoKey) {
      try {
        await bioRegister(appState.cryptoKey, appState.cloudUser?.email || 'FlousPay');
        showToast(t('saved_toast'));
      } catch (err) {
        showToast(err?.message || t('bio_failed'));
      }
    }
    await refreshSecurityButtons();
  });

  // Backup / Restore / Reset
  $('bExportJson')?.addEventListener('click', async () => {
    await exportJSON();
    await loadUiPrefs();
    renderAll();
    showToast(t('saved_toast'));
  });
  $('bImportJson')?.addEventListener('click', () => $('inpImportJson').click());
  $('inpImportJson')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      await importJSON(file);
      await reloadDataFromDb();
      renderAll();
      scheduleSync();
      showToast(t('saved_toast'));
    } catch (err) {
      showToast(err?.message || 'Import error');
    }
  });
  $('bResetAll')?.addEventListener('click', async () => {
    if (!window.confirm(`${t('reset_all')}?`)) return;
    await db.transaction('rw', [db.accounts, db.transactions, db.envelopes, db.debts, db.lent, db.fixed, db.goals, db.archive], async () => {
      await db.transactions.clear();
      await db.envelopes.clear();
      await db.debts.clear();
      await db.lent.clear();
      await db.fixed.clear();
      await db.goals.clear();
      await db.archive.clear();
    });
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('deleted_toast'));
  });

  // Modals: Close & Backdrop
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', closeAllModals);
  });
  $('modalBackdrop')?.addEventListener('click', (ev) => {
    if (ev.target === $('modalBackdrop')) closeAllModals();
  });

  // Transaction modal interactive controls
  document.querySelectorAll('[data-txtype]').forEach((btn) => {
    btn.addEventListener('click', () => {
      appState.editingTxType = btn.dataset.txtype;
      updateTxModalFields();
    });
  });
  $('txSplit50')?.addEventListener('change', (ev) => {
    $('txSplitPersonWrap').hidden = !ev.target.checked;
  });
  $('txReceiptInput')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    appState.pendingReceiptFile = file;
    appState.pendingReceiptClear = false;
    try {
      const preview = await compressReceiptImage(file, 560, 0.55);
      $('txReceiptPreview').src = preview.dataUrl;
      $('txReceiptPreview').hidden = false;
      $('bClearReceipt').hidden = false;
    } catch (err) {
      showToast(err?.message || 'Image error');
    }
  });
  $('bClearReceipt')?.addEventListener('click', () => {
    appState.pendingReceiptFile = null;
    appState.pendingReceiptClear = true;
    $('txReceiptInput').value = '';
    $('txReceiptPreview').hidden = true;
    $('bClearReceipt').hidden = true;
  });
  $('bSaveTx')?.addEventListener('click', saveTxModal);
  $('bDeleteTx')?.addEventListener('click', async () => {
    const id = appState.editingTxId;
    closeAllModals();
    if (id) await deleteTransactionWithUndo(id);
  });

  // Account Modal Save/Delete
  $('bSaveAcc')?.addEventListener('click', async () => {
    const name = $('accName').value.trim();
    if (!name) return;
    const type = $('accType').value;
    const currency = $('accCur').value;
    const initialBalance = round2(Number(nd($('accInitBal').value)) || 0);

    if (appState.editingAccId) {
      const existing = await db.accounts.get(appState.editingAccId);
      if (existing) {
        await db.accounts.put({ ...existing, name, type, currency, initialBalance, updatedAt: Date.now() });
      }
    } else {
      await createAccount({ name, type, currency, initialBalance });
    }
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });
  $('bDeleteAcc')?.addEventListener('click', async () => {
    if (!appState.editingAccId) return;
    await db.accounts.delete(appState.editingAccId);
    await markSoftDeleted('accounts', appState.editingAccId);
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    showToast(t('deleted_toast'));
  });

  // Envelope Transfer Save
  $('bSaveEnvTransfer')?.addEventListener('click', async () => {
    try {
      await transferBetweenEnvelopes({
        fromCategory: $('envFrom').value,
        toCategory: $('envTo').value,
        month: appState.selectedMonth,
        amount: Number(nd($('envTransAmt').value)) || 0
      });
      closeAllModals();
      await reloadDataFromDb();
      renderAll();
      scheduleSync();
      showToast(t('saved_toast'));
    } catch (err) {
      showToast(err?.message || 'Error');
    }
  });

  // Debt / Lent Modal Save & Payment
  $('bSaveDebt')?.addEventListener('click', async () => {
    const name = $('dbtName').value.trim();
    const total = round2(Math.max(0, Number(nd($('dbtTotal').value)) || 0));
    const paid = round2(Math.min(total, Math.max(0, Number(nd($('dbtPaid').value)) || 0)));
    if (!name || total <= 0) return;

    const table = appState.editingDebtIsLent ? db.lent : db.debts;
    const prefix = appState.editingDebtIsLent ? 'lnt' : 'dbt';
    const record = {
      id: appState.editingDebtId || uid(prefix),
      name,
      total,
      paid,
      due: $('dbtDue').value || '',
      note: $('dbtNote').value.trim(),
      isPaidOff: (total - paid) <= 0.001,
      updatedAt: Date.now()
    };
    await table.put(record);
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });
  $('bDeleteDebt')?.addEventListener('click', async () => {
    if (!appState.editingDebtId) return;
    const col = appState.editingDebtIsLent ? 'lent' : 'debts';
    await db.table(col).delete(appState.editingDebtId);
    await markSoftDeleted(col, appState.editingDebtId);
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    showToast(t('deleted_toast'));
  });

  $('bSaveDebtPay')?.addEventListener('click', async () => {
    const amount = Number(nd($('dbtPayAmt').value)) || 0;
    if (amount <= 0 || !appState.payingDebtId) return;
    const res = await recordDebtPayment({
      isLent: appState.payingDebtIsLent,
      id: appState.payingDebtId,
      amount,
      accountId: $('dbtPayAcc').value,
      date: $('dbtPayDate').value || todayIso()
    });
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    if (res.paidOffNow && !appState.payingDebtIsLent) {
      celebrateDebtPayoff();
    }
    showToast(t('saved_toast'));
  });

  // Fixed Bill Save/Delete
  $('bSaveFixed')?.addEventListener('click', async () => {
    const name = $('fxName').value.trim();
    const amount = round2(Math.max(0, Number(nd($('fxAmt').value)) || 0));
    if (!name || amount <= 0) return;

    const existing = appState.editingFixedId ? await db.fixed.get(appState.editingFixedId) : null;
    await db.fixed.put({
      ...(existing || {}),
      id: appState.editingFixedId || uid('fx'),
      name,
      amount,
      currency: $('fxCur').value,
      category: normalizeCategoryKey($('fxCat').value),
      accountId: $('fxAcc').value,
      recurrence: $('fxRecurrence').value,
      day: Math.min(31, Math.max(0, parseInt($('fxDay').value, 10) || 1)),
      startDate: $('fxStart').value || todayIso(),
      updatedAt: Date.now()
    });
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });
  $('bDeleteFixed')?.addEventListener('click', async () => {
    if (!appState.editingFixedId) return;
    await db.fixed.delete(appState.editingFixedId);
    await markSoftDeleted('fixed', appState.editingFixedId);
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    showToast(t('deleted_toast'));
  });

  // Goal Save / Delete / Deposit
  $('bSaveGoal')?.addEventListener('click', async () => {
    const name = $('glName').value.trim();
    const target = round2(Math.max(1, Number(nd($('glTarget').value)) || 0));
    const saved = round2(Math.max(0, Number(nd($('glSaved').value)) || 0));
    if (!name || target <= 0) return;

    await db.goals.put({
      id: appState.editingGoalId || uid('gol'),
      name,
      target,
      saved,
      accountId: $('glAcc').value || null,
      updatedAt: Date.now()
    });
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });
  $('bDeleteGoal')?.addEventListener('click', async () => {
    if (!appState.editingGoalId) return;
    await db.goals.delete(appState.editingGoalId);
    await markSoftDeleted('goals', appState.editingGoalId);
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    showToast(t('deleted_toast'));
  });
  $('bSaveGoalDep')?.addEventListener('click', async () => {
    const amount = Number(nd($('glDepAmt').value)) || 0;
    if (amount <= 0 || !appState.depositingGoalId) return;
    const res = await depositToGoal({
      goalId: appState.depositingGoalId,
      amount,
      fromAccountId: $('glDepAcc').value,
      date: $('glDepDate').value || todayIso()
    });
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    if (res.goalReached) celebrateDebtPayoff();
    showToast(t('saved_toast'));
  });

  // Custom Category Save
  $('bSaveCat')?.addEventListener('click', async () => {
    const ar = $('catAr').value.trim();
    const fr = $('catFr').value.trim();
    const grp = $('catGrp').value;
    if (!ar && !fr) return;
    const newCat = { key: uid('c'), ar: ar || fr, fr: fr || ar, grp };
    const next = [...(appState.settings?.customCategories || []), newCat];
    await updateSettings({ customCategories: next });
    closeAllModals();
    await reloadDataFromDb();
    populateCategorySelect($('txCat'), newCat.key);
    renderAll();
    scheduleSync();
    showToast(t('saved_toast'));
  });

  // Voice Entry Modal controls
  $('voiceManualInput')?.addEventListener('input', (ev) => renderVoicePreview(ev.target.value));
  $('bVoiceListen')?.addEventListener('click', triggerVoiceListen);
  $('bVoiceSave')?.addEventListener('click', async () => {
    if (!appState.voiceParsed.length) return;
    const accountId = appState.settings?.lastAccountId || 'acc_cash';
    const date = todayIso();
    for (const item of appState.voiceParsed) {
      await recordTransaction({
        type: TX_TYPES.EXPENSE,
        amount: item.amount,
        category: item.cat,
        date,
        note: item.note,
        accountId
      });
    }
    const count = appState.voiceParsed.length;
    closeAllModals();
    await reloadDataFromDb();
    renderAll();
    scheduleSync();
    showToast(t('voice_added', { c: count }));
  });

  // PIN Configuration Modal
  $('bSavePin')?.addEventListener('click', async () => {
    const errEl = $('mPinErr');
    const mode = appState.pinModalMode;
    const cur = nd($('pinCurrentInput').value);
    const p1 = nd($('pinNewInput').value);
    const p2 = nd($('pinConfirmInput').value);

    if (mode === 'disable') {
      const res = await disablePinLock(cur);
      if (!res.ok) {
        errEl.textContent = res.locked ? t('pin_locked', { c: res.remainingSeconds }) : t('wrong_pin');
        return;
      }
      appState.cryptoKey = null;
      closeAllModals();
      await refreshSecurityButtons();
      showToast(t('saved_toast'));
      return;
    }

    if (p1.length < 6) {
      errEl.textContent = t('pin_too_short');
      return;
    }
    if (p1 !== p2) {
      errEl.textContent = t('pin_mismatch');
      return;
    }

    if (mode === 'set') {
      appState.cryptoKey = await setupPinLock(p1);
    } else {
      const res = await changePinLock(cur, p1);
      if (!res.ok) {
        errEl.textContent = res.locked ? t('pin_locked', { c: res.remainingSeconds }) : t('wrong_pin');
        return;
      }
      appState.cryptoKey = res.key;
    }

    closeAllModals();
    await refreshSecurityButtons();
    scheduleSync();
    showToast(t('saved_toast'));
  });

  // Toast Undo Button
  $('bToastUndo')?.addEventListener('click', async () => {
    const fn = appState.undoAction;
    appState.undoAction = null;
    $('toast').hidden = true;
    if (typeof fn === 'function') await fn();
  });

  // Desktop Keyboard Shortcuts (N, V, Escape, and numeric PIN typing when locked)
  window.addEventListener('keydown', (ev) => {
    if (!$('lock').hidden) {
      if (/^[0-9]$/.test(ev.key) && appState.pinBuffer.length < 6) {
        appState.pinBuffer += ev.key;
        updatePinDots();
        if (appState.pinBuffer.length === 6) submitPinUnlock(appState.pinBuffer);
      } else if (ev.key === 'Backspace') {
        appState.pinBuffer = appState.pinBuffer.slice(0, -1);
        updatePinDots();
      }
      return;
    }

    if (ev.key === 'Escape' && isModalOpen()) {
      closeAllModals();
      return;
    }

    if (!$('ob').hidden || isModalOpen()) return;
    const tag = (ev.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || ev.target?.isContentEditable) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

    if (ev.key === 'n' || ev.key === 'N') {
      ev.preventDefault();
      openTxModal();
    } else if (ev.key === 'v' || ev.key === 'V') {
      ev.preventDefault();
      openVoiceModal(true);
    }
  });

  window.addEventListener('hashchange', handleHashShortcut);
  attachSwipeGestures();
}

// ---------------- Boot Sequence ----------------

async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('./sw.js');
    } catch (err) {
      console.warn('[SW] Registration skipped:', err?.message || err);
    }
  }
}

async function onAppUnlocked() {
  await loadUiPrefs();

  const curMonth = currentMonthIso();
  const [fixedCreated, salaryCreated] = await Promise.all([
    autoFixed(todayIso()),
    applyMonthlySalaryCarryForward(curMonth)
  ]);

  await reloadDataFromDb();
  renderAll();
  await refreshSecurityButtons();

  // Check onboarding
  const hasAnyData = appState.transactions.length > 0 || (appState.settings?.income || 0) > 0;
  if (!appState.uiPrefs.onboarded && !hasAnyData) {
    $('obLang').value = getLang();
    $('obCur').value = appState.settings?.currency || 'MAD';
    $('ob').hidden = false;
  }

  if (fixedCreated.length > 0) {
    showToast(t('auto_deducted_msg', { c: fixedCreated.length }));
  } else if (salaryCreated.length > 0) {
    showToast(t('saved_toast'));
  }

  // Initialize Firebase Real-Time Sync
  await initCloudSync({
    getCryptoKey: () => appState.cryptoKey,
    onStatusChange: updateSyncBadge,
    onAuthChange: (user) => {
      appState.cloudUser = user;
      renderSettingsTab(appState.settings?.customCategories || [], appState.hideNumbers, getLang());
    },
    onDataChange: async () => {
      await reloadDataFromDb();
      renderAll();
    },
    onAccountSwitchConfirm: () => new Promise((resolve) => {
      openModal('mSyncSwitch');
      const cleanup = (choice) => {
        $('bSwitchMerge').onclick = null;
        $('bSwitchReplace').onclick = null;
        closeAllModals();
        resolve(choice);
      };
      $('bSwitchMerge').onclick = () => cleanup(true);
      $('bSwitchReplace').onclick = async () => {
        await db.transaction('rw', [db.accounts, db.transactions, db.envelopes, db.debts, db.lent, db.fixed, db.goals, db.archive], async () => {
          await db.transactions.clear();
          await db.envelopes.clear();
          await db.debts.clear();
          await db.lent.clear();
          await db.fixed.clear();
          await db.goals.clear();
          await db.archive.clear();
        });
        cleanup(true);
      };
    })
  });

  appState.ready = true;
  handleHashShortcut();
}

async function boot() {
  // 1. Register Service Worker & load translations
  await Promise.all([
    registerServiceWorker(),
    loadLocales()
  ]);

  // 2. Database schema migrations + v11.1 localStorage migration
  await initDatabase();
  const prefs = await loadUiPrefs();

  // 3. Apply language & RTL/LTR direction immediately
  applyLang(prefs.lang || getLang());
  bindEvents();

  // 4. Enforce PIN lock & auto-trigger biometric prompt when configured
  const pinEnabled = await hasPinLock();
  if (pinEnabled) {
    const bioEnabled = await hasBiometricEnabled();
    const bioAvail = await isBiometricAvailable();
    if ($('bBio')) $('bBio').hidden = !(bioEnabled && bioAvail);

    $('lock').hidden = false;
    await updateLockoutBanner();

    if (bioEnabled && bioAvail) {
      setTimeout(attemptBiometricUnlock, 180);
    }
  } else {
    appState.unlocked = true;
    await onAppUnlocked();
  }
}

boot().catch((err) => {
  console.error('[FlousPay v12 Boot Error]', err);
});
