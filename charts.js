/**
 * FlousPay v12.0 — Dependency-Free SVG Visualizations, Financial Calendar & Export Engines
 * Native ES Module (flat root structure).
 *
 * Includes:
 * 1. Hand-Crafted SVG Charts: Donut, Forced-LTR Sankey, 12-Month Cash Flow & Net Worth, Confetti Canvas
 * 2. 7-Column Monday-First Financial Calendar (zero-spend green, over-limit red, debt due dates)
 * 3. Exports & Backups: Print-ready PDF HTML, SheetJS ESM (.xlsx), UTF-8 BOM CSV, full JSON export/import
 */

import {
  CATEGORY_GROUPS,
  CATEGORY_PALETTE,
  DEFAULT_EXCHANGE_RATES,
  DEFAULT_FINANCIAL_SETTINGS,
  GROUP_COLORS,
  TX_TYPES,
  getCategoryColor,
  normalizeCategoryKey
} from './constants.js';
import {
  db,
  exportAllStores,
  restoreAllStores,
  createPreMigrationBackup
} from './db.js';
import {
  convertCurrency,
  computeAllAccountBalances,
  computeCashFlow,
  computeMonthSummary,
  computeNetWorth,
  currentMonthIso,
  daysInMonth,
  getCategoryGroup,
  getSettings,
  round2,
  shiftMonth,
  todayIso,
  uid
} from './finance.js';
import {
  cn,
  currencyLabel,
  formatMoney,
  formatNumber,
  getDirection,
  getLang,
  groupLabel,
  t,
  weekdayShort
} from './i18n.js';

const SHEETJS_ESM_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs';

// ---------------- DOM, Escape & SVG Utilities ----------------

function resolveArgs(containerOrOptions, maybeOptions) {
  const isDom = typeof HTMLElement !== 'undefined' && containerOrOptions instanceof HTMLElement;
  if (isDom) {
    return { container: containerOrOptions, opts: maybeOptions || {} };
  }
  const opts = (containerOrOptions && typeof containerOrOptions === 'object') ? containerOrOptions : {};
  return { container: opts.container || null, opts };
}

function escHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad)
  };
}

function describeDonutArc(cx, cy, rOuter, rInner, startAngle, endAngle) {
  const span = endAngle - startAngle;
  if (span >= 359.99) {
    // Full circle rendered via two 180-degree arcs
    const mid = startAngle + 180;
    return `${describeDonutArc(cx, cy, rOuter, rInner, startAngle, mid)} ${describeDonutArc(cx, cy, rOuter, rInner, mid, startAngle + 359.98)}`;
  }

  const outerStart = polarToCartesian(cx, cy, rOuter, startAngle);
  const outerEnd = polarToCartesian(cx, cy, rOuter, endAngle);
  const innerEnd = polarToCartesian(cx, cy, rInner, endAngle);
  const innerStart = polarToCartesian(cx, cy, rInner, startAngle);
  const largeArc = span > 180 ? 1 : 0;

  return [
    `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    'Z'
  ].join(' ');
}

function triggerBlobDownload(blob, filename) {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return false;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 1500);
  return true;
}

// ---------------- 1A. Category Donut Chart (SVG) ----------------

export function renderDonutChart(containerOrOptions, maybeOptions) {
  const { container, opts } = resolveArgs(containerOrOptions, maybeOptions);
  const lang = opts.lang || getLang();
  const mainCur = opts.currency || 'MAD';
  const rates = opts.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const customCategories = opts.customCategories || [];
  const hideNumbers = Boolean(opts.hideNumbers);

  // Build category map either from `byCategory` or raw `transactions`
  const totals = {};
  if (opts.byCategory && typeof opts.byCategory === 'object') {
    for (const [k, v] of Object.entries(opts.byCategory)) {
      const amt = round2(Number(v) || 0);
      if (amt > 0) {
        const nk = normalizeCategoryKey(k);
        totals[nk] = round2((totals[nk] || 0) + amt);
      }
    }
  } else if (Array.isArray(opts.transactions)) {
    for (const tx of opts.transactions) {
      if (!tx || tx.type !== TX_TYPES.EXPENSE) continue;
      if (opts.month && (tx.month || tx.date?.slice(0, 7)) !== opts.month) continue;
      const amt = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
      if (amt > 0) {
        const nk = normalizeCategoryKey(tx.category);
        totals[nk] = round2((totals[nk] || 0) + amt);
      }
    }
  }

  const entries = Object.entries(totals)
    .map(([key, amount]) => ({
      key,
      label: cn(key, customCategories, lang),
      amount: round2(amount),
      color: getCategoryColor(key, customCategories)
    }))
    .sort((a, b) => b.amount - a.amount);

  const totalSpent = round2(entries.reduce((sum, item) => sum + item.amount, 0));

  if (totalSpent <= 0 || entries.length === 0) {
    const emptyHtml = `
      <div class="fp-chart-empty" style="text-align:center;padding:24px 12px;opacity:0.75;">
        <svg viewBox="0 0 200 200" width="140" height="140" role="img" aria-label="${escHtml(t('chart_donut', {}, lang))}">
          <circle cx="100" cy="100" r="70" fill="none" stroke="currentColor" stroke-opacity="0.14" stroke-width="26"></circle>
          <text x="100" y="104" text-anchor="middle" fill="currentColor" font-size="13" opacity="0.7">${escHtml(formatMoney(0, mainCur, hideNumbers, lang))}</text>
        </svg>
        <div style="margin-top:8px;font-size:13px;">${escHtml(t('no_transactions', {}, lang))}</div>
      </div>
    `;
    if (container) container.innerHTML = emptyHtml;
    return { html: emptyHtml, svg: '', total: 0, slices: [] };
  }

  const cx = 110;
  const cy = 110;
  const rOuter = 88;
  const rInner = 54;
  const gapDeg = entries.length > 1 ? 1.8 : 0;

  let cursor = 0;
  const slices = entries.map((item) => {
    const pct = (item.amount / totalSpent) * 100;
    const sweep = (item.amount / totalSpent) * 360;
    const startAngle = cursor + gapDeg / 2;
    const endAngle = Math.max(startAngle + 0.8, cursor + sweep - gapDeg / 2);
    cursor += sweep;
    return {
      ...item,
      pct: round2(pct),
      path: describeDonutArc(cx, cy, rOuter, rInner, startAngle, endAngle)
    };
  });

  const pathsSvg = slices.map((s) => `
    <path d="${s.path}" fill="${escHtml(s.color)}" class="fp-donut-slice" data-cat="${escHtml(s.key)}">
      <title>${escHtml(`${s.label}: ${formatMoney(s.amount, mainCur, hideNumbers, lang)} (${s.pct}%)`)}</title>
    </path>
  `).join('');

  const centerTitle = opts.centerLabel || t('spent', {}, lang);
  const centerValue = hideNumbers ? '••••' : formatNumber(totalSpent, lang);
  const centerCur = hideNumbers ? '' : currencyLabel(mainCur, lang);

  const svg = `
    <svg viewBox="0 0 220 220" width="165" height="165" class="fp-donut-svg" style="width:min(165px,46vw);height:auto;max-width:100%;display:block;" role="img" aria-label="${escHtml(t('chart_donut', {}, lang))}">
      ${pathsSvg}
      <text x="${cx}" y="${cy - 10}" text-anchor="middle" fill="currentColor" opacity="0.65" font-size="11">${escHtml(centerTitle)}</text>
      <text x="${cx}" y="${cy + 10}" text-anchor="middle" fill="currentColor" font-weight="700" font-size="17">${escHtml(centerValue)}</text>
      ${centerCur ? `<text x="${cx}" y="${cy + 27}" text-anchor="middle" fill="currentColor" opacity="0.65" font-size="11">${escHtml(centerCur)}</text>` : ''}
    </svg>
  `;

  const legendHtml = slices.map((s) => `
    <div class="fp-legend-row" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 0;font-size:12px;">
      <div style="display:flex;align-items:center;gap:6px;min-width:0;">
        <span style="width:9px;height:9px;border-radius:3px;background:${escHtml(s.color)};flex:0 0 9px;"></span>
        <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(s.label)}</span>
      </div>
      <div style="display:flex;align-items:center;gap:6px;white-space:nowrap;font-variant-numeric:tabular-nums;">
        <strong>${escHtml(formatMoney(s.amount, mainCur, hideNumbers, lang))}</strong>
        <span style="opacity:0.65;min-width:32px;text-align:end;">${s.pct.toFixed(0)}%</span>
      </div>
    </div>
  `).join('');

  const html = `
    <div class="fp-donut-wrap" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:12px;">
      <div style="flex:0 0 auto;">${svg}</div>
      <div class="fp-donut-legend" style="flex:1 1 170px;min-width:0;width:100%;max-width:320px;">${legendHtml}</div>
    </div>
  `;

  if (container) container.innerHTML = html;
  return { html, svg, total: totalSpent, slices };
}

// ---------------- 1B. Income Flow Sankey Diagram (Forced LTR SVG) ----------------

export function renderSankeyChart(containerOrOptions, maybeOptions) {
  const { container, opts } = resolveArgs(containerOrOptions, maybeOptions);
  const lang = opts.lang || getLang();
  const mainCur = opts.currency || 'MAD';
  const rates = opts.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const customCategories = opts.customCategories || [];
  const hideNumbers = Boolean(opts.hideNumbers);
  const income = Math.max(0, round2(Number(opts.income) || 0));

  // Aggregate by category & budget group
  const catTotals = {};
  if (opts.byCategory && typeof opts.byCategory === 'object') {
    for (const [k, v] of Object.entries(opts.byCategory)) {
      const amt = round2(Number(v) || 0);
      if (amt > 0) {
        const nk = normalizeCategoryKey(k);
        catTotals[nk] = round2((catTotals[nk] || 0) + amt);
      }
    }
  } else if (Array.isArray(opts.transactions)) {
    for (const tx of opts.transactions) {
      if (!tx || tx.type !== TX_TYPES.EXPENSE) continue;
      if (opts.month && (tx.month || tx.date?.slice(0, 7)) !== opts.month) continue;
      const amt = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
      if (amt > 0) {
        const nk = normalizeCategoryKey(tx.category);
        catTotals[nk] = round2((catTotals[nk] || 0) + amt);
      }
    }
  }

  const totalSpent = round2(Object.values(catTotals).reduce((a, b) => a + b, 0));
  const totalFlow = Math.max(income, totalSpent);

  if (totalFlow <= 0) {
    const emptyHtml = `
      <div class="fp-chart-empty" style="text-align:center;padding:24px 12px;opacity:0.75;">
        <div style="font-size:13px;">${escHtml(t('enter_income_hint', {}, lang))}</div>
      </div>
    `;
    if (container) container.innerHTML = emptyHtml;
    return { html: emptyHtml, svg: '' };
  }

  // Group categories into the 3 budget buckets
  const groupDefs = [
    { id: CATEGORY_GROUPS.NECESSITIES, color: GROUP_COLORS.necessities, label: groupLabel(CATEGORY_GROUPS.NECESSITIES, lang) },
    { id: CATEGORY_GROUPS.DEBTS_SAVINGS, color: GROUP_COLORS.debts_savings, label: groupLabel(CATEGORY_GROUPS.DEBTS_SAVINGS, lang) },
    { id: CATEGORY_GROUPS.PERSONAL, color: GROUP_COLORS.personal, label: groupLabel(CATEGORY_GROUPS.PERSONAL, lang) }
  ];

  const groupBuckets = Object.fromEntries(groupDefs.map((g) => [g.id, { ...g, value: 0, items: [] }]));

  for (const [catKey, amt] of Object.entries(catTotals)) {
    const grp = getCategoryGroup(catKey, customCategories);
    const target = groupBuckets[grp] || groupBuckets[CATEGORY_GROUPS.NECESSITIES];
    target.value = round2(target.value + amt);
    target.items.push({
      key: catKey,
      label: cn(catKey, customCategories, lang),
      value: amt,
      color: getCategoryColor(catKey, customCategories),
      groupId: target.id
    });
  }

  // Remaining unspent income becomes Surplus/Remaining node
  const surplus = round2(Math.max(0, income - totalSpent));
  const midNodes = [];
  for (const g of groupDefs) {
    const b = groupBuckets[g.id];
    if (b.value > 0) {
      b.items.sort((a, z) => z.value - a.value);
      midNodes.push(b);
    }
  }
  if (surplus > 0) {
    midNodes.push({
      id: 'surplus',
      color: '#10B981',
      label: t('remaining', {}, lang),
      value: surplus,
      items: [{
        key: 'surplus_leaf',
        label: t('remaining', {}, lang),
        value: surplus,
        color: '#10B981',
        groupId: 'surplus'
      }]
    });
  }

  // Top categories + optional grouped "Other" inside right column (max 8 leaf nodes for readability)
  const rightNodes = [];
  for (const mid of midNodes) {
    const sorted = mid.items;
    if (sorted.length <= 3) {
      rightNodes.push(...sorted);
    } else {
      rightNodes.push(...sorted.slice(0, 2));
      const restVal = round2(sorted.slice(2).reduce((s, x) => s + x.value, 0));
      if (restVal > 0) {
        rightNodes.push({
          key: `${mid.id}_other`,
          label: `${mid.label} (+)`,
          value: restVal,
          color: mid.color,
          groupId: mid.id
        });
      }
    }
  }

  // Forced-LTR layout geometry
  const width = 680;
  const height = Math.max(250, 48 + Math.max(midNodes.length, rightNodes.length) * 34);
  const topPad = 24;
  const botPad = 24;
  const usableH = height - topPad - botPad;

  const col1X = 115;
  const col2X = 325;
  const col3X = 525;
  const nodeW = 14;

  // Source node (Income or Total Spent if income is 0)
  const srcTotal = totalFlow;
  const srcH = Math.max(36, usableH * 0.86);
  const srcY = topPad + (usableH - srcH) / 2;
  const srcColor = income >= totalSpent ? '#047857' : '#DC2626';
  const srcTitle = income > 0 ? t('income', {}, lang) : t('spent', {}, lang);

  // Position middle nodes vertically with 10px gaps
  const midGap = 10;
  const midAvail = Math.max(40, usableH - midGap * Math.max(0, midNodes.length - 1));
  let midCursorY = topPad;
  const midPos = midNodes.map((n) => {
    const h = Math.max(12, (n.value / srcTotal) * midAvail);
    const out = { ...n, x: col2X, y: midCursorY, h, inCursor: midCursorY, outCursor: midCursorY };
    midCursorY += h + midGap;
    return out;
  });

  // Position right leaf nodes vertically with 8px gaps
  const rightGap = 8;
  const rightAvail = Math.max(40, usableH - rightGap * Math.max(0, rightNodes.length - 1));
  let rightCursorY = topPad;
  const rightPos = rightNodes.map((n) => {
    const h = Math.max(10, (n.value / srcTotal) * rightAvail);
    const out = { ...n, x: col3X, y: rightCursorY, h };
    rightCursorY += h + rightGap;
    return out;
  });

  let srcOutCursor = srcY;
  const ribbonsSvg = [];

  // Ribbons: Col 1 -> Col 2
  for (const mNode of midPos) {
    const srcBandH = (mNode.value / srcTotal) * srcH;
    const x1 = col1X + nodeW;
    const x2 = mNode.x;
    const cx1 = x1 + (x2 - x1) * 0.5;
    const cx2 = x2 - (x2 - x1) * 0.5;
    const y1a = srcOutCursor;
    const y1b = srcOutCursor + srcBandH;
    const y2a = mNode.inCursor;
    const y2b = mNode.inCursor + mNode.h;
    srcOutCursor = y1b;

    const d = `M ${x1} ${y1a.toFixed(1)} C ${cx1.toFixed(1)} ${y1a.toFixed(1)}, ${cx2.toFixed(1)} ${y2a.toFixed(1)}, ${x2} ${y2a.toFixed(1)} L ${x2} ${y2b.toFixed(1)} C ${cx2.toFixed(1)} ${y2b.toFixed(1)}, ${cx1.toFixed(1)} ${y1b.toFixed(1)}, ${x1} ${y1b.toFixed(1)} Z`;
    ribbonsSvg.push(`
      <path d="${d}" fill="${escHtml(mNode.color)}" fill-opacity="0.28">
        <title>${escHtml(`${srcTitle} → ${mNode.label}: ${formatMoney(mNode.value, mainCur, hideNumbers, lang)}`)}</title>
      </path>
    `);
  }

  // Ribbons: Col 2 -> Col 3
  const midById = Object.fromEntries(midPos.map((m) => [m.id, m]));
  for (const rNode of rightPos) {
    const parent = midById[rNode.groupId];
    if (!parent) continue;
    const bandH = parent.value > 0 ? (rNode.value / parent.value) * parent.h : rNode.h;
    const x1 = parent.x + nodeW;
    const x2 = rNode.x;
    const cx1 = x1 + (x2 - x1) * 0.5;
    const cx2 = x2 - (x2 - x1) * 0.5;
    const y1a = parent.outCursor;
    const y1b = parent.outCursor + bandH;
    const y2a = rNode.y;
    const y2b = rNode.y + rNode.h;
    parent.outCursor = y1b;

    const d = `M ${x1} ${y1a.toFixed(1)} C ${cx1.toFixed(1)} ${y1a.toFixed(1)}, ${cx2.toFixed(1)} ${y2a.toFixed(1)}, ${x2} ${y2a.toFixed(1)} L ${x2} ${y2b.toFixed(1)} C ${cx2.toFixed(1)} ${y2b.toFixed(1)}, ${cx1.toFixed(1)} ${y1b.toFixed(1)}, ${x1} ${y1b.toFixed(1)} Z`;
    ribbonsSvg.push(`
      <path d="${d}" fill="${escHtml(rNode.color)}" fill-opacity="0.32">
        <title>${escHtml(`${parent.label} → ${rNode.label}: ${formatMoney(rNode.value, mainCur, hideNumbers, lang)}`)}</title>
      </path>
    `);
  }

  const nodesSvg = [
    // Col 1 Node
    `<rect x="${col1X}" y="${srcY.toFixed(1)}" width="${nodeW}" height="${srcH.toFixed(1)}" rx="4" fill="${srcColor}"></rect>`,
    `<text x="${col1X - 8}" y="${(srcY + srcH / 2 - 4).toFixed(1)}" text-anchor="end" fill="currentColor" font-size="11" font-weight="700">${escHtml(srcTitle)}</text>`,
    `<text x="${col1X - 8}" y="${(srcY + srcH / 2 + 11).toFixed(1)}" text-anchor="end" fill="currentColor" font-size="10" opacity="0.72">${escHtml(formatMoney(srcTotal, mainCur, hideNumbers, lang))}</text>`,
    // Col 2 Nodes
    ...midPos.map((m) => `
      <rect x="${m.x}" y="${m.y.toFixed(1)}" width="${nodeW}" height="${m.h.toFixed(1)}" rx="4" fill="${escHtml(m.color)}"></rect>
      <text x="${(m.x + nodeW / 2).toFixed(1)}" y="${(m.y - 4).toFixed(1)}" text-anchor="middle" fill="currentColor" font-size="10" font-weight="600">${escHtml(m.label)} (${hideNumbers ? '••' : formatNumber(m.value, lang, 0)})</text>
    `),
    // Col 3 Nodes
    ...rightPos.map((r) => `
      <rect x="${r.x}" y="${r.y.toFixed(1)}" width="${nodeW}" height="${r.h.toFixed(1)}" rx="4" fill="${escHtml(r.color)}"></rect>
      <text x="${r.x + nodeW + 8}" y="${(r.y + r.h / 2 + 3).toFixed(1)}" text-anchor="start" fill="currentColor" font-size="10.5">${escHtml(`${r.label} · ${formatMoney(r.value, mainCur, hideNumbers, lang)}`)}</text>
    `)
  ].join('');

  // Forced LTR wrapper & SVG
  const svg = `
    <svg viewBox="0 0 ${width} ${height}" dir="ltr" width="100%" style="display:block;max-width:100%;height:auto;direction:ltr;" role="img" aria-label="${escHtml(t('chart_sankey', {}, lang))}">
      ${ribbonsSvg.join('')}
      ${nodesSvg}
    </svg>
  `;

  const html = `
    <div class="fp-sankey-wrap" dir="ltr" style="direction:ltr;overflow-x:auto;">
      ${svg}
    </div>
  `;

  if (container) container.innerHTML = html;
  return { html, svg };
}

// ---------------- 1C. 12-Month Cash Flow & Net Worth Chart (SVG) ----------------

export function renderYearlyChart(containerOrOptions, maybeOptions) {
  const { container, opts } = resolveArgs(containerOrOptions, maybeOptions);
  const lang = opts.lang || getLang();
  const settings = opts.settings || DEFAULT_FINANCIAL_SETTINGS;
  const mainCur = opts.currency || settings.currency || 'MAD';
  const hideNumbers = Boolean(opts.hideNumbers);
  const endMonth = opts.endMonth || opts.month || currentMonthIso();

  const accounts = opts.accounts || [];
  const transactions = opts.transactions || [];
  const debts = opts.debts || [];
  const lent = opts.lent || [];
  const archiveMap = new Map((opts.archive || []).map((a) => [a.month, a]));

  // Live current Net Worth anchor (back-casts earlier months via inverse net cash flow if no archive Net Worth exists)
  const currentNwSnapshot = computeNetWorth(accounts, transactions, debts, lent, settings);
  const months = [];
  for (let offset = -11; offset <= 0; offset += 1) {
    months.push(shiftMonth(endMonth, offset));
  }

  // Build forward inflow/outflow first
  const rawPoints = months.map((ym) => {
    const arch = archiveMap.get(ym);
    const cf = computeCashFlow(ym, transactions, settings);
    const hasTxInflow = cf.inflow > 0;
    const hasTxOutflow = cf.outflow > 0;

    const inflow = hasTxInflow ? cf.inflow : (Number(arch?.income) || 0);
    const outflow = hasTxOutflow ? cf.outflow : (Number(arch?.spent) || 0);
    const netFlow = round2(inflow - outflow);
    return {
      month: ym,
      shortLabel: ym.slice(5),
      inflow: round2(inflow),
      outflow: round2(outflow),
      netFlow,
      archivedNetWorth: typeof arch?.netWorth === 'number' ? arch.netWorth : null
    };
  });

  // Assign Net Worth per month: use archived snapshot if available, otherwise derive trajectory backward from live Net Worth
  let runningNw = currentNwSnapshot.netWorth;
  for (let i = rawPoints.length - 1; i >= 0; i -= 1) {
    if (i === rawPoints.length - 1) {
      rawPoints[i].netWorth = runningNw;
    } else if (rawPoints[i].archivedNetWorth !== null) {
      rawPoints[i].netWorth = rawPoints[i].archivedNetWorth;
      runningNw = rawPoints[i].archivedNetWorth;
    } else {
      runningNw = round2(runningNw - rawPoints[i + 1].netFlow);
      rawPoints[i].netWorth = runningNw;
    }
  }

  const W = 720;
  const H = 260;
  const padL = 56;
  const padR = 24;
  const padT = 26;
  const padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxBar = Math.max(100, ...rawPoints.map((p) => Math.max(p.inflow, p.outflow)));
  const allNw = rawPoints.map((p) => p.netWorth);
  const minVal = Math.min(0, ...allNw);
  const maxVal = Math.max(maxBar, ...allNw, 100);
  const range = Math.max(1, maxVal - minVal);

  const yOf = (val) => padT + ((maxVal - val) / range) * plotH;
  const zeroY = yOf(0);

  const slotW = plotW / rawPoints.length;
  const barW = Math.max(6, Math.min(16, slotW * 0.28));

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
    const val = minVal + range * ratio;
    const y = yOf(val);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.1" stroke-dasharray="3 3"></line>
      <text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" fill="currentColor" opacity="0.55" font-size="9.5">${hideNumbers ? '••' : escHtml(formatNumber(val, lang, 0))}</text>
    `;
  }).join('');

  const barsAndLabels = rawPoints.map((p, idx) => {
    const cx = padL + slotW * idx + slotW / 2;
    const inY = yOf(p.inflow);
    const outY = yOf(p.outflow);
    const inH = Math.max(0, zeroY - inY);
    const outH = Math.max(0, zeroY - outY);

    return `
      <rect x="${(cx - barW - 1.5).toFixed(1)}" y="${inY.toFixed(1)}" width="${barW}" height="${inH.toFixed(1)}" rx="2.5" fill="#059669" fill-opacity="0.85">
        <title>${escHtml(`${p.month} · ${t('inflow', {}, lang)}: ${formatMoney(p.inflow, mainCur, hideNumbers, lang)}`)}</title>
      </rect>
      <rect x="${(cx + 1.5).toFixed(1)}" y="${outY.toFixed(1)}" width="${barW}" height="${outH.toFixed(1)}" rx="2.5" fill="#F59E0B" fill-opacity="0.9">
        <title>${escHtml(`${p.month} · ${t('outflow', {}, lang)}: ${formatMoney(p.outflow, mainCur, hideNumbers, lang)}`)}</title>
      </rect>
      <text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="currentColor" opacity="0.7" font-size="10">${escHtml(p.shortLabel)}</text>
    `;
  }).join('');

  const nwCoords = rawPoints.map((p, idx) => {
    const cx = padL + slotW * idx + slotW / 2;
    const cy = yOf(p.netWorth);
    return { ...p, cx, cy };
  });

  const nwPathD = nwCoords
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.cx.toFixed(1)} ${pt.cy.toFixed(1)}`)
    .join(' ');

  const nwDots = nwCoords.map((pt) => `
    <circle cx="${pt.cx.toFixed(1)}" cy="${pt.cy.toFixed(1)}" r="3.6" fill="#2563EB" stroke="#FFFFFF" stroke-width="1.5">
      <title>${escHtml(`${pt.month} · ${t('net_worth', {}, lang)}: ${formatMoney(pt.netWorth, mainCur, hideNumbers, lang)}`)}</title>
    </circle>
  `).join('');

  const svg = `
    <svg viewBox="0 0 ${W} ${H}" dir="ltr" width="100%" style="display:block;max-width:100%;height:auto;direction:ltr;" role="img" aria-label="${escHtml(t('chart_cashflow', {}, lang))}">
      ${gridLines}
      <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${W - padR}" y2="${zeroY.toFixed(1)}" stroke="currentColor" stroke-opacity="0.3" stroke-width="1"></line>
      ${barsAndLabels}
      <path d="${nwPathD}" fill="none" stroke="#2563EB" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"></path>
      ${nwDots}
    </svg>
  `;

  const legend = `
    <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:14px;margin-top:8px;font-size:12px;">
      <span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:10px;height:10px;border-radius:2px;background:#059669;"></span>${escHtml(t('inflow', {}, lang))}</span>
      <span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:10px;height:10px;border-radius:2px;background:#F59E0B;"></span>${escHtml(t('outflow', {}, lang))}</span>
      <span style="display:inline-flex;align-items:center;gap:6px;"><span style="width:12px;height:3px;border-radius:2px;background:#2563EB;"></span>${escHtml(t('net_worth', {}, lang))}</span>
    </div>
  `;

  const html = `<div class="fp-yearly-wrap">${svg}${legend}</div>`;
  if (container) container.innerHTML = html;
  return { html, svg, points: rawPoints };
}

// ---------------- 1D. Confetti Canvas Celebration (Debt Payoff) ----------------

export function launchConfetti(options = {}) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {};
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) return () => {};

  const canvas = document.createElement('canvas');
  canvas.className = 'fp-confetti-canvas';
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:99999;';
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return () => {};
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const resize = () => {
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();

  const colors = options.colors || [
    '#10B981', '#059669', '#F59E0B', '#2563EB', '#EC4899', '#8B5CF6', '#FBBF24'
  ];
  const count = Math.min(180, Math.max(40, Number(options.count) || 120));
  const durationMs = Number(options.durationMs) || 3200;
  const originY = window.innerHeight * 0.25;

  const particles = Array.from({ length: count }, (_, idx) => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
    const speed = 4 + Math.random() * 10;
    return {
      x: window.innerWidth * (0.2 + Math.random() * 0.6),
      y: originY + (Math.random() - 0.5) * 40,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 2,
      size: 6 + Math.random() * 6,
      tilt: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.25,
      color: colors[idx % colors.length],
      alpha: 1
    };
  });

  const startTime = performance.now();
  let rafId = 0;

  const cleanup = () => {
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
    canvas.remove();
  };

  window.addEventListener('resize', resize);

  const frame = (now) => {
    const elapsed = now - startTime;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    let alive = 0;
    for (const p of particles) {
      p.vy += 0.24; // gravity
      p.vx *= 0.99; // air drag
      p.x += p.vx;
      p.y += p.vy;
      p.tilt += p.spin;
      if (elapsed > durationMs * 0.65) {
        p.alpha = Math.max(0, 1 - (elapsed - durationMs * 0.65) / (durationMs * 0.35));
      }

      if (p.alpha > 0.02 && p.y < window.innerHeight + 30) {
        alive += 1;
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.tilt);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size * 0.55);
        ctx.restore();
      }
    }

    if (elapsed < durationMs && alive > 0) {
      rafId = requestAnimationFrame(frame);
    } else {
      cleanup();
    }
  };

  rafId = requestAnimationFrame(frame);
  return cleanup;
}

export const celebrateDebtPayoff = launchConfetti;

// ---------------- 2. Financial Calendar (7-Column Monday-First Monthly Grid) ----------------

export function renderCalendar(containerOrOptions, maybeOptions) {
  const { container, opts } = resolveArgs(containerOrOptions, maybeOptions);
  const lang = opts.lang || getLang();
  const dir = getDirection(lang);
  const month = opts.month || currentMonthIso();
  const settings = opts.settings || DEFAULT_FINANCIAL_SETTINGS;
  const mainCur = opts.currency || settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const hideNumbers = Boolean(opts.hideNumbers);

  const transactions = opts.transactions || [];
  const debts = opts.debts || [];
  const today = opts.today || todayIso();
  const curMonth = today.slice(0, 7);

  const [yStr, mStr] = month.split('-');
  const year = parseInt(yStr, 10) || new Date().getFullYear();
  const monthNum = parseInt(mStr, 10) || (new Date().getMonth() + 1);
  const dim = daysInMonth(month);

  // Daily expense aggregation
  const dailySpend = {};
  const dailyCount = {};
  for (const tx of transactions) {
    if (!tx || tx.type !== TX_TYPES.EXPENSE) continue;
    if ((tx.month || tx.date?.slice(0, 7)) !== month) continue;
    const amt = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
    dailySpend[tx.date] = round2((dailySpend[tx.date] || 0) + amt);
    dailyCount[tx.date] = (dailyCount[tx.date] || 0) + 1;
  }

  // Debt due dates in this month
  const debtDueByDate = {};
  for (const d of debts) {
    if (!d || !d.due || d.due.slice(0, 7) !== month) continue;
    const rem = round2(Math.max(0, (Number(d.total) || 0) - (Number(d.paid) || 0)));
    if (rem <= 0) continue;
    if (!debtDueByDate[d.due]) debtDueByDate[d.due] = [];
    debtDueByDate[d.due].push({ ...d, remaining: rem });
  }

  // Daily spending limit threshold
  const income = Number(opts.income) || 0;
  const dailyLimit = Number.isFinite(Number(opts.dailyLimit)) && Number(opts.dailyLimit) > 0
    ? Number(opts.dailyLimit)
    : (income > 0 ? round2(income / dim) : 0);

  // Monday-first weekday headers: 1(Mon), 2(Tue), 3(Wed), 4(Thu), 5(Fri), 6(Sat), 0(Sun)
  const monFirstIndices = [1, 2, 3, 4, 5, 6, 0];
  const headersHtml = monFirstIndices.map((dow) => `
    <div class="fp-cal-head" style="text-align:center;font-size:10px;font-weight:700;opacity:0.72;padding:4px 1px;min-width:0;">
      ${escHtml(weekdayShort(dow, lang))}
    </div>
  `).join('');

  // Offset of the 1st day of month for Monday-first grid (Mon=0 .. Sun=6)
  const firstDowSun0 = new Date(year, monthNum - 1, 1).getDay();
  const leadingEmpty = (firstDowSun0 + 6) % 7;

  const cells = [];
  for (let i = 0; i < leadingEmpty; i += 1) {
    cells.push('<div class="fp-cal-cell fp-cal-empty" aria-hidden="true"></div>');
  }

  let zeroSpendDays = 0;
  let overLimitDays = 0;
  const daysMeta = [];

  for (let day = 1; day <= dim; day += 1) {
    const dateIso = `${month}-${String(day).padStart(2, '0')}`;
    const spent = dailySpend[dateIso] || 0;
    const dueDebts = debtDueByDate[dateIso] || [];
    const isPastOrToday = month < curMonth || (month === curMonth && dateIso <= today);
    const isZero = isPastOrToday && spent === 0;
    const isOver = dailyLimit > 0 && spent > dailyLimit;
    const isToday = dateIso === today;

    if (isZero) zeroSpendDays += 1;
    if (isOver) overLimitDays += 1;

    let bgStyle = 'background:rgba(128,128,128,0.06);border:1px solid rgba(128,128,128,0.16);';
    let stateClass = 'fp-cal-normal';

    if (isOver) {
      bgStyle = 'background:rgba(220,38,38,0.14);border:1px solid rgba(220,38,38,0.45);color:#DC2626;';
      stateClass = 'fp-cal-over';
    } else if (isZero) {
      bgStyle = 'background:rgba(5,150,105,0.13);border:1px solid rgba(5,150,105,0.4);color:#059669;';
      stateClass = 'fp-cal-zero';
    }

    if (isToday) {
      bgStyle += 'box-shadow:inset 0 0 0 2px #2563EB;';
    }

    const debtBadge = dueDebts.length > 0
      ? `<span class="fp-cal-debt-badge" title="${escHtml(dueDebts.map((x) => x.name).join(', '))}" style="display:inline-block;padding:1px 4px;border-radius:6px;background:#7C3AED;color:#FFF;font-size:9px;font-weight:700;line-height:1.2;">⏰ ${dueDebts.length}</span>`
      : '';

    const amtHtml = spent > 0
      ? `<div style="font-size:9.5px;font-weight:600;margin-top:2px;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${hideNumbers ? '••' : escHtml(formatNumber(spent, lang, 0))}</div>`
      : (isZero ? `<div style="font-size:9.5px;margin-top:2px;">✓</div>` : '');

    const tipParts = [dateIso];
    if (spent > 0) tipParts.push(`${t('spent', {}, lang)}: ${formatMoney(spent, mainCur, hideNumbers, lang)}`);
    else if (isZero) tipParts.push(t('no_spend_day', {}, lang));
    if (isOver) tipParts.push(t('over_limit_day', {}, lang));
    if (dueDebts.length > 0) {
      tipParts.push(`${t('due_alert_title', {}, lang)}: ${dueDebts.map((x) => `${x.name} (${formatMoney(x.remaining, mainCur, hideNumbers, lang)})`).join(', ')}`);
    }

    daysMeta.push({ dateIso, spent, count: dailyCount[dateIso] || 0, isZero, isOver, isToday, dueDebts });

    cells.push(`
      <button type="button" class="fp-cal-cell ${stateClass}${dueDebts.length ? ' fp-cal-due' : ''}${isToday ? ' fp-cal-today' : ''}" data-date="${dateIso}" title="${escHtml(tipParts.join(' · '))}" style="${bgStyle}border-radius:8px;padding:4px 2px;min-height:44px;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:space-between;cursor:pointer;font:inherit;">
        <div style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:1px;">
          <span style="font-size:11px;font-weight:${isToday ? '800' : '600'};">${day}</span>
          ${debtBadge}
        </div>
        ${amtHtml}
      </button>
    `);
  }

  const legendHtml = `
    <div class="fp-cal-legend" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin-top:8px;font-size:11.5px;">
      <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
        <span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:9px;height:9px;border-radius:3px;background:#059669;"></span>${escHtml(t('no_spend_day', {}, lang))} (${zeroSpendDays})</span>
        <span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:9px;height:9px;border-radius:3px;background:#DC2626;"></span>${escHtml(t('over_limit_day', {}, lang))} (${overLimitDays})</span>
        <span style="display:inline-flex;align-items:center;gap:5px;"><span style="width:9px;height:9px;border-radius:3px;background:#7C3AED;"></span>${escHtml(t('due_alert_title', {}, lang))}</span>
      </div>
      ${dailyLimit > 0 ? `<span style="opacity:0.78;">${escHtml(t('daily_limit', {}, lang))}: <strong>${escHtml(formatMoney(dailyLimit, mainCur, hideNumbers, lang))}</strong></span>` : ''}
    </div>
  `;

  const html = `
    <div class="fp-calendar-wrap" dir="${dir}">
      <div class="fp-cal-grid" style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px;width:100%;">
        ${headersHtml}
        ${cells.join('')}
      </div>
      ${legendHtml}
    </div>
  `;

  if (container) {
    container.innerHTML = html;
    if (typeof opts.onDayClick === 'function') {
      const metaByDate = Object.fromEntries(daysMeta.map((d) => [d.dateIso, d]));
      container.onclick = (ev) => {
        const btn = ev.target?.closest?.('button.fp-cal-cell[data-date]');
        if (!btn) return;
        const iso = btn.getAttribute('data-date');
        if (iso && metaByDate[iso]) {
          opts.onDayClick(iso, metaByDate[iso]);
        }
      };
    }
  }

  return { html, days: daysMeta, zeroSpendDays, overLimitDays, dailyLimit };
}

// ---------------- 3A. Print-Ready PDF Report HTML ----------------

export async function generatePdfReport(options = {}) {
  const month = options.month || currentMonthIso();
  const lang = options.lang || getLang();
  const dir = getDirection(lang);
  const hideNumbers = Boolean(options.hideNumbers);

  const [accounts, transactions, envelopes, debts, lent, fixed, goals, settings] = await Promise.all([
    options.accounts ? Promise.resolve(options.accounts) : db.accounts.toArray(),
    options.transactions ? Promise.resolve(options.transactions) : db.transactions.toArray(),
    options.envelopes ? Promise.resolve(options.envelopes) : db.envelopes.toArray(),
    options.debts ? Promise.resolve(options.debts) : db.debts.toArray(),
    options.lent ? Promise.resolve(options.lent) : db.lent.toArray(),
    options.fixed ? Promise.resolve(options.fixed) : db.fixed.toArray(),
    options.goals ? Promise.resolve(options.goals) : db.goals.toArray(),
    options.settings ? Promise.resolve(options.settings) : getSettings()
  ]);

  const summary = computeMonthSummary(month, { accounts, transactions, envelopes, debts, lent, fixed, settings });
  const mainCur = summary.currency;
  const customCategories = settings.customCategories || [];
  const accountNameMap = Object.fromEntries(accounts.map((a) => [a.id, a.name]));

  const monthTxs = transactions
    .filter((tx) => (tx.month || tx.date?.slice(0, 7)) === month)
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  const donut = renderDonutChart({
    byCategory: summary.smartSplit.byCategory,
    currency: mainCur,
    customCategories,
    hideNumbers,
    lang
  });

  const accRows = summary.netWorth.accounts.map((acc) => `
    <tr>
      <td>${escHtml(acc.name)}</td>
      <td>${escHtml(t(`account_${acc.type}`, {}, lang))}</td>
      <td>${escHtml(formatMoney(acc.balance, acc.currency, hideNumbers, lang))}</td>
      <td>${escHtml(formatMoney(acc.balanceInMain, mainCur, hideNumbers, lang))}</td>
    </tr>
  `).join('');

  const txRows = monthTxs.map((tx) => `
    <tr>
      <td>${escHtml(tx.date)}</td>
      <td>${escHtml(t(`tx_type_${tx.type}`, {}, lang))}</td>
      <td>${escHtml(tx.type === TX_TYPES.TRANSFER ? t('transfer', {}, lang) : cn(tx.category, customCategories, lang))}</td>
      <td>${escHtml(accountNameMap[tx.accountId] || tx.accountId || '')}${tx.toAccountId ? ` → ${escHtml(accountNameMap[tx.toAccountId] || tx.toAccountId)}` : ''}</td>
      <td style="font-weight:600;">${escHtml(formatMoney(tx.amount, tx.currency || mainCur, hideNumbers, lang))}</td>
      <td>${escHtml(tx.note || '')}</td>
    </tr>
  `).join('');

  const debtRows = debts.filter((d) => (Number(d.total) - Number(d.paid)) > 0).map((d) => `
    <tr>
      <td>${escHtml(d.name)}</td>
      <td>${escHtml(formatMoney(d.total, mainCur, hideNumbers, lang))}</td>
      <td>${escHtml(formatMoney(d.paid, mainCur, hideNumbers, lang))}</td>
      <td><strong>${escHtml(formatMoney((d.total || 0) - (d.paid || 0), mainCur, hideNumbers, lang))}</strong></td>
      <td>${escHtml(d.due || '—')}</td>
    </tr>
  `).join('');

  const html = `<!DOCTYPE html>
<html lang="${escHtml(lang === 'ma' ? 'ar-MA' : lang)}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <title>FlousPay ${escHtml(month)} - ${escHtml(t('export_pdf', {}, lang))}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      font-family: system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif;
      color: #111827;
      background: #FFFFFF;
      margin: 0;
      padding: 20px;
      line-height: 1.45;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 2px solid #047857;
      padding-bottom: 12px;
      margin-bottom: 18px;
    }
    .brand { font-size: 22px; font-weight: 800; color: #047857; }
    .meta { font-size: 13px; color: #4B5563; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      margin-bottom: 18px;
    }
    .kpi {
      border: 1px solid #E5E7EB;
      border-radius: 10px;
      padding: 10px 12px;
      background: #F9FAFB;
    }
    .kpi-label { font-size: 11px; color: #6B7280; }
    .kpi-val { font-size: 16px; font-weight: 700; margin-top: 4px; color: #111827; }
    h2 {
      font-size: 15px;
      margin: 18px 0 8px;
      color: #047857;
      border-bottom: 1px solid #E5E7EB;
      padding-bottom: 4px;
    }
    table { width: 100%; border-collapse: collapse; font-size: 12px; margin-bottom: 12px; }
    th, td { border: 1px solid #E5E7EB; padding: 6px 8px; text-align: start; }
    th { background: #F3F4F6; font-weight: 700; }
    .chart-box { border: 1px solid #E5E7EB; border-radius: 10px; padding: 12px; margin-bottom: 16px; }
    .no-print { margin-top: 14px; text-align: center; }
    @media print {
      body { padding: 0; }
      .no-print { display: none; }
      tr { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="brand">FlousPay</div>
      <div class="meta">${escHtml(t('export_pdf', {}, lang))} · ${escHtml(month)}</div>
    </div>
    <div class="meta">${escHtml(todayIso())}</div>
  </div>

  <div class="kpis">
    <div class="kpi"><div class="kpi-label">${escHtml(t('income', {}, lang))}</div><div class="kpi-val">${escHtml(formatMoney(summary.income, mainCur, hideNumbers, lang))}</div></div>
    <div class="kpi"><div class="kpi-label">${escHtml(t('spent', {}, lang))}</div><div class="kpi-val">${escHtml(formatMoney(summary.totalSpent, mainCur, hideNumbers, lang))}</div></div>
    <div class="kpi"><div class="kpi-label">${escHtml(t('remaining', {}, lang))}</div><div class="kpi-val">${escHtml(formatMoney(summary.remaining, mainCur, hideNumbers, lang))}</div></div>
    <div class="kpi"><div class="kpi-label">${escHtml(t('net_worth', {}, lang))}</div><div class="kpi-val">${escHtml(formatMoney(summary.netWorth.netWorth, mainCur, hideNumbers, lang))}</div></div>
  </div>

  <h2>${escHtml(t('chart_donut', {}, lang))}</h2>
  <div class="chart-box">${donut.html}</div>

  <h2>${escHtml(t('accounts', {}, lang))}</h2>
  <table>
    <thead><tr><th>${escHtml(t('account_name', {}, lang))}</th><th>${escHtml(t('account_type', {}, lang))}</th><th>${escHtml(t('current_balance', {}, lang))}</th><th>${escHtml(currencyLabel(mainCur, lang))}</th></tr></thead>
    <tbody>${accRows || `<tr><td colspan="4">—</td></tr>`}</tbody>
  </table>

  ${debtRows ? `
    <h2>${escHtml(t('owe_tab', {}, lang))}</h2>
    <table>
      <thead><tr><th>${escHtml(t('creditor_name', {}, lang))}</th><th>${escHtml(t('amount', {}, lang))}</th><th>${escHtml(t('saved', {}, lang))}</th><th>${escHtml(t('remaining', {}, lang))}</th><th>${escHtml(t('due_date', {}, lang))}</th></tr></thead>
      <tbody>${debtRows}</tbody>
    </table>
  ` : ''}

  <h2>${escHtml(t('expenses_list', {}, lang))} (${monthTxs.length})</h2>
  <table>
    <thead><tr><th>${escHtml(t('date', {}, lang))}</th><th>${escHtml(t('account_type', {}, lang))}</th><th>${escHtml(t('category', {}, lang))}</th><th>${escHtml(t('account', {}, lang))}</th><th>${escHtml(t('amount', {}, lang))}</th><th>${escHtml(t('note', {}, lang))}</th></tr></thead>
    <tbody>${txRows || `<tr><td colspan="6">${escHtml(t('no_transactions', {}, lang))}</td></tr>`}</tbody>
  </table>

  <div class="no-print">
    <button onclick="window.print()" style="padding:10px 20px;border:none;border-radius:8px;background:#047857;color:#FFF;font-weight:700;cursor:pointer;">${escHtml(t('export_pdf', {}, lang))}</button>
  </div>
</body>
</html>`;

  let printed = false;
  if (options.autoPrint !== false && typeof window !== 'undefined' && typeof window.open === 'function') {
    const win = window.open('', '_blank');
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      setTimeout(() => {
        try {
          win.focus();
          win.print();
        } catch (_err) {
          // ignore print blocking in restricted frames
        }
      }, 250);
      printed = true;
    } else {
      triggerBlobDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), `FlousPay_Report_${month}.html`);
    }
  }

  return { html, printed, month };
}

// ---------------- 3B. Excel (.xlsx) Export via SheetJS ESM ----------------

async function loadSheetJS() {
  return import(SHEETJS_ESM_URL);
}

function autoSizeSheet(XLSX, rows) {
  if (!rows.length) return [];
  const colCount = Math.max(...rows.map((r) => r.length));
  const widths = [];
  for (let c = 0; c < colCount; c += 1) {
    let maxLen = 10;
    for (const row of rows) {
      const len = String(row[c] ?? '').length;
      if (len > maxLen) maxLen = len;
    }
    widths.push({ wch: Math.min(42, maxLen + 3) });
  }
  return widths;
}

export async function exportXLSX(options = {}) {
  const XLSX = await loadSheetJS();
  const month = options.month || currentMonthIso();
  const lang = options.lang || getLang();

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

  const summary = computeMonthSummary(month, { accounts, transactions, envelopes, debts, lent, fixed, settings });
  const mainCur = summary.currency;
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const customCats = settings.customCategories || [];
  const accountMap = Object.fromEntries(accounts.map((a) => [a.id, a.name]));

  const wb = XLSX.utils.book_new();

  // Sheet 1: Summary
  const summaryRows = [
    ['FlousPay v12.0', month],
    [t('currency', {}, lang), mainCur],
    [t('income', {}, lang), summary.income],
    [t('spent', {}, lang), summary.totalSpent],
    [t('remaining', {}, lang), summary.remaining],
    [t('net_worth', {}, lang), summary.netWorth.netWorth],
    [t('total_assets', {}, lang), summary.netWorth.totalAssets],
    [t('total_liabilities', {}, lang), summary.netWorth.totalLiabilities]
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = autoSizeSheet(XLSX, summaryRows);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  // Sheet 2: Transactions
  const filteredTxs = options.allMonths
    ? transactions
    : transactions.filter((tx) => (tx.month || tx.date?.slice(0, 7)) === month);

  const txRows = [
    [t('date', {}, lang), 'Type', t('category', {}, lang), t('from_account', {}, lang), t('to_account', {}, lang), t('amount', {}, lang), t('currency', {}, lang), `${t('amount', {}, lang)} (${mainCur})`, t('note', {}, lang)]
  ];
  for (const tx of filteredTxs) {
    const conv = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
    txRows.push([
      tx.date || '',
      tx.type || 'expense',
      tx.type === TX_TYPES.TRANSFER ? 'Transfer' : cn(tx.category, customCats, lang),
      accountMap[tx.accountId] || tx.accountId || '',
      tx.toAccountId ? (accountMap[tx.toAccountId] || tx.toAccountId) : '',
      Number(tx.amount) || 0,
      tx.currency || mainCur,
      conv,
      tx.note || ''
    ]);
  }
  const wsTx = XLSX.utils.aoa_to_sheet(txRows);
  wsTx['!cols'] = autoSizeSheet(XLSX, txRows);
  XLSX.utils.book_append_sheet(wb, wsTx, 'Transactions');

  // Sheet 3: Accounts
  const accRows = [
    [t('account_name', {}, lang), t('account_type', {}, lang), t('currency', {}, lang), t('opening_balance', {}, lang), t('current_balance', {}, lang), `${t('current_balance', {}, lang)} (${mainCur})`]
  ];
  for (const acc of summary.netWorth.accounts) {
    accRows.push([acc.name, acc.type, acc.currency, acc.initialBalance || 0, acc.balance, acc.balanceInMain]);
  }
  const wsAcc = XLSX.utils.aoa_to_sheet(accRows);
  wsAcc['!cols'] = autoSizeSheet(XLSX, accRows);
  XLSX.utils.book_append_sheet(wb, wsAcc, 'Accounts');

  // Sheet 4: Debts & Lent
  const debtRows = [
    ['Kind', 'Name', 'Total', 'Paid', 'Remaining', 'Due Date', 'Note'],
    ...debts.map((d) => ['Debt (I Owe)', d.name, d.total || 0, d.paid || 0, round2((d.total || 0) - (d.paid || 0)), d.due || '', d.note || '']),
    ...lent.map((d) => ['Lent', d.name, d.total || 0, d.paid || 0, round2((d.total || 0) - (d.paid || 0)), d.due || '', d.note || ''])
  ];
  const wsDebt = XLSX.utils.aoa_to_sheet(debtRows);
  wsDebt['!cols'] = autoSizeSheet(XLSX, debtRows);
  XLSX.utils.book_append_sheet(wb, wsDebt, 'Debts & Lent');

  // Sheet 5: Fixed Bills & Goals
  const fgRows = [
    ['Kind', 'Name', 'Amount / Target', 'Paid / Saved', 'Schedule / Account'],
    ...fixed.map((f) => ['Fixed Bill', f.name, f.amount || 0, '', `${f.recurrence || 'monthly'} (Day ${f.day || 1})`]),
    ...goals.map((g) => ['Savings Goal', g.name, g.target || 0, g.saved || 0, accountMap[g.accountId] || ''])
  ];
  const wsFg = XLSX.utils.aoa_to_sheet(fgRows);
  wsFg['!cols'] = autoSizeSheet(XLSX, fgRows);
  XLSX.utils.book_append_sheet(wb, wsFg, 'Fixed & Goals');

  // Sheet 6: Archive
  const archRows = [
    ['Month', 'Income', 'Spent', 'Necessities', 'Debts/Savings', 'Personal', 'Net Worth'],
    ...archive.map((a) => [a.month, a.income || 0, a.spent || 0, a.nec || 0, a.sav || 0, a.per || 0, a.netWorth ?? ''])
  ];
  const wsArch = XLSX.utils.aoa_to_sheet(archRows);
  wsArch['!cols'] = autoSizeSheet(XLSX, archRows);
  XLSX.utils.book_append_sheet(wb, wsArch, 'Archive');

  const filename = options.filename || `FlousPay_${options.allMonths ? 'All' : month}.xlsx`;
  const bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  if (options.download !== false) {
    triggerBlobDownload(blob, filename);
  }
  return { filename, blob, rowCount: filteredTxs.length };
}

// ---------------- 3C. UTF-8 BOM CSV Export ----------------

function csvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function exportCSV(options = {}) {
  const month = options.month || currentMonthIso();
  const lang = options.lang || getLang();
  const [accounts, transactions, settings] = await Promise.all([
    options.accounts ? Promise.resolve(options.accounts) : db.accounts.toArray(),
    options.transactions ? Promise.resolve(options.transactions) : db.transactions.toArray(),
    options.settings ? Promise.resolve(options.settings) : getSettings()
  ]);

  const mainCur = settings.currency || 'MAD';
  const rates = settings.exchangeRates || DEFAULT_EXCHANGE_RATES;
  const customCats = settings.customCategories || [];
  const accountMap = Object.fromEntries(accounts.map((a) => [a.id, a.name]));

  const rows = (options.allMonths
    ? transactions
    : transactions.filter((tx) => (tx.month || tx.date?.slice(0, 7)) === month)
  ).sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  const header = [
    t('date', {}, lang),
    'Type',
    t('category', {}, lang),
    t('from_account', {}, lang),
    t('to_account', {}, lang),
    t('amount', {}, lang),
    t('currency', {}, lang),
    `${t('amount', {}, lang)} (${mainCur})`,
    t('note', {}, lang)
  ].map(csvCell).join(',');

  const lines = rows.map((tx) => {
    const conv = convertCurrency(tx.amount, tx.currency || mainCur, mainCur, rates);
    return [
      tx.date || '',
      tx.type || 'expense',
      tx.type === TX_TYPES.TRANSFER ? t('transfer', {}, lang) : cn(tx.category, customCats, lang),
      accountMap[tx.accountId] || tx.accountId || '',
      tx.toAccountId ? (accountMap[tx.toAccountId] || tx.toAccountId) : '',
      tx.amount || 0,
      tx.currency || mainCur,
      conv,
      tx.note || ''
    ].map(csvCell).join(',');
  });

  // Prepend UTF-8 BOM (\uFEFF) so Excel opens Arabic, Darija, French, Spanish & Chinese cleanly
  const csvContent = `\uFEFF${[header, ...lines].join('\r\n')}`;
  const filename = options.filename || `FlousPay_${options.allMonths ? 'All' : month}.csv`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });

  if (options.download !== false) {
    triggerBlobDownload(blob, filename);
  }
  return { filename, csvContent, rowCount: rows.length };
}

// ---------------- 3D. Full JSON Backup & Restore ----------------

async function markBackupTimestamp(dateIso = todayIso()) {
  const existing = (await db.meta.get('ui_prefs'))?.value || {};
  await db.meta.put({
    key: 'ui_prefs',
    value: { ...existing, lastBackupDate: dateIso },
    updatedAt: Date.now()
  });
}

export async function exportJSON(options = {}) {
  const payload = await exportAllStores();
  const jsonText = JSON.stringify(payload, null, 2);
  const filename = options.filename || `FlousPay_Backup_${todayIso()}.json`;
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });

  if (options.download !== false) {
    triggerBlobDownload(blob, filename);
  }
  await markBackupTimestamp(todayIso());
  return { filename, payload, jsonText };
}

async function readJsonInput(input) {
  if (!input) throw new Error('No backup file or JSON provided.');
  if (typeof File !== 'undefined' && input instanceof File) {
    return JSON.parse(await input.text());
  }
  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return JSON.parse(await input.text());
  }
  if (typeof input === 'string') {
    return JSON.parse(input);
  }
  if (typeof input === 'object') {
    return input;
  }
  throw new Error('Unsupported backup input format.');
}

async function importLegacyV11Backup(v11) {
  await createPreMigrationBackup('pre_v11_restore');
  const now = Date.now();
  const curMonth = todayIso().slice(0, 7);
  const s = v11 || {};
  const settingsIn = s.settings || {};
  const mainCur = settingsIn.cur || 'MAD';

  const accounts = [
    { id: 'acc_cash', name: 'Cash', type: 'cash', currency: mainCur, initialBalance: 0, isDefault: true, archived: false, updatedAt: now },
    { id: 'acc_bank', name: 'Bank', type: 'bank', currency: mainCur, initialBalance: 0, isDefault: true, archived: false, updatedAt: now }
  ];

  const expTxs = (Array.isArray(s.exp) ? s.exp : []).map((e) => ({
    id: e.id || uid('tx'),
    type: TX_TYPES.EXPENSE,
    amount: Math.max(0, Number(e.amount) || 0),
    currency: mainCur,
    category: normalizeCategoryKey(e.cat),
    date: e.date || todayIso(),
    month: (e.date || todayIso()).slice(0, 7),
    note: e.note || '',
    accountId: e.w === 'card' ? 'acc_bank' : 'acc_cash',
    toAccountId: null,
    fromFixed: Boolean(e.fx),
    splitOther: typeof e.split === 'number' ? e.split : null,
    receiptImg: e.img || null,
    updatedAt: now
  }));

  const wdTxs = (Array.isArray(s.wd) ? s.wd : []).map((w) => {
    const d = w.date || todayIso();
    return {
      id: w.id || uid('tr'),
      type: TX_TYPES.TRANSFER,
      amount: Math.max(0, Number(w.amount) || 0),
      currency: mainCur,
      category: 'transfer',
      date: d,
      month: d.slice(0, 7),
      note: 'Cash withdrawal',
      accountId: 'acc_bank',
      toAccountId: 'acc_cash',
      updatedAt: now
    };
  });

  const debts = (Array.isArray(s.debts) ? s.debts : []).map((d) => ({
    id: d.id || uid('dbt'),
    name: String(d.name || ''),
    total: Math.max(0, Number(d.total) || 0),
    paid: Math.max(0, Number(d.paid) || 0),
    note: String(d.note || ''),
    due: String(d.due || ''),
    isPaidOff: (Number(d.total) || 0) > 0 && ((Number(d.total) || 0) - (Number(d.paid) || 0)) <= 0.001,
    updatedAt: now
  }));

  const lent = (Array.isArray(s.lent) ? s.lent : []).map((d) => ({
    id: d.id || uid('lnt'),
    name: String(d.name || ''),
    total: Math.max(0, Number(d.total) || 0),
    paid: Math.max(0, Number(d.paid) || 0),
    note: String(d.note || ''),
    due: String(d.due || ''),
    isPaidOff: (Number(d.total) || 0) > 0 && ((Number(d.total) || 0) - (Number(d.paid) || 0)) <= 0.001,
    updatedAt: now
  }));

  const fixed = (Array.isArray(s.fixed) ? s.fixed : []).map((f) => ({
    id: f.id || uid('fx'),
    name: String(f.name || ''),
    amount: Math.max(0, Number(f.amount) || 0),
    category: normalizeCategoryKey(f.cat || 'فواتير وتعبئة'),
    accountId: f.w === 'card' ? 'acc_bank' : 'acc_cash',
    day: Math.min(31, Math.max(0, parseInt(f.day, 10) || 0)),
    lastMonth: f.last || '',
    recurrence: 'monthly',
    updatedAt: now
  }));

  const goals = (Array.isArray(s.goals) ? s.goals : []).map((g) => ({
    id: g.id || uid('gol'),
    name: String(g.name || ''),
    target: Math.max(1, Number(g.target) || 100),
    saved: Math.max(0, Number(g.saved) || 0),
    updatedAt: now
  }));

  const archive = (Array.isArray(s.archive) ? s.archive : []).map((a) => ({
    ...a,
    updatedAt: now
  })).filter((a) => a.month);

  const settingsVal = {
    income: Math.max(0, Number(s.income) || 0),
    incomeByMonth: Number(s.income) > 0 ? { [curMonth]: Number(s.income) } : {},
    currency: mainCur,
    split: Array.isArray(settingsIn.split) && settingsIn.split.length === 3 ? settingsIn.split : [60, 20, 20],
    payday: Math.min(31, Math.max(1, parseInt(settingsIn.pd, 10) || 1)),
    debtMonthlyPay: Math.max(0, Number(settingsIn.pay) || 0),
    snowball: Boolean(settingsIn.snow),
    lastAccountId: settingsIn.lw === 'card' ? 'acc_bank' : 'acc_cash',
    caps: settingsIn.caps || {},
    exchangeRates: { ...DEFAULT_EXCHANGE_RATES, ...(settingsIn.exchangeRates || {}) },
    applied: s.applied || {},
    customCategories: Array.isArray(s.custom) ? s.custom : [],
    quickButtons: Array.isArray(s.quick) ? s.quick : []
  };

  await restoreAllStores({
    stores: {
      accounts,
      transactions: [...expTxs, ...wdTxs],
      envelopes: [],
      debts,
      lent,
      fixed,
      goals,
      archive,
      meta: [{ key: 'settings', value: settingsVal, updatedAt: now }]
    }
  });

  return {
    version: '11.1-migrated',
    counts: {
      accounts: accounts.length,
      transactions: expTxs.length + wdTxs.length,
      debts: debts.length,
      lent: lent.length,
      fixed: fixed.length,
      goals: goals.length,
      archive: archive.length
    }
  };
}

export async function importJSON(fileOrPayload) {
  const parsed = await readJsonInput(fileOrPayload);

  // Format 1: FlousPay v12.0 full IndexedDB store backup
  if (parsed && typeof parsed === 'object' && parsed.stores && typeof parsed.stores === 'object') {
    await restoreAllStores(parsed);
    return {
      version: parsed.appVersion || '12.0.0',
      counts: Object.fromEntries(
        Object.entries(parsed.stores).map(([k, arr]) => [k, Array.isArray(arr) ? arr.length : 0])
      )
    };
  }

  // Format 2: Legacy FlousPay v11.1 JSON backup
  if (parsed && typeof parsed === 'object' && ('exp' in parsed || 'debts' in parsed || 'income' in parsed || 'settings' in parsed)) {
    return importLegacyV11Backup(parsed);
  }

  throw new Error('Unrecognized FlousPay backup format.');
}
