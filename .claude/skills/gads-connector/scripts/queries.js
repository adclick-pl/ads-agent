import { enums } from 'google-ads-api';
import { getApiClient, getCustomer, unpackError } from './client.js';

/**
 * Format date in YYYY-MM-DD in local time
 * @param {Date} d
 * @returns {string} YYYY-MM-DD
 */
export function formatLocalPlainDate(d) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Format a Date as YYYY-MM-DD as seen in a given IANA timezone. Falls back to
 * local time if the timezone is invalid/unknown.
 * @param {Date} d
 * @param {string} [timezone] - e.g. "Europe/Warsaw"
 * @returns {string} YYYY-MM-DD
 */
export function formatInTimeZone(d, timezone) {
  if (!timezone) return formatLocalPlainDate(d);
  try {
    // en-CA gives ISO-like YYYY-MM-DD output.
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return formatLocalPlainDate(d);
  }
}

/**
 * Get the inclusive date range ending "today" (in the account's timezone) and
 * spanning `days` days back. Computing in the account timezone matches how
 * Google Ads evaluates dates server-side, avoiding off-by-one errors when the
 * operator's machine is in a different zone than the account.
 * @param {number} days
 * @param {string} [timezone] - account IANA timezone
 * @returns {{start: string, end: string}}
 */
export function calculateDateRange(days = 30, timezone) {
  const end = new Date();
  const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  return {
    start: formatInTimeZone(start, timezone),
    end: formatInTimeZone(end, timezone),
  };
}

/**
 * Fetch an account's IANA timezone (e.g. "Europe/Warsaw") so date ranges can be
 * computed correctly. Defaults to the machine's local zone if unavailable.
 * @param {string} customerId
 * @param {string} [loginCustomerId]
 * @returns {Promise<string>}
 */
export async function getAccountTimezone(customerId, loginCustomerId) {
  try {
    const customer = getCustomer(customerId, loginCustomerId);
    const rows = await customer.query('SELECT customer.time_zone FROM customer LIMIT 1');
    return rows[0]?.customer?.time_zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
}

/**
 * Standardizes micro amount to standard float (divide by 1,000,000)
 * @param {number|string} micros 
 * @returns {number}
 */
export function microsToStandard(micros) {
  if (micros === null || micros === undefined) return 0;
  return Number(micros) / 1000000;
}

/**
 * Optionally inject a concrete date range into a GAQL query, computed in the
 * account timezone. Mirrors how the `--days` flag works:
 *   - If the query contains `LAST_30_DAYS`, replace it with `BETWEEN 'a' AND 'b'`.
 *   - Else if the query has no date filter at all, prepend a default range.
 *   - If the query already specifies BETWEEN or a DURING macro, leave it alone.
 * @param {string} query
 * @param {{days?: number, timezone?: string}} opts
 * @returns {string}
 */
export function applyDateRange(query, { days, timezone } = {}) {
  if (!days) return query;
  const { start, end } = calculateDateRange(days, timezone);
  if (/LAST_30_DAYS/i.test(query)) {
    return query.replace(/LAST_30_DAYS/gi, `BETWEEN '${start}' AND '${end}'`);
  }
  if (/\bBETWEEN\b/i.test(query) || /DURING\s+LAST_\d+_DAYS/i.test(query)) {
    return query; // caller already specified a range
  }
  if (/\bWHERE\b/i.test(query)) {
    return query.replace(/\bWHERE\b/i, `WHERE segments.date BETWEEN '${start}' AND '${end}' AND`);
  }
  // No WHERE clause: insert one before ORDER BY / LIMIT if present, else append.
  const tail = query.match(/\b(ORDER\s+BY|LIMIT)\b/i);
  const clause = ` WHERE segments.date BETWEEN '${start}' AND '${end}' `;
  if (tail) {
    return query.slice(0, tail.index) + clause + query.slice(tail.index);
  }
  return `${query} ${clause}`;
}

/**
 * Executes a custom GAQL query and cleans/flattens the output.
 * Converts cost micros and formats percentages automatically.
 * @param {string} customerId - 10-digit customer ID
 * @param {string} query - GAQL query string
 * @param {{loginCustomerId?: string, days?: number, timezone?: string}} [opts]
 * @returns {Promise<Array<object>>} Flattened rows
 */
export async function runRawQuery(customerId, query, opts = {}) {
  try {
    const customer = getCustomer(customerId, opts.loginCustomerId);
    const finalQuery = applyDateRange(query, opts);
    const results = await customer.query(finalQuery);
    
    // Flatten rows for easy processing by LLMs/mini-agents
    return results.map(row => {
      const flattened = {};
      
      const traverse = (obj, prefix = '') => {
        if (!obj || typeof obj !== 'object') return;
        
        for (const [key, value] of Object.entries(obj)) {
          const fullKey = prefix ? `${prefix}.${key}` : key;
          
          if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
            traverse(value, fullKey);
          } else {
            // Automatically convert cost micros to standard currency values
            if (fullKey.includes('cost_micros') || fullKey.includes('amount_micros') || fullKey.includes('spend_micros')) {
              const standardKey = fullKey.replace('_micros', '');
              flattened[standardKey] = microsToStandard(value);
            }
            
            flattened[fullKey] = value;
          }
        }
      };

      traverse(row);
      return flattened;
    });
  } catch (error) {
    throw new Error(`Google Ads query failed: ${unpackError(error)}`);
  }
}

/**
 * List all enabled customer accounts under the current login/MCC account.
 * @param {string} [customerId] - Customer ID to start checking from
 * @returns {Promise<Array<object>>} Account details
 */
export async function listAccounts(customerId, opts = {}) {
  // Use login_customer_id or default customer_id as the parent
  const targetId = customerId || undefined;

  // `time_zone` and `currency_code` are here because the account registry stores
  // both, and `timezone` is load-bearing: `--days` windows are computed in the
  // account's zone, so a registry without it silently drifts by a day for any
  // account outside the operator's own zone.
  const query = `
    SELECT
      customer_client.id,
      customer_client.descriptive_name,
      customer_client.manager,
      customer_client.status,
      customer_client.time_zone,
      customer_client.currency_code,
      customer_client.applied_labels
    FROM customer_client
    WHERE customer_client.status = 'ENABLED'
  `;

  return runRawQuery(targetId, query, { loginCustomerId: opts.loginCustomerId });
}

/**
 * The domain an account advertises: final URLs of enabled ads, else of enabled
 * Performance Max asset groups (a PMax-only account has no ad_group_ad URLs).
 * Names the client folder when the account itself has no name in Google Ads.
 * `sklep.zielonyogrod.pl` → { hostname: 'sklep.zielonyogrod.pl', baseDomain: 'zielonyogrod', tld: 'pl' }.
 */
export async function domenaZReklam(customerId, { loginCustomerId } = {}) {
  const TLD = new Set(['pl', 'com', 'eu', 'net', 'org', 'es', 'de', 'uk', 'co', 'io', 'app', 'shop', 'store']);
  const zrodla = [
    ['ad_group_ad.ad.final_urls', "SELECT ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group_ad.status = 'ENABLED' LIMIT 20"],
    ['asset_group.final_urls', "SELECT asset_group.final_urls FROM asset_group WHERE asset_group.status = 'ENABLED' LIMIT 20"],
  ];
  for (const [pole, gaql] of zrodla) {
    let rows;
    try { rows = await runRawQuery(customerId, gaql, { loginCustomerId }); } catch { continue; }
    for (const u of rows.flatMap((r) => r[pole] || [])) {
      let hostname;
      try { hostname = new URL(u).hostname.replace(/^www\./, ''); } catch { continue; }
      const parts = hostname.split('.').filter(Boolean);
      if (parts.length < 2) continue;
      const baseDomain = [...parts].reverse().find((x) => !TLD.has(x)) || '';
      if (baseDomain) return { hostname, baseDomain, tld: parts[parts.length - 1] };
    }
  }
  return { hostname: null, baseDomain: '', tld: '' };
}

/**
 * Enumerate EVERY account the authenticated user can reach — not just one MCC's
 * children. Two sources are merged:
 *   1. Accounts shared directly with the user (`listAccessibleCustomers`). These
 *      may be plain clients (e.g. a client added you to their own account) or
 *      manager (MCC) accounts. They are queried directly, with no MCC login.
 *   2. For every manager among those, all descendant child accounts
 *      (`customer_client` under that MCC).
 *
 * Each returned row carries the `login_customer_id` you must pass to query that
 * account: the account's OWN id for a directly-shared account, or the MCC id for a
 * child account. Never empty: `getCustomer` fills an empty login with the default
 * MCC from google-ads.yaml, and a directly-shared account outside that MCC then
 * fails with "User doesn't have permission". Own id as login = query it directly. Rows are de-duplicated by account id; if an account
 * is reachable both ways, the direct path wins (it needs no MCC login).
 *
 * @returns {Promise<Array<{id:string, descriptive_name:string, manager:boolean,
 *   status:string|number|null, currency_code:string|null,
 *   login_customer_id:string|null, source:string}>>}
 */
export async function listAccessibleAccounts() {
  const { api, config } = getApiClient();

  let resourceNames;
  try {
    const res = await api.listAccessibleCustomers(config.refresh_token);
    resourceNames = res?.resource_names || (Array.isArray(res) ? res : []);
  } catch (error) {
    throw new Error(`listAccessibleCustomers failed: ${unpackError(error)}`);
  }
  const topLevelIds = resourceNames.map((rn) => String(rn).split('/').pop());

  // Query each top-level account in its OWN context (no MCC login) to learn its
  // name + whether it's a manager. Done in parallel; failures degrade to a stub.
  const topLevel = await Promise.all(topLevelIds.map(async (id) => {
    try {
      const customer = api.Customer({ customer_id: id, refresh_token: config.refresh_token });
      const rows = await customer.query(
        'SELECT customer.id, customer.descriptive_name, customer.manager, customer.status, customer.currency_code, customer.time_zone FROM customer LIMIT 1'
      );
      const c = rows[0]?.customer || {};
      return {
        id,
        descriptive_name: c.descriptive_name || '',
        manager: !!c.manager,
        status: c.status ?? null,
        currency_code: c.currency_code ?? null,
        time_zone: c.time_zone ?? null,
        login_customer_id: id,
        source: 'direct',
      };
    } catch (error) {
      return {
        id,
        descriptive_name: '',
        manager: null,
        status: 'INACCESSIBLE',
        currency_code: null,
        login_customer_id: null,
        source: 'direct',
        error: (error.message || '').slice(0, 80),
      };
    }
  }));

  // For every reachable manager, list its child accounts (one query per MCC
  // returns all descendants). Children record the MCC as their login id.
  const managerIds = topLevel.filter((a) => a.manager).map((a) => a.id);
  const childGroups = await Promise.all(managerIds.map(async (mccId) => {
    try {
      const accounts = await listAccounts(mccId, { loginCustomerId: mccId });
      return accounts.map((acc) => ({
        id: String(acc['customer_client.id']),
        descriptive_name: acc['customer_client.descriptive_name'] || '',
        manager: !!acc['customer_client.manager'],
        status: acc['customer_client.status'] ?? null,
        currency_code: acc['customer_client.currency_code'] ?? null,
        time_zone: acc['customer_client.time_zone'] ?? null,
        login_customer_id: mccId,
        source: `mcc:${mccId}`,
      }));
    } catch {
      return [];
    }
  }));

  // Merge, de-duplicating by id. Direct access wins over an MCC path so the
  // caller doesn't need a login id when one isn't required.
  const byId = new Map();
  for (const row of [...topLevel, ...childGroups.flat()]) {
    const existing = byId.get(row.id);
    if (!existing) {
      byId.set(row.id, row);
    } else if (existing.source.startsWith('mcc:') && row.source === 'direct') {
      byId.set(row.id, row);
    }
  }

  return [...byId.values()].sort((a, b) =>
    (a.descriptive_name || '').localeCompare(b.descriptive_name || '', 'pl')
  );
}

/**
 * Retrieve campaign performance details.
 * @param {string} customerId 
 * @param {number} [days=30] 
 * @returns {Promise<Array<object>>} Campaigns
 */
export async function getCampaigns(customerId, days = 30, opts = {}) {
  // opts.range = { start, end } (YYYY-MM-DD) wins over the rolling `days` window —
  // e.g. to end on yesterday (complete days) instead of including today's partial data.
  const { start, end } = opts.range || calculateDateRange(days, opts.timezone);
  // Decoded alongside the raw codes, never instead of them: `type` and `status` are
  // consumed downstream as NUMBERS (report code keys its own channel table off them),
  // so renaming them in place would silently blank those columns.
  const CS = enums.CampaignStatus;
  const ACT = enums.AdvertisingChannelType;
  const query = `
    SELECT
      campaign.id,
      campaign.name,
      campaign.status,
      campaign.advertising_channel_type,
      campaign_budget.amount_micros,
      metrics.clicks,
      metrics.impressions,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value,
      metrics.search_impression_share
    FROM campaign
    WHERE segments.date BETWEEN '${start}' AND '${end}'
      AND campaign.status IN ('ENABLED', 'PAUSED')
    ORDER BY metrics.cost_micros DESC
  `;

  const rows = await runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });
  
  // Calculate supplementary metrics like CTR, CPC, and ROAS
  return rows.map(row => {
    const cost = row['metrics.cost'] || 0;
    const clicks = row['metrics.clicks'] || 0;
    const conversions = row['metrics.conversions'] || 0;
    const convValue = row['metrics.conversions_value'] || 0;
    const impressions = row['metrics.impressions'] || 0;

    return {
      id: row['campaign.id'],
      name: row['campaign.name'],
      status: row['campaign.status'],
      type: row['campaign.advertising_channel_type'],
      // Same values as `status` / `type`, resolved through the library's own enums so
      // the numbering always matches the API version actually in use.
      statusName: CS[row['campaign.status']] || String(row['campaign.status'] ?? ''),
      typeName: ACT[row['campaign.advertising_channel_type']]
        || String(row['campaign.advertising_channel_type'] ?? ''),
      budget: row['campaign_budget.amount'] || 0,
      clicks,
      impressions,
      cost,
      conversions,
      conversion_value: convValue,
      ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
      cpc: clicks > 0 ? cost / clicks : 0,
      roas: cost > 0 ? convValue / cost : 0,
      // Search impression share (0..1) — null for non-Search campaigns (Display/PMax/etc.)
      impression_share: row['metrics.search_impression_share'] ?? null
    };
  });
}

/**
 * Retrieve keyword performance and quality scores.
 * @param {string} customerId 
 * @param {number} [days=30] 
 * @returns {Promise<Array<object>>} Keywords
 */
export async function getKeywords(customerId, days = 30, opts = {}) {
  const { start, end } = calculateDateRange(days, opts.timezone);
  const query = `
    SELECT
      campaign.name,
      ad_group.name,
      ad_group_criterion.criterion_id,
      ad_group_criterion.keyword.text,
      ad_group_criterion.keyword.match_type,
      ad_group_criterion.status,
      ad_group_criterion.quality_info.quality_score,
      metrics.clicks,
      metrics.impressions,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value
    FROM keyword_view
    WHERE segments.date BETWEEN '${start}' AND '${end}'
      AND ad_group_criterion.status IN ('ENABLED', 'PAUSED')
    ORDER BY metrics.cost_micros DESC
  `;

  return runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });
}

/**
 * Keyword Planner research — generate keyword ideas (avg monthly searches,
 * competition, top-of-page bid range) from seed keywords and/or a landing URL.
 *
 * NOTE: this is NOT GAQL. It calls `KeywordPlanIdeaService.generateKeywordIdeas`,
 * a separate Google Ads API service (same auth/client). Kept deliberately minimal
 * so a script can build on top of it (expand a keyword base, cluster, score, etc.).
 *
 * @param {string} customerId - 10-digit account ID (needed even for pure research)
 * @param {{loginCustomerId?: string, keywords?: string[], url?: string,
 *          geoTargetId?: string|number, languageId?: string|number,
 *          network?: string, pageSize?: number}} [opts]
 *   Defaults target Poland (geo 2616) + Polish (language 1030); override as needed.
 * @returns {Promise<Array<object>>} Ideas sorted by avg monthly searches (desc)
 */
export async function getKeywordIdeas(customerId, opts = {}) {
  const {
    loginCustomerId,
    keywords = [],
    url,
    geoTargetId = '2616', // Poland
    languageId = '1030',  // Polish
    network = 'GOOGLE_SEARCH',
    pageSize = 1000,
  } = opts;

  const cleanCustomerId = String(customerId || '').replace(/-/g, '');
  if (!cleanCustomerId) {
    throw new Error('keyword-ideas requires a customer ID (--account / --customer).');
  }

  const seeds = (keywords || []).map((k) => String(k).trim()).filter(Boolean);
  if (seeds.length === 0 && !url) {
    throw new Error('keyword-ideas requires at least --keywords="a,b" and/or --url=https://...');
  }

  const request = {
    customer_id: cleanCustomerId,
    language: `languageConstants/${String(languageId).replace(/[^0-9]/g, '')}`,
    geo_target_constants: [`geoTargetConstants/${String(geoTargetId).replace(/[^0-9]/g, '')}`],
    keyword_plan_network: network,
    page_size: Number(pageSize),
  };

  // Seed type: keyword + URL > URL only > keywords only.
  if (seeds.length && url) {
    request.keyword_and_url_seed = { url, keywords: seeds };
  } else if (url) {
    request.url_seed = { url };
  } else {
    request.keyword_seed = { keywords: seeds };
  }

  try {
    const customer = getCustomer(cleanCustomerId, loginCustomerId);
    const response = await customer.keywordPlanIdeas.generateKeywordIdeas(request);
    const results = Array.isArray(response) ? response : (response?.results || []);

    return results
      .map((r) => {
        const m = r.keyword_idea_metrics || {};
        return {
          keyword: r.text,
          avg_monthly_searches: Number(m.avg_monthly_searches || 0),
          competition: m.competition ?? null,
          competition_index: m.competition_index != null ? Number(m.competition_index) : null,
          low_top_of_page_bid: microsToStandard(m.low_top_of_page_bid_micros),
          high_top_of_page_bid: microsToStandard(m.high_top_of_page_bid_micros),
        };
      })
      .sort((a, b) => b.avg_monthly_searches - a.avg_monthly_searches);
  } catch (error) {
    throw new Error(`Keyword Planner request failed: ${unpackError(error)}`);
  }
}

/**
 * Retrieve search term queries, highlighting high cost or converting terms.
 * @param {string} customerId 
 * @param {number} [days=30] 
 * @param {number} [minCost=0] 
 * @returns {Promise<Array<object>>} Search terms
 */
export async function getSearchTerms(customerId, days = 30, minCost = 0, opts = {}) {
  // opts.range = { start, end } (YYYY-MM-DD) wins over the rolling `days` window.
  const { start, end } = opts.range || calculateDateRange(days, opts.timezone);

  // Opt-in: the triggering keyword (`segments.keyword.info.text`) plus its match
  // type (`segments.keyword.info.match_type`, enum 2=EXACT/3=PHRASE/4=BROAD). Both
  // belong to the same `segments.keyword` message, so adding match_type does not
  // split rows further — it's a property of the keyword `text` already breaks on.
  // It's a SEGMENT, so it splits a search term into one row per matched keyword —
  // only add it when the caller wants that breakdown, to keep the default row shape
  // unchanged.
  const keywordField = opts.includeKeyword
    ? '\n      segments.keyword.info.text,\n      segments.keyword.info.match_type,'
    : '';

  const query = `
    SELECT
      campaign.name,
      ad_group.name,
      search_term_view.search_term,
      search_term_view.status,${keywordField}
      metrics.clicks,
      metrics.impressions,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value
    FROM search_term_view
    WHERE segments.date BETWEEN '${start}' AND '${end}'
    ORDER BY metrics.cost_micros DESC
  `;

  const results = await runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });

  // Apply post-retrieval filtering for clean currency cost
  return results.filter(row => {
    const cost = row['metrics.cost'] || 0;
    return cost >= minCost;
  });
}

/**
 * Retrieve raw search terms for Performance Max campaigns.
 *
 * PMax search terms do NOT appear in `search_term_view` (that view returns 0 rows
 * for PMax). They live in `campaign_search_term_view` via the field
 * `campaign_search_term_view.search_term`. Do NOT use `segments.search_term`
 * (raises "incompatible segment") nor `keyword.info.text` with this view.
 *
 * @param {string} customerId
 * @param {number} [days=30]
 * @param {{loginCustomerId?: string, timezone?: string, campaignId?: string|number}} [opts]
 *   Pass `campaignId` to restrict results to a single campaign.
 * @returns {Promise<Array<object>>} Search terms
 */
export async function getPmaxSearchTerms(customerId, days = 30, opts = {}) {
  const { start, end } = calculateDateRange(days, opts.timezone);

  const campaignFilter = opts.campaignId
    ? `\n      AND campaign.id = ${String(opts.campaignId).replace(/[^0-9]/g, '')}`
    : '';

  const query = `
    SELECT
      campaign.name,
      campaign_search_term_view.search_term,
      metrics.impressions,
      metrics.clicks,
      metrics.cost_micros,
      metrics.conversions,
      metrics.conversions_value
    FROM campaign_search_term_view
    WHERE segments.date BETWEEN '${start}' AND '${end}'${campaignFilter}
    ORDER BY metrics.impressions DESC
  `;

  return runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });
}

/**
 * Get active placements list (display & video domains) for exclusions check.
 * @param {string} customerId 
 * @param {number} [days=30] 
 * @returns {Promise<Array<object>>} Placements
 */
export async function getPlacementPerformance(customerId, days = 30, opts = {}) {
  const { start, end } = calculateDateRange(days, opts.timezone);
  const query = `
    SELECT
      campaign.name,
      ad_group.name,
      detail_placement_view.placement,
      detail_placement_view.placement_type,
      metrics.clicks,
      metrics.impressions,
      metrics.cost_micros,
      metrics.conversions
    FROM detail_placement_view
    WHERE segments.date BETWEEN '${start}' AND '${end}'
    ORDER BY metrics.cost_micros DESC
  `;

  return runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });
}

/**
 * Fetch a single campaign budget by ID, so a mutation can compare the requested
 * amount against the current one (SafetyLimits). Returns null if not found.
 * @param {string} customerId
 * @param {string|number} budgetId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<object|null>} Flattened budget row (incl. `campaign_budget.amount`)
 */
export async function getBudgetById(customerId, budgetId, opts = {}) {
  const cleanBudgetId = String(budgetId).replace(/[^0-9]/g, '');
  const query = `
    SELECT
      campaign_budget.id,
      campaign_budget.name,
      campaign_budget.amount_micros
    FROM campaign_budget
    WHERE campaign_budget.id = ${cleanBudgetId}
    LIMIT 1
  `;
  const rows = await runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });
  return rows[0] || null;
}

/**
 * Get budgets of campaigns.
 * @param {string} customerId
 * @returns {Promise<Array<object>>} Budgets
 */
export async function getBudgets(customerId, opts = {}) {
  const query = `
    SELECT
      campaign_budget.id,
      campaign_budget.name,
      campaign_budget.amount_micros,
      campaign_budget.status,
      campaign_budget.delivery_method
    FROM campaign_budget
    WHERE campaign_budget.status = 'ENABLED'
  `;
  return runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });
}

// ---------------------------------------------------------------------------
// Change history (change_event)
// ---------------------------------------------------------------------------

// Campaign bidding scheme is a oneof: exactly one of these keys is set.
// Key uppercased = BiddingStrategyType name (bidding_strategy = portfolio).
const BIDDING_SCHEME_KEYS = [
  'bidding_strategy', 'commission', 'manual_cpa', 'manual_cpc', 'manual_cpm', 'manual_cpv',
  'maximize_conversions', 'maximize_conversion_value', 'target_cpa', 'target_impression_share',
  'target_roas', 'target_spend', 'percent_cpc', 'target_cpm', 'fixed_cpm', 'target_cpv',
];
// A scheme with no parameters set (e.g. Maximize conversions without a target) is an
// empty object, which the API response omits — that side of the change looks empty.
export const NO_PARAMS = 'NO_PARAMS';
const NO_PARAMS_LABEL = 'strategy without parameters (MAXIMIZE_CONVERSIONS / MAXIMIZE_CONVERSION_VALUE without target, or TARGET_SPEND)';
const NO_PARAMS_TYPES = new Set(['MAXIMIZE_CONVERSIONS', 'MAXIMIZE_CONVERSION_VALUE', 'TARGET_SPEND']);

// Where a status change keeps `status`, by resource type. AD has no status of its
// own — an ad's status lives on AD_GROUP_AD.
const STATUS_RESOURCE = { CAMPAIGN: 'campaign', AD_GROUP: 'ad_group', AD_GROUP_AD: 'ad_group_ad' };
const STATUS_ENUM = { CAMPAIGN: 'CampaignStatus', AD_GROUP: 'AdGroupStatus', AD_GROUP_AD: 'AdGroupAdStatus' };

function biddingSchemeOf(campaign) {
  const key = BIDDING_SCHEME_KEYS.find((k) => campaign?.[k] !== undefined);
  if (!key) return NO_PARAMS;
  return key === 'bidding_strategy' ? 'PORTFOLIO' : key.toUpperCase();
}

/**
 * Bidding strategy switch on a campaign update, or null. A switch shows up in
 * changed_fields only as the old scheme's field (leaving Manual CPC reads as
 * `manual_cpc.enhanced_cpc_enabled`), so the scheme set on each side decides.
 * A real eCPC toggle keeps manual_cpc on both sides; adding or removing the
 * optional target (tCPA, tROAS, CPC cap) empties one side without a switch.
 */
function biddingSwitch(e, paths, resourceType, operation) {
  if (resourceType !== 'CAMPAIGN' || operation !== 'UPDATE') return null;
  if (!paths.some((p) => BIDDING_SCHEME_KEYS.includes(p.split('.')[0]))) return null;
  const oldB = biddingSchemeOf(e.old_resource?.campaign);
  const newB = biddingSchemeOf(e.new_resource?.campaign);
  const targetOnly = (a, b) => a === NO_PARAMS && NO_PARAMS_TYPES.has(b);
  if (oldB === newB || targetOnly(oldB, newB) || targetOnly(newB, oldB)) return null;
  return { old: oldB, new: newB };
}

/**
 * Account change events (change_event), decoded and enriched. The one place that
 * interprets change_event: `getChangeHistory` (CLI) and the monitoring archive in
 * Adsagent Pro both build on it.
 *
 * Handles the traps a raw GAQL pull of change_event walks into:
 *  1. Enums arrive as numbers — names decoded via the library's `enums`.
 *  2. Criterion changes carry no keyword text — resolved with a lookup that depends
 *     on the level: ad_group_criterion (group) vs campaign_criterion (campaign).
 *  3. Bidding strategy switches masquerade as field edits — see `biddingSwitch`.
 *     An empty new side is filled from the campaign's current strategy when it is
 *     the campaign's last switch in the window.
 *  4. Status sits on a different resource per type — see `STATUS_RESOURCE`.
 *
 * NOTE: the API keeps change_event for the last 30 days only; `days` is capped at
 * 29. change_event queries require LIMIT (max 10000).
 *
 * @param {string} customerId - 10-digit customer ID
 * @param {{days?: number, loginCustomerId?: string, timezone?: string, user?: string}} [opts]
 *   opts.days - lookback window (default 14, capped at 29); opts.user - filter by
 *   user email(s), comma-separated
 * @returns {Promise<Array<object>>} Events, oldest first: ts, date, resourceName,
 *   resourceType / resourceTypeCode, operation / operationCode, campaign (name),
 *   campaignResource, user, paths, level ('ad_group' | 'campaign' for criteria),
 *   criterion {text, match, negative, status} (codes), oldBudgetMicros /
 *   newBudgetMicros, oldStatus / newStatus (codes; present on status changes),
 *   oldBidding / newBidding (BiddingStrategyType name or NO_PARAMS)
 */
export async function getChangeEvents(customerId, opts = {}) {
  const RT = enums.ChangeEventResourceType;
  const OP = enums.ResourceChangeOperation;
  const BS = enums.BiddingStrategyType;

  const effectiveDays = Math.min(opts.days ?? 14, 29);
  const { start, end } = calculateDateRange(effectiveDays, opts.timezone);
  const customer = getCustomer(customerId, opts.loginCustomerId);

  const userFilter = opts.user
    ? `AND change_event.user_email IN (${String(opts.user).split(',').map((u) => `'${u.trim()}'`).join(', ')})`
    : '';

  let rows;
  try {
    rows = await customer.query(`
      SELECT
        change_event.change_date_time,
        change_event.change_resource_type,
        change_event.change_resource_name,
        change_event.resource_change_operation,
        change_event.campaign,
        change_event.ad_group,
        change_event.changed_fields,
        change_event.user_email,
        change_event.old_resource,
        change_event.new_resource
      FROM change_event
      WHERE change_event.change_date_time >= '${start} 00:00:00'
        AND change_event.change_date_time <= '${end} 23:59:59'
        ${userFilter}
      ORDER BY change_event.change_date_time ASC
      LIMIT 10000
    `);
  } catch (error) {
    const err = new Error(unpackError(error));
    err.errors = error?.errors; // callers read error codes (e.g. CUSTOMER_NOT_ENABLED)
    throw err;
  }
  rows = rows.filter((r) => r.change_event?.change_date_time
    && !r.change_event.change_date_time.startsWith('0001-01-01'));

  // Batch lookups: campaign names + current strategy, criterion texts (level decides the resource).
  const uniq = (arr) => [...new Set(arr.filter(Boolean))];
  const inClause = (names) => names.map((n) => `'${n}'`).join(', ');
  const ofType = (t) => uniq(rows
    .filter((r) => r.change_event.change_resource_type === t)
    .map((r) => r.change_event.change_resource_name));

  const lookup = async (resource, names) => {
    if (names.length === 0) return {};
    const map = {};
    try {
      const res = await customer.query(`
        SELECT ${resource}.resource_name, ${resource}.keyword.text,
               ${resource}.keyword.match_type, ${resource}.negative, ${resource}.status
        FROM ${resource}
        WHERE ${resource}.resource_name IN (${inClause(names)})
      `);
      for (const r of res) {
        const c = r[resource];
        map[c.resource_name] = { text: c.keyword?.text, match: c.keyword?.match_type, negative: c.negative, status: c.status };
      }
    } catch { /* removed resources simply stay unresolved */ }
    return map;
  };

  const campaignNames = uniq(rows.map((r) => r.change_event.campaign));
  const campBidding = {};
  const [campMap, kwMap, ccMap] = await Promise.all([
    (async () => {
      if (campaignNames.length === 0) return {};
      const map = {};
      try {
        const res = await customer.query(`
          SELECT campaign.resource_name, campaign.name, campaign.bidding_strategy_type FROM campaign
          WHERE campaign.resource_name IN (${inClause(campaignNames)})
        `);
        for (const r of res) {
          map[r.campaign.resource_name] = r.campaign.name;
          const t = r.campaign.bidding_strategy_type;
          campBidding[r.campaign.resource_name] = typeof t === 'number' ? BS[t] : t;
        }
      } catch { /* deleted campaigns keep their resource name */ }
      return map;
    })(),
    lookup('ad_group_criterion', ofType(RT.AD_GROUP_CRITERION)),
    lookup('campaign_criterion', ofType(RT.CAMPAIGN_CRITERION)),
  ]);

  const events = rows.map((r) => {
    const e = r.change_event;
    const paths = Array.isArray(e.changed_fields?.paths) ? e.changed_fields.paths : [];
    const resourceType = RT[e.change_resource_type] || String(e.change_resource_type);
    const operation = OP[e.resource_change_operation] || String(e.resource_change_operation);
    const ev = {
      ts: e.change_date_time,
      date: e.change_date_time.substring(0, 10),
      resourceName: e.change_resource_name,
      resourceType,
      resourceTypeCode: e.change_resource_type,
      operation,
      operationCode: e.resource_change_operation,
      campaign: campMap[e.campaign] || e.campaign || '',
      campaignResource: e.campaign || null,
      user: e.user_email || null,
      paths,
      level: null,
      criterion: null,
    };

    if (resourceType === 'AD_GROUP_CRITERION' || resourceType === 'CAMPAIGN_CRITERION') {
      const isCamp = resourceType === 'CAMPAIGN_CRITERION';
      ev.level = isCamp ? 'campaign' : 'ad_group';
      const c = (isCamp ? ccMap : kwMap)[e.change_resource_name];
      if (c && c.text != null) ev.criterion = c;
    }

    if (resourceType === 'CAMPAIGN_BUDGET') {
      const o = e.old_resource?.campaign_budget?.amount_micros;
      const n = e.new_resource?.campaign_budget?.amount_micros;
      if (o != null) ev.oldBudgetMicros = Number(o);
      if (n != null) ev.newBudgetMicros = Number(n);
    }

    const statusRes = STATUS_RESOURCE[resourceType];
    if (statusRes && paths.includes('status')) {
      ev.oldStatus = e.old_resource?.[statusRes]?.status ?? null;
      ev.newStatus = e.new_resource?.[statusRes]?.status ?? null;
    }

    const bid = biddingSwitch(e, paths, resourceType, operation);
    if (bid) {
      ev.oldBidding = bid.old;
      ev.newBidding = bid.new;
    }
    return ev;
  });

  // Last switch per campaign: an empty new side is the strategy the campaign runs now.
  const seen = new Set();
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (!ev.oldBidding || seen.has(ev.campaignResource)) continue;
    seen.add(ev.campaignResource);
    const now = campBidding[ev.campaignResource];
    if (ev.newBidding === NO_PARAMS && NO_PARAMS_TYPES.has(now)) ev.newBidding = now;
  }
  return events;
}

/**
 * Account change history (change_event) as flat rows for the CLI: who changed
 * what, when. Interpretation lives in `getChangeEvents`; this only shapes rows
 * and writes the one-line `detail`.
 *
 * @param {string} customerId - 10-digit customer ID
 * @param {number} [days=14] - lookback window (capped at 29)
 * @param {{loginCustomerId?: string, timezone?: string, user?: string}} [opts]
 *   opts.user - filter by user email(s), comma-separated
 * @returns {Promise<Array<object>>} Flat rows: datetime, date, user, operation,
 *   resourceType, campaign, keyword, matchType, negative, level, changedFields,
 *   oldBudget, newBudget, oldStatus, newStatus, oldBidding, newBidding, detail
 */
export async function getChangeHistory(customerId, days = 14, opts = {}) {
  const MT = enums.KeywordMatchType;
  const events = await getChangeEvents(customerId, { ...opts, days });
  const biddingLabel = (b) => (b === NO_PARAMS ? NO_PARAMS_LABEL : b);

  return events.map((ev) => {
    const out = {
      datetime: ev.ts,
      date: ev.date,
      user: ev.user,
      operation: ev.operation,
      resourceType: ev.resourceType,
      campaign: ev.campaign,
      keyword: null,
      matchType: null,
      negative: null,
      level: ev.level,
      changedFields: ev.paths.join('; '),
      detail: '',
    };

    if (ev.level) {
      const c = ev.criterion;
      if (c) {
        out.keyword = c.text;
        out.matchType = MT[c.match] || null;
        out.negative = c.negative ?? null;
        out.detail = `${c.negative ? 'NEGATIVE' : 'keyword'}: ${c.text}`;
      } else {
        out.detail = 'criterion (text unavailable — removed?)';
      }
    }

    if (ev.resourceType === 'CAMPAIGN_BUDGET') {
      if (ev.oldBudgetMicros != null) out.oldBudget = ev.oldBudgetMicros / 1_000_000;
      if (ev.newBudgetMicros != null) out.newBudget = ev.newBudgetMicros / 1_000_000;
      out.detail = `budget: ${out.oldBudget ?? '?'} → ${out.newBudget ?? '?'}`;
    }

    if ('oldStatus' in ev) {
      const S = enums[STATUS_ENUM[ev.resourceType]];
      out.oldStatus = S[ev.oldStatus] || null;
      out.newStatus = S[ev.newStatus] || null;
      out.detail = `status: ${out.oldStatus ?? '?'} → ${out.newStatus ?? '?'}`;
    }

    if (ev.oldBidding) {
      out.oldBidding = ev.oldBidding;
      out.newBidding = ev.newBidding;
      out.detail = `bidding strategy: ${biddingLabel(ev.oldBidding)} → ${biddingLabel(ev.newBidding)}`;
    }

    if (!out.detail) out.detail = out.changedFields;
    return out;
  });
}

/**
 * Read the current Final URLs for a set of ads or keywords, keyed by resource
 * name. Used to build a before→after diff for the `update-ad-url` /
 * `update-keyword-url` dry-run so the operator sees exactly what changes.
 *
 * @param {string} customerId
 * @param {'ad'|'keyword'} entity
 * @param {Array<string>} resourceNames - full resource names to look up
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Map<string, string[]>>} resourceName → current final_urls
 */
export async function getCurrentFinalUrls(customerId, entity, resourceNames, opts = {}) {
  const map = new Map();
  const names = [...new Set(resourceNames.filter(Boolean))];
  if (names.length === 0) return map;

  // GAQL IN-lists have a practical size limit; chunk to stay well under it.
  const CHUNK = 200;
  const inList = (arr) => arr.map((n) => `'${String(n).replace(/'/g, "")}'`).join(', ');

  for (let i = 0; i < names.length; i += CHUNK) {
    const chunk = names.slice(i, i + CHUNK);
    const query = entity === 'ad'
      ? `SELECT ad_group_ad.ad.resource_name, ad_group_ad.ad.final_urls
         FROM ad_group_ad
         WHERE ad_group_ad.ad.resource_name IN (${inList(chunk)})`
      : `SELECT ad_group_criterion.resource_name, ad_group_criterion.final_urls
         FROM ad_group_criterion
         WHERE ad_group_criterion.resource_name IN (${inList(chunk)})`;
    const rows = await runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      const rn = entity === 'ad' ? r['ad_group_ad.ad.resource_name'] : r['ad_group_criterion.resource_name'];
      const urls = entity === 'ad' ? r['ad_group_ad.ad.final_urls'] : r['ad_group_criterion.final_urls'];
      if (rn) map.set(rn, urls || []);
    }
  }
  return map;
}

/**
 * Detect the level of a sitelink *_asset LINK resource name.
 * @param {string} rn - e.g. customers/1/campaignAssets/2~3~SITELINK
 * @returns {'campaign'|'ad_group'|'customer'}
 */
/**
 * List the campaigns that already EXIST on the account (ENABLED or PAUSED),
 * as `{campaignId, name, status, channelType, budgetId, budgetName, budgetAmount}`.
 *
 * `create-campaigns` reads this to converge instead of accumulating: a campaign
 * whose name is already on the account is skipped, not duplicated. A paused
 * campaign counts as "exists" — a re-run must never resurrect what someone
 * deliberately paused, and the no-delete policy means a duplicate campaign can
 * only ever be hidden, not taken back.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{campaignId:string, name:string, status:number|string,
 *                          channelType:number|string, budgetId:string|null,
 *                          budgetName:string, budgetAmount:number|null}>>}
 */
export async function getExistingCampaigns(customerId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const rows = await runRawQuery(clean,
    `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type,
            campaign_budget.id, campaign_budget.name, campaign_budget.amount_micros
     FROM campaign
     WHERE campaign.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  return rows.map((r) => ({
    campaignId: String(r['campaign.id']),
    name: r['campaign.name'] || '',
    status: r['campaign.status'],
    channelType: r['campaign.advertising_channel_type'],
    budgetId: r['campaign_budget.id'] ? String(r['campaign_budget.id']) : null,
    budgetName: r['campaign_budget.name'] || '',
    budgetAmount: r['campaign_budget.amount_micros'] != null ? Number(r['campaign_budget.amount_micros']) / 1000000 : null,
  }));
}

/**
 * Budgets already on the account, keyed by lower-cased name.
 *
 * Google happily accepts two budgets with the same name, which leaves an account
 * with "[Search] Brand" twice and no way to tell them apart in a report. So
 * `create-campaigns` reuses a same-named budget rather than minting a second one —
 * and reports the reuse (plus the amount it found) instead of silently rewriting
 * it, because changing a live budget belongs to `update-budget`, where the 40%
 * SafetyLimit lives.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Map<string,{budgetId:string, name:string, amount:number|null, explicitlyShared:boolean}>>}
 */
export async function getBudgetsByName(customerId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const rows = await runRawQuery(clean,
    `SELECT campaign_budget.id, campaign_budget.name, campaign_budget.amount_micros,
            campaign_budget.explicitly_shared
     FROM campaign_budget
     WHERE campaign_budget.status = 'ENABLED'`,
    { loginCustomerId: opts.loginCustomerId });
  const out = new Map();
  for (const r of rows) {
    const name = r['campaign_budget.name'] || '';
    if (!name) continue;
    const key = name.toLowerCase();
    if (out.has(key)) continue; // first one wins; the duplicate is exactly what we refuse to add to
    out.set(key, {
      budgetId: String(r['campaign_budget.id']),
      name,
      amount: r['campaign_budget.amount_micros'] != null ? Number(r['campaign_budget.amount_micros']) / 1000000 : null,
      explicitlyShared: !!r['campaign_budget.explicitly_shared'],
    });
  }
  return out;
}

/**
 * List the ad groups that already EXIST in the given campaigns (ENABLED or
 * PAUSED — not removed), as `{campaignId, adGroupId, name, status}`.
 *
 * Serves two jobs: it lets `create-ad-groups` converge (skip a group whose name
 * is already there) and it lets `add-keywords` resolve `campaign_id` +
 * `ad_group_name` → adGroupId, so a keyword file can be written against names a
 * human recognises instead of IDs that don't exist until the groups are created.
 * A paused group counts as "exists" — a re-run must not resurrect what we
 * deliberately paused.
 *
 * @param {string} customerId
 * @param {Array<string|number>} campaignIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{campaignId:string, adGroupId:string, name:string, status:number|string}>>}
 */
export async function getAdGroupsByCampaign(customerId, campaignIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((campaignIds || []).map((c) => String(c).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = await runRawQuery(clean,
    `SELECT campaign.id, ad_group.id, ad_group.name, ad_group.status
     FROM ad_group
     WHERE campaign.id IN (${ids.join(',')}) AND ad_group.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  return rows.map((r) => ({
    campaignId: String(r['campaign.id']),
    adGroupId: String(r['ad_group.id']),
    name: r['ad_group.name'] || '',
    status: r['ad_group.status'],
  }));
}

/**
 * List the positive keywords that already EXIST in the given ad groups (ENABLED
 * or PAUSED), as `{adGroupId, text, matchType}`. Lets `add-keywords` skip
 * duplicates so re-running the same file is a no-op rather than an API error —
 * Google rejects a duplicate (text + match type) within one ad group.
 *
 * `matchType` is normalised to the string form (EXACT/PHRASE/BROAD) because the
 * raw query returns the enum as a number.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adGroupId:string, text:string, matchType:string}>>}
 */
export async function getExistingKeywords(customerId, adGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  // Chunked: the IN list is capped in practice, and a keyword pull can be wide.
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type
       FROM ad_group_criterion
       WHERE ad_group.id IN (${chunk.join(',')})
         AND ad_group_criterion.type = 'KEYWORD'
         AND ad_group_criterion.negative = false
         AND ad_group_criterion.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      out.push({
        adGroupId: String(r['ad_group.id']),
        text: r['ad_group_criterion.keyword.text'] || '',
        matchType: String(enums.KeywordMatchType[r['ad_group_criterion.keyword.match_type']] ?? r['ad_group_criterion.keyword.match_type']),
      });
    }
  }
  return out;
}

/**
 * List the Responsive Search Ads that already EXIST in the given ad groups
 * (ENABLED or PAUSED), as `{adGroupId, headlines, descriptions, finalUrls}`.
 *
 * Lets `add-ads` converge: an ad whose asset set and Final URL match one already
 * in the group is skipped, so re-running the same file does not stack duplicate
 * RSAs. Google *allows* near-identical ads in one ad group, which is exactly why
 * this read matters — nothing on the API side would stop the duplication.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adGroupId:string, adId:string, adResourceName:string, headlines:string[], descriptions:string[], finalUrls:string[]}>>}
 */
export async function getExistingRsa(customerId, adGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad.resource_name,
              ad_group_ad.ad.responsive_search_ad.headlines,
              ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.final_urls
       FROM ad_group_ad
       WHERE ad_group.id IN (${chunk.join(',')})
         AND ad_group_ad.ad.type = 'RESPONSIVE_SEARCH_AD'
         AND ad_group_ad.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      out.push({
        adGroupId: String(r['ad_group.id']),
        adId: String(r['ad_group_ad.ad.id']),
        adResourceName: r['ad_group_ad.ad.resource_name'],
        headlines: (r['ad_group_ad.ad.responsive_search_ad.headlines'] || []).map((h) => h.text || ''),
        descriptions: (r['ad_group_ad.ad.responsive_search_ad.descriptions'] || []).map((d) => d.text || ''),
        finalUrls: r['ad_group_ad.ad.final_urls'] || [],
      });
    }
  }
  return out;
}

/**
 * Resolve bare ad IDs to their AdGroupAd rows.
 *
 * Status lives on the AdGroupAd (the ad↔ad-group link), NOT on the Ad itself, so
 * a status mutation needs `customers/X/adGroupAds/{adGroupId}~{adId}` — which you
 * cannot build from an ad ID alone. This is the lookup that makes
 * `update-ad-status` usable with the ad IDs shown in the Google Ads UI.
 *
 * REMOVED rows are excluded: they are gone, and offering to "re-enable" one would
 * be a lie.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adId: string, adGroupId: string, adGroupName: string, resourceName: string, status: string}>>}
 */
export async function getAdGroupAdsByAdIds(customerId, adIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group.name, ad_group_ad.ad.id, ad_group_ad.resource_name, ad_group_ad.status
       FROM ad_group_ad
       WHERE ad_group_ad.ad.id IN (${part.join(',')})
         AND ad_group_ad.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      out.push({
        adId: String(r['ad_group_ad.ad.id']),
        adGroupId: String(r['ad_group.id']),
        adGroupName: r['ad_group.name'] || '',
        resourceName: r['ad_group_ad.resource_name'],
        status: normaliseStatus(r['ad_group_ad.status']),
      });
    }
  }
  return out;
}

/**
 * Look up ad groups by bare ID (name + current status), so a status mutation can
 * show a real from→to diff instead of writing blind.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adGroupId: string, name: string, campaignId: string, campaignName: string, status: string}>>}
 */
export async function getAdGroupsByIds(customerId, adGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group.name, ad_group.resource_name, ad_group.status, campaign.id, campaign.name
       FROM ad_group
       WHERE ad_group.id IN (${part.join(',')}) AND ad_group.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      out.push({
        adGroupId: String(r['ad_group.id']),
        name: r['ad_group.name'] || '',
        resourceName: r['ad_group.resource_name'],
        campaignId: String(r['campaign.id']),
        campaignName: r['campaign.name'] || '',
        status: normaliseStatus(r['ad_group.status']),
      });
    }
  }
  return out;
}

/** `DemandGenChannelStrategy` enum number → name, as GAQL returns it. */
const DEMAND_GEN_STRATEGY_NAME = { 2: 'ALL_CHANNELS', 3: 'ALL_OWNED_AND_OPERATED_CHANNELS' };

/** Selectable channel fields of a Demand Gen ad group (same names as `selected_channels`). */
const DEMAND_GEN_CHANNEL_FIELDS = ['youtube_in_stream', 'youtube_in_feed', 'youtube_shorts', 'discover', 'gmail', 'display'];

/**
 * Current channel controls of Demand Gen ad groups, so a channel change can show
 * a from→to diff and skip groups that already match.
 *
 * `selected_channels` itself cannot be SELECTed (only its leaf booleans can), and
 * `channel_config` tells which branch of the oneof is in use: 2 = strategy,
 * 3 = selected channels, anything else = the group inherits the campaign default.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adGroupId: string, name: string, campaignId: string, campaignName: string, channelType: number, mode: 'strategy'|'channels'|'default', strategy: string, channels: string[]}>>}
 */
export async function getDemandGenChannelControls(customerId, adGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const base = 'ad_group.demand_gen_ad_group_settings.channel_controls';
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group.name, campaign.id, campaign.name, campaign.advertising_channel_type,
         ${base}.channel_config, ${base}.channel_strategy,
         ${DEMAND_GEN_CHANNEL_FIELDS.map((c) => `${base}.selected_channels.${c}`).join(', ')}
       FROM ad_group
       WHERE ad_group.id IN (${part.join(',')}) AND ad_group.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      const config = Number(r[`${base}.channel_config`]);
      const mode = config === 2 ? 'strategy' : (config === 3 ? 'channels' : 'default');
      out.push({
        adGroupId: String(r['ad_group.id']),
        name: r['ad_group.name'] || '',
        campaignId: String(r['campaign.id']),
        campaignName: r['campaign.name'] || '',
        channelType: Number(r['campaign.advertising_channel_type']),
        mode,
        strategy: mode === 'strategy' ? (DEMAND_GEN_STRATEGY_NAME[r[`${base}.channel_strategy`]] || String(r[`${base}.channel_strategy`])) : '',
        channels: mode === 'channels' ? DEMAND_GEN_CHANNEL_FIELDS.filter((c) => r[`${base}.selected_channels.${c}`] === true) : [],
      });
    }
  }
  return out;
}

/**
 * Look up keywords by their composite `adGroupId~criterionId` key — the same key
 * `update-keyword-url` already uses, and the only one that identifies a keyword
 * unambiguously (criterion ids are only unique within an ad group).
 *
 * @param {string} customerId
 * @param {Array<string>} criteria - e.g. ['112447007410~495997481489']
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{criterion: string, adGroupId: string, adGroupName: string,
 *   text: string, matchType: string, resourceName: string, status: string}>>}
 */
export async function getKeywordsByCriteria(customerId, criteria, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const pairs = [...new Set((criteria || []).map((c) => String(c).trim()).filter(Boolean))];
  const ids = [...new Set(pairs.map((p) => p.split('~').pop().replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const MATCH = { 2: 'EXACT', 3: 'PHRASE', 4: 'BROAD' };
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group.name, ad_group_criterion.criterion_id,
              ad_group_criterion.resource_name, ad_group_criterion.status,
              ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type
       FROM ad_group_criterion
       WHERE ad_group_criterion.criterion_id IN (${part.join(',')})
         AND ad_group_criterion.type = 'KEYWORD'
         AND ad_group_criterion.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      const mt = r['ad_group_criterion.keyword.match_type'];
      out.push({
        criterion: `${r['ad_group.id']}~${r['ad_group_criterion.criterion_id']}`,
        adGroupId: String(r['ad_group.id']),
        adGroupName: r['ad_group.name'] || '',
        text: r['ad_group_criterion.keyword.text'] || '',
        matchType: typeof mt === 'number' ? (MATCH[mt] || String(mt)) : String(mt ?? ''),
        resourceName: r['ad_group_criterion.resource_name'],
        status: normaliseStatus(r['ad_group_criterion.status']),
      });
    }
  }
  return out;
}

/**
 * Read a campaign's name, status and experiment type.
 *
 * `experimentType` matters for mutations: Google refuses to change the status,
 * budget or dates of a DRAFT/EXPERIMENT ("trial") campaign with
 * CANNOT_MODIFY_FOR_TRIAL_CAMPAIGN. Reading it lets a dry-run refuse honestly
 * instead of reporting a success the commit cannot deliver.
 *
 * @param {string} customerId
 * @param {string|number} campaignId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<{campaignId: string, name: string, status: string, experimentType: string}|null>}
 */
export async function getCampaignBasics(customerId, campaignId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const id = String(campaignId).replace(/[^0-9]/g, '');
  if (!id) return null;
  const rows = await runRawQuery(clean,
    `SELECT campaign.id, campaign.name, campaign.status, campaign.experiment_type
     FROM campaign WHERE campaign.id = ${id}`,
    { loginCustomerId: opts.loginCustomerId });
  const r = rows[0];
  if (!r) return null;
  const EXP = { 2: 'BASE', 3: 'DRAFT', 4: 'EXPERIMENT' };
  const raw = r['campaign.experiment_type'];
  return {
    campaignId: String(r['campaign.id']),
    name: r['campaign.name'] || '',
    status: normaliseStatus(r['campaign.status']),
    experimentType: typeof raw === 'number' ? (EXP[raw] || String(raw)) : String(raw ?? ''),
  };
}

/**
 * Read a campaign's bidding strategy as it is actually set on the account.
 *
 * `typeName` is the answer to "what is this campaign bidding on". It is decoded
 * through the library's own `enums.BiddingStrategyType`, which ships with the same
 * version as the API client, so the numbering cannot drift out of step the way a
 * hand-written map would. Never label a raw code from memory — the numbering is
 * not stable across API versions.
 *
 * `strategyField` answers a narrower question: which field of the protobuf `oneof`
 * carries a TARGET. It stays null for a strategy set without one (Maximize
 * Conversions with no tCPA is the common case), so it tells you what to write to,
 * not what is set. `portfolio` matters because a campaign attached to a shared
 * strategy cannot be switched field-by-field at all.
 *
 * @param {string} customerId
 * @param {string|number} campaignId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<{campaignId: string, name: string, typeName: string,
 *   strategyField: string|null, targetCpa: number|null, targetRoas: number|null,
 *   typeCode: number|string|null, portfolio: string|null}|null>}
 */
export async function getCampaignBiddingInfo(customerId, campaignId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const id = String(campaignId).replace(/[^0-9]/g, '');
  if (!id) return null;
  const rows = await runRawQuery(clean,
    `SELECT campaign.id, campaign.name, campaign.bidding_strategy,
            campaign.bidding_strategy_type,
            campaign.maximize_conversions.target_cpa_micros,
            campaign.maximize_conversion_value.target_roas,
            campaign.target_spend.cpc_bid_ceiling_micros
     FROM campaign WHERE campaign.id = ${id}`,
    { loginCustomerId: opts.loginCustomerId });
  const r = rows[0];
  if (!r) return null;
  const cpaMicros = r['campaign.maximize_conversions.target_cpa_micros'] ?? null;
  const roas = r['campaign.maximize_conversion_value.target_roas'] ?? null;
  const ceilMicros = r['campaign.target_spend.cpc_bid_ceiling_micros'] ?? null;
  // Only one of these can be set at a time, so the first hit is the answer.
  let strategyField = null;
  if (cpaMicros !== null) strategyField = 'maximize_conversions';
  else if (roas !== null) strategyField = 'maximize_conversion_value';
  else if (ceilMicros !== null) strategyField = 'target_spend';
  const typeCode = r['campaign.bidding_strategy_type'] ?? null;
  return {
    campaignId: String(r['campaign.id']),
    name: r['campaign.name'] || '',
    typeName: enums.BiddingStrategyType[typeCode] || String(typeCode ?? ''),
    strategyField,
    targetCpa: cpaMicros === null ? null : Number(cpaMicros) / 1e6,
    targetRoas: roas === null ? null : Number(roas),
    typeCode,
    portfolio: r['campaign.bidding_strategy'] || null,
  };
}

/** Status enums come back as numbers from raw GAQL; map them to the string form. */
function normaliseStatus(raw) {
  const BY_NUM = { 2: 'ENABLED', 3: 'PAUSED', 4: 'REMOVED' };
  if (typeof raw === 'number') return BY_NUM[raw] || String(raw);
  return String(raw ?? '');
}

/**
 * List asset links of ONE field type that already exist at account / campaign /
 * ad-group level (ENABLED or PAUSED). The three levels live in three different
 * tables with the same shape, so every `add-*` action needs the same triple
 * query — this is that query, once.
 *
 * `assetSelect` names the asset sub-field(s) to read; `identityOf` turns a raw row
 * into the value the caller compares for idempotency (e.g. callout text, snippet
 * header). Returns `{level, campaignId, adGroupId, status, resourceName, identity}`.
 *
 * @param {string} customerId
 * @param {string} fieldType   e.g. 'CALLOUT', 'STRUCTURED_SNIPPET', 'PRICE'
 * @param {string} assetSelect e.g. 'asset.callout_asset.callout_text'
 * @param {(row: object) => string} identityOf
 * @param {{loginCustomerId?: string}} [opts]
 */
export async function getExistingAssetLinks(customerId, fieldType, assetSelect, identityOf, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  // AssetLinkStatus comes back as an enum number; callers reason about ENABLED vs
  // PAUSED, and getting 3/4 the wrong way round silently inverts that decision.
  const STATUS = { 2: 'ENABLED', 3: 'REMOVED', 4: 'PAUSED' };
  const levels = [
    ['campaign', 'campaign_asset', 'campaign.id'],
    ['ad_group', 'ad_group_asset', 'ad_group.id'],
    ['customer', 'customer_asset', null],
  ];
  const out = [];
  for (const [level, table, idField] of levels) {
    const cols = [idField, `${table}.resource_name`, `${table}.status`, assetSelect].filter(Boolean).join(', ');
    const rows = await runRawQuery(clean,
      `SELECT ${cols} FROM ${table}
       WHERE ${table}.field_type = '${fieldType}' AND ${table}.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      out.push({
        level,
        campaignId: level === 'campaign' ? String(r['campaign.id']) : null,
        adGroupId: level === 'ad_group' ? String(r['ad_group.id']) : null,
        status: STATUS[r[`${table}.status`]] ?? String(r[`${table}.status`]),
        resourceName: r[`${table}.resource_name`],
        identity: identityOf(r),
      });
    }
  }
  return out;
}

/**
 * Structured snippets already on the account, keyed by HEADER per parent — one
 * "Typy" block per level is the sane unit, so a re-run of the same header is
 * skipped rather than stacking a second block.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 */
export async function getExistingStructuredSnippets(customerId, opts = {}) {
  return getExistingAssetLinks(customerId, 'STRUCTURED_SNIPPET',
    'asset.structured_snippet_asset.header',
    (r) => String(r['asset.structured_snippet_asset.header'] ?? '').trim().toLowerCase(), opts);
}

/**
 * Call assets already on the account, keyed by COUNTRY + DIGITS of the number
 * per parent — "+48 000 000 000" and "000-000-000" are the same line, so spacing
 * must not make a re-run add it twice.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 */
export async function getExistingCallAssets(customerId, opts = {}) {
  return getExistingAssetLinks(customerId, 'CALL',
    'asset.call_asset.country_code, asset.call_asset.phone_number',
    (r) => callAssetIdentity(r['asset.call_asset.country_code'], r['asset.call_asset.phone_number']), opts);
}

/** Idempotency key of a call asset: country + the number's digits only. */
export function callAssetIdentity(countryCode, phoneNumber) {
  return `${String(countryCode ?? '').trim().toUpperCase()}|${String(phoneNumber ?? '').replace(/\D/g, '')}`;
}

/**
 * Price extensions already on the account, keyed by price TYPE per parent
 * (PRODUCT_TIERS, SERVICES, …). Google serves one price extension per level, so
 * adding a second of the same type is almost always a mistake.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 */
export async function getExistingPriceAssets(customerId, opts = {}) {
  return getExistingAssetLinks(customerId, 'PRICE',
    'asset.price_asset.type',
    (r) => String(r['asset.price_asset.type'] ?? ''), opts);
}

/**
 * List CALLOUT assets already linked at account / campaign / ad-group level
 * (ENABLED or PAUSED), as `{level, campaignId, adGroupId, text, resourceName}`.
 * Lets `add-callouts` converge and gives `pause-callouts` the link resource
 * names it needs.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 */
export async function getExistingCallouts(customerId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const out = [];
  const camp = await runRawQuery(clean,
    `SELECT campaign.id, campaign_asset.resource_name, campaign_asset.status, asset.callout_asset.callout_text
     FROM campaign_asset WHERE campaign_asset.field_type = 'CALLOUT' AND campaign_asset.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  for (const r of camp) out.push({ level: 'campaign', campaignId: String(r['campaign.id']), adGroupId: null, text: r['asset.callout_asset.callout_text'] || '', status: r['campaign_asset.status'], resourceName: r['campaign_asset.resource_name'] });

  const ag = await runRawQuery(clean,
    `SELECT ad_group.id, ad_group_asset.resource_name, ad_group_asset.status, asset.callout_asset.callout_text
     FROM ad_group_asset WHERE ad_group_asset.field_type = 'CALLOUT' AND ad_group_asset.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  for (const r of ag) out.push({ level: 'ad_group', campaignId: null, adGroupId: String(r['ad_group.id']), text: r['asset.callout_asset.callout_text'] || '', status: r['ad_group_asset.status'], resourceName: r['ad_group_asset.resource_name'] });

  const cust = await runRawQuery(clean,
    `SELECT customer_asset.resource_name, customer_asset.status, asset.callout_asset.callout_text
     FROM customer_asset WHERE customer_asset.field_type = 'CALLOUT' AND customer_asset.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  for (const r of cust) out.push({ level: 'customer', campaignId: null, adGroupId: null, text: r['asset.callout_asset.callout_text'] || '', status: r['customer_asset.status'], resourceName: r['customer_asset.resource_name'] });
  return out;
}

/**
 * PROMOTION assets already linked at account / campaign / ad-group level
 * (ENABLED or PAUSED). Identity is the promotion target PLUS the discount (and code), because
 * one account legitimately runs the same target ("Todo el pedido") with different
 * discounts across markets — comparing on the target alone would skip a real
 * promotion as a duplicate.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 */
export async function getExistingPromotions(customerId, opts = {}) {
  return getExistingAssetLinks(customerId, 'PROMOTION',
    'asset.promotion_asset.promotion_target, asset.promotion_asset.percent_off, asset.promotion_asset.money_amount_off.amount_micros, asset.promotion_asset.money_amount_off.currency_code, asset.promotion_asset.orders_over_amount.amount_micros, asset.promotion_asset.promotion_code',
    (r) => promotionIdentity(
      r['asset.promotion_asset.promotion_target'],
      r['asset.promotion_asset.percent_off'],
      r['asset.promotion_asset.money_amount_off.amount_micros'],
      r['asset.promotion_asset.money_amount_off.currency_code'],
      r['asset.promotion_asset.orders_over_amount.amount_micros'],
      r['asset.promotion_asset.promotion_code']),
    opts);
}

/**
 * One comparable string for a promotion's target + discount. Used on both sides of
 * the idempotency check, so the CSV row and the API row have to agree here or a
 * re-run creates a duplicate.
 */
export function promotionIdentity(target, percentMicros, moneyMicros, currency, ordersOverMicros, promotionCode) {
  const t = String(target ?? '').trim().toLowerCase();
  const pct = percentMicros ? `p${Number(percentMicros)}` : '';
  const money = moneyMicros ? `m${Number(moneyMicros)}${String(currency ?? '').toUpperCase()}` : '';
  // Minimum order value is part of the offer, not decoration: "7 € off 59 €" and
  // "7 € off 69 €" are different promotions, and leaving it out of the identity
  // made a raised threshold look like a duplicate and get skipped.
  const min = ordersOverMicros ? `o${Number(ordersOverMicros)}` : '';
  // The code is part of the offer too: a shop rolls the same discount into the next
  // campaign under a new code, and ignoring it skipped the replacement as a duplicate.
  const code = promotionCode ? `k${String(promotionCode).trim().toUpperCase()}` : '';
  return `${t}|${pct}${money}${min}${code}`;
}

export function sitelinkLinkLevel(rn) {
  const s = String(rn);
  if (s.includes('/campaignAssets/')) return 'campaign';
  if (s.includes('/adGroupAssets/')) return 'ad_group';
  if (s.includes('/customerAssets/')) return 'customer';
  throw new Error(`Nierozpoznany resource_name linku sitelink: "${rn}" (oczekiwano campaignAssets/adGroupAssets/customerAssets).`);
}

/**
 * List the sitelinks that already EXIST on the account (status ENABLED or PAUSED,
 * i.e. not removed), at campaign and customer level, as
 * `{level, campaignId, linkText, finalUrl}`. Lets `add-sitelinks` converge — skip
 * a sitelink that already exists at the same parent — instead of blindly creating
 * duplicates. Paused ones count as "exists" too, so a set we deliberately paused
 * (e.g. a retired sitelink) is not silently resurrected by a re-run.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{level:'campaign'|'customer', campaignId:string|null, linkText:string, finalUrl:string}>>}
 */
export async function getExistingSitelinks(customerId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const out = [];
  const campRows = await runRawQuery(clean,
    `SELECT campaign.id, campaign.status, campaign_asset.status, asset.sitelink_asset.link_text, asset.sitelink_asset.description1,
            asset.sitelink_asset.description2, asset.final_urls
     FROM campaign_asset
     WHERE asset.type = 'SITELINK' AND campaign_asset.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  for (const r of campRows) {
    out.push({ level: 'campaign', campaignId: String(r['campaign.id']), adGroupId: null, linkText: r['asset.sitelink_asset.link_text'] || '', description1: r['asset.sitelink_asset.description1'] || '', description2: r['asset.sitelink_asset.description2'] || '', finalUrl: (r['asset.final_urls'] || [])[0] || '' });
  }
  const agRows = await runRawQuery(clean,
    `SELECT ad_group.id, ad_group_asset.status, asset.sitelink_asset.link_text, asset.sitelink_asset.description1,
            asset.sitelink_asset.description2, asset.final_urls
     FROM ad_group_asset
     WHERE asset.type = 'SITELINK' AND ad_group_asset.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  for (const r of agRows) {
    out.push({ level: 'ad_group', campaignId: null, adGroupId: String(r['ad_group.id']), linkText: r['asset.sitelink_asset.link_text'] || '', description1: r['asset.sitelink_asset.description1'] || '', description2: r['asset.sitelink_asset.description2'] || '', finalUrl: (r['asset.final_urls'] || [])[0] || '' });
  }
  const custRows = await runRawQuery(clean,
    `SELECT customer_asset.status, asset.sitelink_asset.link_text, asset.sitelink_asset.description1,
            asset.sitelink_asset.description2, asset.final_urls
     FROM customer_asset
     WHERE asset.type = 'SITELINK' AND customer_asset.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  for (const r of custRows) {
    out.push({ level: 'customer', campaignId: null, adGroupId: null, linkText: r['asset.sitelink_asset.link_text'] || '', description1: r['asset.sitelink_asset.description1'] || '', description2: r['asset.sitelink_asset.description2'] || '', finalUrl: (r['asset.final_urls'] || [])[0] || '' });
  }
  return out;
}

/**
 * Read the full detail of sitelink LINKS (campaign/ad_group/customer level) so a
 * URL swap can clone the underlying asset and re-link it. Returns per-link:
 * level, parent resource (campaign/ad_group, null for account), link status, the
 * source asset resource name, and the sitelink text/descriptions + current URLs.
 *
 * @param {string} customerId
 * @param {Array<string>} linkResourceNames - full *_asset resource names
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Map<string, object>>} linkResourceName → detail
 */
export async function getSitelinkLinkDetails(customerId, linkResourceNames, opts = {}) {
  const map = new Map();
  const names = [...new Set(linkResourceNames.filter(Boolean))];
  if (names.length === 0) return map;

  const byLevel = { campaign: [], ad_group: [], customer: [] };
  for (const rn of names) byLevel[sitelinkLinkLevel(rn)].push(rn);

  const assetFields =
    'asset.resource_name, asset.sitelink_asset.link_text, ' +
    'asset.sitelink_asset.description1, asset.sitelink_asset.description2, ' +
    'asset.final_urls, asset.final_mobile_urls';
  const inList = (arr) => arr.map((n) => `'${String(n).replace(/'/g, "")}'`).join(', ');
  const CHUNK = 200;

  const runChunks = async (level, arr, buildQuery, mapRow) => {
    for (let i = 0; i < arr.length; i += CHUNK) {
      const rows = await runRawQuery(customerId, buildQuery(arr.slice(i, i + CHUNK)), { loginCustomerId: opts.loginCustomerId });
      for (const r of rows) {
        const d = mapRow(r);
        if (d.linkResourceName) map.set(d.linkResourceName, d);
      }
    }
  };

  const assetOf = (r) => ({
    assetResourceName: r['asset.resource_name'],
    linkText: r['asset.sitelink_asset.link_text'] || '',
    description1: r['asset.sitelink_asset.description1'] || '',
    description2: r['asset.sitelink_asset.description2'] || '',
    finalUrls: r['asset.final_urls'] || [],
    finalMobileUrls: r['asset.final_mobile_urls'] || [],
  });

  if (byLevel.campaign.length) {
    await runChunks('campaign', byLevel.campaign,
      (c) => `SELECT campaign_asset.resource_name, campaign_asset.status, campaign.resource_name, ${assetFields} FROM campaign_asset WHERE campaign_asset.resource_name IN (${inList(c)})`,
      (r) => ({ level: 'campaign', linkResourceName: r['campaign_asset.resource_name'], parent: r['campaign.resource_name'], linkStatus: r['campaign_asset.status'], ...assetOf(r) }));
  }
  if (byLevel.ad_group.length) {
    await runChunks('ad_group', byLevel.ad_group,
      (c) => `SELECT ad_group_asset.resource_name, ad_group_asset.status, ad_group.resource_name, ${assetFields} FROM ad_group_asset WHERE ad_group_asset.resource_name IN (${inList(c)})`,
      (r) => ({ level: 'ad_group', linkResourceName: r['ad_group_asset.resource_name'], parent: r['ad_group.resource_name'], linkStatus: r['ad_group_asset.status'], ...assetOf(r) }));
  }
  if (byLevel.customer.length) {
    await runChunks('customer', byLevel.customer,
      (c) => `SELECT customer_asset.resource_name, customer_asset.status, ${assetFields} FROM customer_asset WHERE customer_asset.resource_name IN (${inList(c)})`,
      (r) => ({ level: 'customer', linkResourceName: r['customer_asset.resource_name'], parent: null, linkStatus: r['customer_asset.status'], ...assetOf(r) }));
  }
  return map;
}

/**
 * Criterion types that `copy-ad-group-targeting` knows how to rebuild, mapped to
 * the GAQL field holding the value and the resource key used when re-creating.
 *
 * Deliberately narrow: these are the types a Demand Gen ad group actually uses.
 * Anything else is reported as skipped rather than silently dropped — a
 * half-copied audience is worse than an explicit "I did not copy this".
 */
export const COPYABLE_CRITERION_TYPES = {
  10: { key: 'age_range', field: 'ad_group_criterion.age_range.type', value: 'type', label: 'przedział wieku', group: 'demographic' },
  11: { key: 'gender', field: 'ad_group_criterion.gender.type', value: 'type', label: 'płeć', group: 'demographic' },
  12: { key: 'income_range', field: 'ad_group_criterion.income_range.type', value: 'type', label: 'przedział dochodu', group: 'demographic' },
  13: { key: 'parental_status', field: 'ad_group_criterion.parental_status.type', value: 'type', label: 'status rodzicielski', group: 'demographic' },
  16: { key: 'user_list', field: 'ad_group_criterion.user_list.user_list', value: 'user_list', label: 'lista odbiorców', group: 'segment' },
  24: { key: 'user_interest', field: 'ad_group_criterion.user_interest.user_interest_category', value: 'user_interest_category', label: 'zainteresowanie', group: 'segment' },
  32: { key: 'custom_audience', field: 'ad_group_criterion.custom_audience.custom_audience', value: 'custom_audience', label: 'odbiorcy niestandardowi', group: 'segment' },
  33: { key: 'combined_audience', field: 'ad_group_criterion.combined_audience.combined_audience', value: 'combined_audience', label: 'odbiorcy łączeni', group: 'segment' },
  35: { key: 'audience', field: 'ad_group_criterion.audience.audience', value: 'audience', label: 'odbiorcy', group: 'audience' },
};

/**
 * Look up YouTube video assets already on the account, keyed by video ID.
 *
 * Assets are account-scoped and Google happily creates a second asset for a
 * video that already has one, leaving two IDs for the same film. Reading first
 * is what makes `add-youtube-assets` idempotent.
 *
 * @param {string} customerId
 * @param {Array<string>} videoIds - bare YouTube IDs (e.g. `dQw4w9WgXcQ`)
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{assetId:string, videoId:string, name:string}>>}
 */
export async function getExistingYoutubeAssets(customerId, videoIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((videoIds || []).map((v) => String(v).trim()).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const part = ids.slice(i, i + 100).map((v) => `'${v.replace(/'/g, "\\'")}'`);
    const rows = await runRawQuery(clean,
      `SELECT asset.id, asset.name, asset.youtube_video_asset.youtube_video_id
       FROM asset
       WHERE asset.type = 'YOUTUBE_VIDEO'
         AND asset.youtube_video_asset.youtube_video_id IN (${part.join(',')})`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      out.push({
        assetId: String(r['asset.id']),
        videoId: r['asset.youtube_video_asset.youtube_video_id'] || '',
        name: r['asset.name'] || '',
      });
    }
  }
  return out;
}

/**
 * List the Demand Gen ads already in the given ad groups.
 *
 * Used for idempotency in `add-demand-gen-ads`: an ad carrying the same video
 * and the same Final URL in the same group is treated as already present, so a
 * re-run does not stack near-identical ads that then split delivery.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adGroupId:string, adId:string, name:string, finalUrls:string[], videoAssets:string[], status:string}>>}
 */
export async function getExistingDemandGenAds(customerId, adGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.final_urls,
              ad_group_ad.status, ad_group_ad.ad.demand_gen_video_responsive_ad.videos
       FROM ad_group_ad
       WHERE ad_group.id IN (${part.join(',')}) AND ad_group_ad.status != 'REMOVED'`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      const videos = r['ad_group_ad.ad.demand_gen_video_responsive_ad.videos'];
      const list = Array.isArray(videos) ? videos : (videos ? [videos] : []);
      out.push({
        adGroupId: String(r['ad_group.id']),
        adId: String(r['ad_group_ad.ad.id'] ?? ''),
        name: r['ad_group_ad.ad.name'] || '',
        finalUrls: r['ad_group_ad.ad.final_urls'] || [],
        // Each entry is an AdVideoAsset; we only need the asset resource name.
        videoAssets: list.map((v) => String(v?.asset ?? v ?? '')).filter(Boolean),
        status: r['ad_group_ad.status'],
      });
    }
  }
  return out;
}

/**
 * List the Demand Gen PRODUCT ads already in the given ad groups.
 *
 * Kept separate from `getExistingDemandGenAds` because the two ad types carry
 * different identity: a video ad is identified by its video asset, a product ad
 * by its headline. Selecting both shapes in one query would return a row per ad
 * with half the fields empty, and the caller would have to guess which is which.
 *
 * Used for idempotency in `add-demand-gen-product-ads`: a product ad with the
 * same headline and the same Final URL in the same group counts as present.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adGroupId:string, adId:string, name:string, finalUrls:string[], headline:string, status:string}>>}
 */
export async function getExistingDemandGenProductAds(customerId, adGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.final_urls,
              ad_group_ad.status, ad_group_ad.ad.demand_gen_product_ad.headline
       FROM ad_group_ad
       WHERE ad_group.id IN (${part.join(',')})
         AND ad_group_ad.ad.type = 'DEMAND_GEN_PRODUCT_AD'
         AND ad_group_ad.status != 'REMOVED'`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      // The API returns the AdTextAsset flattened as `...headline.text`.
      const headline = r['ad_group_ad.ad.demand_gen_product_ad.headline.text']
        ?? r['ad_group_ad.ad.demand_gen_product_ad.headline']?.text
        ?? '';
      out.push({
        adGroupId: String(r['ad_group.id']),
        adId: String(r['ad_group_ad.ad.id'] ?? ''),
        name: r['ad_group_ad.ad.name'] || '',
        finalUrls: r['ad_group_ad.ad.final_urls'] || [],
        headline: String(headline || ''),
        status: r['ad_group_ad.status'],
      });
    }
  }
  return out;
}

/**
 * Read the product-feed (listing group) tree of the given ad groups.
 *
 * `add-listing-groups` needs this for two reasons: to skip ad groups that
 * already have a tree (rebuilding one means deleting criteria, which the
 * no-delete policy forbids), and to report what is there so the operator can
 * decide in the UI instead.
 *
 * @param {string} customerId
 * @param {Array<string|number>} adGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{adGroupId:string, criterionId:string, type:number, negative:boolean, itemId:string|null, parentCriterionId:string|null}>>}
 */
export async function getExistingListingGroups(customerId, adGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((adGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.negative,
              ad_group_criterion.listing_group.type,
              ad_group_criterion.listing_group.parent_ad_group_criterion,
              ad_group_criterion.listing_group.case_value.product_item_id.value
       FROM ad_group_criterion
       WHERE ad_group.id IN (${part.join(',')})
         AND ad_group_criterion.type = 'LISTING_GROUP'
         AND ad_group_criterion.status != 'REMOVED'`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      const parent = r['ad_group_criterion.listing_group.parent_ad_group_criterion'] || '';
      out.push({
        adGroupId: String(r['ad_group.id']),
        criterionId: String(r['ad_group_criterion.criterion_id']),
        type: r['ad_group_criterion.listing_group.type'],
        negative: Boolean(r['ad_group_criterion.negative']),
        itemId: r['ad_group_criterion.listing_group.case_value.product_item_id.value'] ?? null,
        parentCriterionId: parent ? String(parent).split('~').pop() : null,
      });
    }
  }
  return out;
}

/**
 * Read the copyable targeting criteria of one ad group.
 *
 * Returns both what can be rebuilt (`criteria`) and what cannot (`skipped`), so
 * the caller can surface the gap. Listing groups are excluded on purpose — the
 * product feed is its own action with its own tree semantics.
 *
 * @param {string} customerId
 * @param {string|number} adGroupId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<{criteria: Array<object>, skipped: Array<{type:number, count:number}>}>}
 */
export async function getAdGroupTargetingCriteria(customerId, adGroupId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const id = String(adGroupId).replace(/[^0-9]/g, '');
  if (!id) return { criteria: [], skipped: [] };

  const valueFields = Object.values(COPYABLE_CRITERION_TYPES).map((m) => m.field);
  const rows = await runRawQuery(clean,
    `SELECT ad_group_criterion.criterion_id, ad_group_criterion.type,
            ad_group_criterion.negative, ad_group_criterion.status,
            ad_group.audience_setting.use_audience_grouped,
            ${valueFields.join(', ')}
     FROM ad_group_criterion
     WHERE ad_group.id = ${id}
       AND ad_group_criterion.type != 'LISTING_GROUP'
       AND ad_group_criterion.status != 'REMOVED'`,
    { loginCustomerId: opts.loginCustomerId });

  // An ad group with no criteria at all returns no rows, so the flag has to be
  // read separately — a brand-new group is exactly the copy target we care about.
  let useAudienceGrouped = rows.length ? Boolean(rows[0]['ad_group.audience_setting.use_audience_grouped']) : false;
  if (!rows.length) {
    const meta = await runRawQuery(clean,
      `SELECT ad_group.audience_setting.use_audience_grouped FROM ad_group WHERE ad_group.id = ${id}`,
      { loginCustomerId: opts.loginCustomerId });
    useAudienceGrouped = Boolean(meta[0]?.['ad_group.audience_setting.use_audience_grouped']);
  }

  const criteria = [];
  const skippedCounts = new Map();
  for (const r of rows) {
    const type = r['ad_group_criterion.type'];
    const meta = COPYABLE_CRITERION_TYPES[type];
    if (!meta) {
      skippedCounts.set(type, (skippedCounts.get(type) || 0) + 1);
      continue;
    }
    const raw = r[meta.field];
    if (raw === null || raw === undefined || raw === '') {
      skippedCounts.set(type, (skippedCounts.get(type) || 0) + 1);
      continue;
    }
    criteria.push({
      type,
      key: meta.key,
      valueField: meta.value,
      value: raw,
      label: meta.label,
      group: meta.group,
      negative: Boolean(r['ad_group_criterion.negative']),
    });
  }
  return {
    criteria,
    useAudienceGrouped,
    skipped: [...skippedCounts.entries()].map(([type, count]) => ({ type, count })),
  };
}

/**
 * Channel type + name of the given campaigns, for guardrails.
 *
 * `create-demand-gen-ad-groups` uses it to refuse a campaign that is not a
 * Demand Gen campaign: an ad group created in a Search campaign with Demand Gen
 * settings is a mess that has to be cleaned up by hand (no-delete policy).
 *
 * @param {string} customerId
 * @param {Array<string|number>} campaignIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Map<string,{name:string, channelType:number}>>} keyed by campaign ID
 */
export async function getCampaignChannelTypes(customerId, campaignIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((campaignIds || []).map((c) => String(c).replace(/[^0-9]/g, '')).filter(Boolean))];
  const out = new Map();
  if (ids.length === 0) return out;
  const rows = await runRawQuery(clean,
    `SELECT campaign.id, campaign.name, campaign.advertising_channel_type
     FROM campaign WHERE campaign.id IN (${ids.join(',')})`,
    { loginCustomerId: opts.loginCustomerId });
  for (const r of rows) {
    out.set(String(r['campaign.id']), {
      name: r['campaign.name'] || '',
      channelType: r['campaign.advertising_channel_type'],
    });
  }
  return out;
}

/**
 * Find the account's existing call-to-action assets, keyed by CTA enum value.
 * Lets `add-demand-gen-ads` reuse one instead of minting a duplicate asset for
 * every ad that wants the same button.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Map<number,string>>} CTA enum value → asset resource name
 */
export async function getCallToActionAssets(customerId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const rows = await runRawQuery(clean,
    `SELECT asset.resource_name, asset.call_to_action_asset.call_to_action
     FROM asset WHERE asset.type = 'CALL_TO_ACTION'`,
    { loginCustomerId: opts.loginCustomerId });
  const out = new Map();
  for (const r of rows) {
    const cta = r['asset.call_to_action_asset.call_to_action'];
    if (cta !== null && cta !== undefined && !out.has(cta)) out.set(cta, String(r['asset.resource_name']));
  }
  return out;
}

/**
 * Pull the Google Ads conversion ID and label out of a conversion action's tag
 * snippets — the two values GTM's "Google Ads Conversion Tracking" tag asks for.
 *
 * Both live inside the event snippet as `send_to: 'AW-123456789/AbC-dEf...'`, so
 * this reads them from the `AW-…/label` pair rather than trying to parse gtag
 * syntax (which Google has already rewritten several times). The global site tag
 * carries the `AW-` half only, and is the fallback when a snippet has no label
 * yet (a freshly created action can come back without one).
 *
 * Pure function — no API call, so it stays testable offline.
 *
 * @param {Array<object>|null|undefined} snippets - `conversion_action.tag_snippets`
 * @returns {{conversionId: string|null, label: string|null, sendTo: string|null}}
 */
export function parseTagSnippets(snippets) {
  const texts = [];
  for (const s of Array.isArray(snippets) ? snippets : []) {
    if (!s || typeof s !== 'object') continue;
    texts.push(String(s.event_snippet ?? s.eventSnippet ?? ''));
    texts.push(String(s.global_site_tag ?? s.globalSiteTag ?? ''));
  }
  const blob = texts.join('\n');
  const pair = blob.match(/AW-(\d+)\/([A-Za-z0-9_-]+)/);
  if (pair) {
    return { conversionId: `AW-${pair[1]}`, label: pair[2], sendTo: `AW-${pair[1]}/${pair[2]}` };
  }
  const idOnly = blob.match(/AW-(\d+)/);
  if (idOnly) return { conversionId: `AW-${idOnly[1]}`, label: null, sendTo: null };
  return { conversionId: null, label: null, sendTo: null };
}

/**
 * Conversion actions in the account — the inventory you read before deploying
 * anything, and the source of the values GTM needs afterwards.
 *
 * REMOVED actions are filtered out by default (they only add noise); `opts.all`
 * brings them back. Enums arrive from the API as numbers and are decoded here
 * via the library's own maps, so nothing drifts when Google adds a value.
 *
 * `opts.withSnippets` costs nothing extra in queries but makes rows much bigger,
 * so it is opt-in: it adds `conversionId` / `label` (parsed) plus the raw
 * `eventSnippet` for the GTM step.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string, withSnippets?: boolean, all?: boolean}} [opts]
 * @returns {Promise<Array<object>>} One row per conversion action, sorted by name
 */
export async function getConversionActions(customerId, opts = {}) {
  const T = enums.ConversionActionType;
  const C = enums.ConversionActionCategory;
  const S = enums.ConversionActionStatus;
  const CT = enums.ConversionActionCountingType;
  const AM = enums.AttributionModel;
  const OR = enums.ConversionOrigin;

  const query = `
    SELECT
      conversion_action.id,
      conversion_action.name,
      conversion_action.resource_name,
      conversion_action.type,
      conversion_action.category,
      conversion_action.status,
      conversion_action.origin,
      conversion_action.primary_for_goal,
      conversion_action.counting_type,
      conversion_action.value_settings.default_value,
      conversion_action.value_settings.default_currency_code,
      conversion_action.value_settings.always_use_default_value,
      conversion_action.click_through_lookback_window_days,
      conversion_action.view_through_lookback_window_days,
      conversion_action.attribution_model_settings.attribution_model,
      conversion_action.owner_customer,
      conversion_action.tag_snippets
    FROM conversion_action
    ${opts.all ? '' : "WHERE conversion_action.status != 'REMOVED'"}
  `;
  const rows = await runRawQuery(customerId, query, { loginCustomerId: opts.loginCustomerId });

  const out = rows.map((r) => {
    const snippets = r['conversion_action.tag_snippets'];
    const tag = parseTagSnippets(snippets);
    const row = {
      id: String(r['conversion_action.id'] ?? ''),
      name: r['conversion_action.name'] || '',
      type: T[r['conversion_action.type']] || String(r['conversion_action.type'] ?? ''),
      category: C[r['conversion_action.category']] || String(r['conversion_action.category'] ?? ''),
      status: S[r['conversion_action.status']] || String(r['conversion_action.status'] ?? ''),
      origin: OR[r['conversion_action.origin']] || String(r['conversion_action.origin'] ?? ''),
      primaryForGoal: r['conversion_action.primary_for_goal'] === true,
      countingType: CT[r['conversion_action.counting_type']] || String(r['conversion_action.counting_type'] ?? ''),
      defaultValue: r['conversion_action.value_settings.default_value'] ?? null,
      currency: r['conversion_action.value_settings.default_currency_code'] || null,
      alwaysUseDefaultValue: r['conversion_action.value_settings.always_use_default_value'] === true,
      clickLookbackDays: r['conversion_action.click_through_lookback_window_days'] ?? null,
      viewLookbackDays: r['conversion_action.view_through_lookback_window_days'] ?? null,
      attributionModel: AM[r['conversion_action.attribution_model_settings.attribution_model']]
        || String(r['conversion_action.attribution_model_settings.attribution_model'] ?? ''),
      // Cross-account tracking: the action lives on the manager, not this account.
      ownerCustomer: r['conversion_action.owner_customer'] || null,
      conversionId: tag.conversionId,
      label: tag.label,
      resourceName: r['conversion_action.resource_name'] || '',
    };
    if (opts.withSnippets) {
      const first = (Array.isArray(snippets) ? snippets : [])[0] || {};
      row.eventSnippet = String(first.event_snippet ?? first.eventSnippet ?? '') || null;
      row.globalSiteTag = String(first.global_site_tag ?? first.globalSiteTag ?? '') || null;
    }
    return row;
  });

  return out.sort((a, b) => a.name.localeCompare(b.name, 'pl'));
}

/**
 * Conversion goals — what each campaign is actually allowed to bid on.
 *
 * A conversion action's `primary_for_goal` is only half of the answer. Bidding
 * sees a primary action only if its goal (category~origin, e.g.
 * `SUBMIT_LEAD_FORM~WEBSITE`) is biddable at the level the campaign uses:
 * either the account-level goals (`goal_config_level = CUSTOMER`) or the
 * campaign's own copy of them (`CAMPAIGN`). Two campaigns with identical
 * conversion actions can therefore optimise to different things, and nothing in
 * the conversion list shows it.
 *
 * `effectiveGoals` resolves that per campaign: the biddable goals that bidding
 * really uses right now.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<{account: Array<object>, campaigns: Array<object>}>}
 */
export async function getConversionGoals(customerId, opts = {}) {
  const C = enums.ConversionActionCategory;
  const OR = enums.ConversionOrigin;
  const LV = enums.GoalConfigLevel;
  const EX = enums.CampaignExperimentType;
  const BS = enums.BiddingStrategyType;
  const ST = enums.CampaignStatus;
  const ro = { loginCustomerId: opts.loginCustomerId };
  // Absent booleans mean false in the raw rows.
  const goalKey = (cat, org) => `${C[cat] || cat}~${OR[org] || org}`;

  const [accRows, cfgRows, campRows] = await Promise.all([
    runRawQuery(customerId, `
      SELECT customer_conversion_goal.resource_name, customer_conversion_goal.category,
             customer_conversion_goal.origin, customer_conversion_goal.biddable
      FROM customer_conversion_goal`, ro),
    runRawQuery(customerId, `
      SELECT campaign.id, campaign.name, campaign.status, campaign.experiment_type,
             campaign.bidding_strategy_type,
             conversion_goal_campaign_config.resource_name,
             conversion_goal_campaign_config.goal_config_level,
             conversion_goal_campaign_config.custom_conversion_goal
      FROM conversion_goal_campaign_config
      WHERE campaign.status != 'REMOVED'`, ro),
    runRawQuery(customerId, `
      SELECT campaign.id, campaign_conversion_goal.category,
             campaign_conversion_goal.origin, campaign_conversion_goal.biddable
      FROM campaign_conversion_goal
      WHERE campaign.status != 'REMOVED'`, ro),
  ]);

  const account = accRows.map((r) => ({
    goal: goalKey(r['customer_conversion_goal.category'], r['customer_conversion_goal.origin']),
    biddable: r['customer_conversion_goal.biddable'] === true,
    resourceName: r['customer_conversion_goal.resource_name'],
  })).sort((a, b) => a.goal.localeCompare(b.goal));
  const accountBiddable = account.filter((g) => g.biddable).map((g) => g.goal);

  const ownByCampaign = new Map();
  for (const r of campRows) {
    if (r['campaign_conversion_goal.biddable'] !== true) continue;
    const id = String(r['campaign.id']);
    if (!ownByCampaign.has(id)) ownByCampaign.set(id, []);
    ownByCampaign.get(id).push(goalKey(r['campaign_conversion_goal.category'], r['campaign_conversion_goal.origin']));
  }

  const campaigns = cfgRows.map((r) => {
    const id = String(r['campaign.id']);
    const level = LV[r['conversion_goal_campaign_config.goal_config_level']] || 'UNKNOWN';
    const own = (ownByCampaign.get(id) || []).sort();
    return {
      id,
      name: r['campaign.name'] || '',
      status: ST[r['campaign.status']] || String(r['campaign.status'] ?? ''),
      experimentType: EX[r['campaign.experiment_type']] || 'BASE',
      biddingStrategyType: BS[r['campaign.bidding_strategy_type']] || String(r['campaign.bidding_strategy_type'] ?? ''),
      level,
      customGoal: r['conversion_goal_campaign_config.custom_conversion_goal'] || null,
      campaignGoals: own,
      effectiveGoals: level === 'CUSTOMER' ? accountBiddable : own,
      configResourceName: r['conversion_goal_campaign_config.resource_name'],
    };
  }).sort((a, b) => a.name.localeCompare(b.name, 'pl'));

  return { account, campaigns };
}

/**
 * When each conversion action last actually fired, plus its volume in the window.
 *
 * This is the question that matters right after deploying a tag ("did anything
 * come through?") and the one that spots a tag that died months ago. Kept as a
 * separate call because `conversion_action` metrics need a date range while the
 * configuration read above must work on a brand-new account with no history.
 *
 * @param {string} customerId
 * @param {number} [days=30]
 * @param {{loginCustomerId?: string, timezone?: string}} [opts]
 * @returns {Promise<Map<string, {conversions: number, value: number, lastConversionDate: string|null}>>}
 *   keyed by conversion action ID
 */
export async function getConversionActionActivity(customerId, days = 30, opts = {}) {
  const { start, end } = calculateDateRange(days, opts.timezone);

  // Two queries, because Google refuses to segment `conversion_last_conversion_date`
  // by date (query_error 53): the window gives the volume, the unsegmented read
  // gives the last time the tag fired at all — which is the answer you want when
  // the window is empty ("dead since March" vs "never fired").
  const windowed = await runRawQuery(customerId, `
    SELECT
      conversion_action.id,
      metrics.all_conversions,
      metrics.all_conversions_value
    FROM conversion_action
    WHERE segments.date BETWEEN '${start}' AND '${end}'
  `, { loginCustomerId: opts.loginCustomerId });

  const map = new Map();
  for (const r of windowed) {
    const id = String(r['conversion_action.id'] ?? '');
    if (!id) continue;
    const prev = map.get(id) || { conversions: 0, value: 0, lastConversionDate: null };
    map.set(id, {
      conversions: prev.conversions + (Number(r['metrics.all_conversions']) || 0),
      value: prev.value + (Number(r['metrics.all_conversions_value']) || 0),
      lastConversionDate: null,
    });
  }

  try {
    const lifetime = await runRawQuery(customerId, `
      SELECT conversion_action.id, metrics.conversion_last_conversion_date
      FROM conversion_action
    `, { loginCustomerId: opts.loginCustomerId });
    for (const r of lifetime) {
      const id = String(r['conversion_action.id'] ?? '');
      if (!id) continue;
      const prev = map.get(id) || { conversions: 0, value: 0, lastConversionDate: null };
      map.set(id, { ...prev, lastConversionDate: r['metrics.conversion_last_conversion_date'] || null });
    }
  } catch { /* volume alone is still useful */ }

  return map;
}

/**
 * The account's conversion tracking setting — above all the conversion tracking
 * ID, which is the `AW-…` number GTM has to send to.
 *
 * The trap this answers: on an account under an MCC with cross-account conversion
 * tracking, the ID belongs to the MANAGER, and `conversion_tracking_id` on the
 * client account is not the one to put in GTM. When
 * `crossAccountConversionTrackingId` is set, that is the one that counts.
 *
 * @param {string} customerId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<object|null>}
 */
export async function getConversionTrackingSetting(customerId, opts = {}) {
  const ST = enums.ConversionTrackingStatus;
  const rows = await runRawQuery(customerId, `
    SELECT
      customer.id,
      customer.descriptive_name,
      customer.currency_code,
      customer.conversion_tracking_setting.conversion_tracking_id,
      customer.conversion_tracking_setting.cross_account_conversion_tracking_id,
      customer.conversion_tracking_setting.conversion_tracking_status,
      customer.conversion_tracking_setting.accepted_customer_data_terms,
      customer.conversion_tracking_setting.enhanced_conversions_for_leads_enabled,
      customer.conversion_tracking_setting.google_ads_conversion_customer
    FROM customer
    LIMIT 1
  `, { loginCustomerId: opts.loginCustomerId });

  const r = rows[0];
  if (!r) return null;
  const own = r['customer.conversion_tracking_setting.conversion_tracking_id'];
  const cross = r['customer.conversion_tracking_setting.cross_account_conversion_tracking_id'];
  const effective = cross || own;
  return {
    customerId: String(r['customer.id'] ?? ''),
    accountName: r['customer.descriptive_name'] || '',
    currency: r['customer.currency_code'] || '',
    conversionTrackingId: own ? String(own) : null,
    crossAccountConversionTrackingId: cross ? String(cross) : null,
    // What GTM must actually send to.
    gtmConversionId: effective ? `AW-${effective}` : null,
    managedBy: ST[r['customer.conversion_tracking_setting.conversion_tracking_status']]
      || String(r['customer.conversion_tracking_setting.conversion_tracking_status'] ?? ''),
    acceptedCustomerDataTerms: r['customer.conversion_tracking_setting.accepted_customer_data_terms'] === true,
    enhancedConversionsForLeads: r['customer.conversion_tracking_setting.enhanced_conversions_for_leads_enabled'] === true,
    conversionOwnerCustomer: r['customer.conversion_tracking_setting.google_ads_conversion_customer'] || null,
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Performance Max: asset groups and their listing-group filter trees
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Asset groups (ENABLED and PAUSED) of one campaign — `create-asset-group` reads
 * them to stay idempotent on the group name, the same way `create-ad-groups`
 * reads ad groups before creating new ones.
 *
 * @param {string} customerId
 * @param {string|number} campaignId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{assetGroupId:string, name:string, status:string}>>}
 */
export async function getAssetGroupsByCampaign(customerId, campaignId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const id = String(campaignId ?? '').replace(/[^0-9]/g, '');
  if (!id) return [];
  const rows = await runRawQuery(clean,
    `SELECT asset_group.id, asset_group.name, asset_group.status
     FROM asset_group
     WHERE campaign.id = ${id} AND asset_group.status IN ('ENABLED', 'PAUSED')`,
    { loginCustomerId: opts.loginCustomerId });
  return rows.map((r) => ({
    assetGroupId: String(r['asset_group.id']),
    name: r['asset_group.name'] || '',
    status: normaliseStatus(r['asset_group.status']),
  }));
}

/**
 * Look up PMax ASSET GROUPS by bare id (the id shown in the Google Ads UI).
 *
 * Shaped exactly like `getAdGroupsByIds` so `applyStatusChange` can drive it
 * without knowing PMax exists. REMOVED groups are filtered out: they cannot be
 * revived, so letting one through would only produce a confusing API error on
 * the write.
 *
 * @param {string} customerId
 * @param {Array<string|number>} assetGroupIds
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{assetGroupId:string, name:string, resourceName:string,
 *   campaignId:string, campaignName:string, status:string}>>}
 */
export async function getAssetGroupsByIds(customerId, assetGroupIds, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const ids = [...new Set((assetGroupIds || []).map((a) => String(a).replace(/[^0-9]/g, '')).filter(Boolean))];
  if (ids.length === 0) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const rows = await runRawQuery(clean,
      `SELECT asset_group.id, asset_group.name, asset_group.resource_name, asset_group.status,
              campaign.id, campaign.name
       FROM asset_group
       WHERE asset_group.id IN (${part.join(',')}) AND asset_group.status IN ('ENABLED', 'PAUSED')`,
      { loginCustomerId: opts.loginCustomerId });
    for (const r of rows) {
      out.push({
        assetGroupId: String(r['asset_group.id']),
        name: r['asset_group.name'] || '',
        resourceName: r['asset_group.resource_name'],
        campaignId: String(r['campaign.id'] ?? ''),
        campaignName: r['campaign.name'] || '',
        status: normaliseStatus(r['asset_group.status']),
      });
    }
  }
  return out;
}

/** `asset_group_listing_group_filter.type` values (ListingGroupFilterType). */
export const LISTING_FILTER_TYPE = { SUBDIVISION: 2, UNIT_INCLUDED: 3, UNIT_EXCLUDED: 4 };

/** Reverse map, for messages. */
export const LISTING_FILTER_TYPE_NAME = { 2: 'SUBDIVISION', 3: 'UNIT_INCLUDED', 4: 'UNIT_EXCLUDED' };

/**
 * Describe the `case_value` of one filter node — which product dimension it
 * splits on, and at what value.
 *
 * A node with a dimension present but no value is the catch-all sibling Google
 * shows as "Other / Wszystkie pozostałe": every subdivision must have exactly
 * one, which is why it is labelled rather than treated as missing. The ROOT node
 * has no case_value at all.
 *
 * @param {object} r - flattened row from `runRawQuery`
 * @returns {{kind:string|null, value:string|null, level:number|null, index:number|null, label:string}}
 */
export function listingFilterDimension(r) {
  const P = 'asset_group_listing_group_filter.case_value.';
  const dims = [
    { kind: 'product_type', value: r[`${P}product_type.value`], level: r[`${P}product_type.level`] },
    { kind: 'product_category', value: r[`${P}product_category.category_id`], level: r[`${P}product_category.level`] },
    { kind: 'product_brand', value: r[`${P}product_brand.value`] },
    { kind: 'product_item_id', value: r[`${P}product_item_id.value`] },
    { kind: 'product_custom_attribute', value: r[`${P}product_custom_attribute.value`], index: r[`${P}product_custom_attribute.index`] },
    { kind: 'product_channel', value: r[`${P}product_channel.channel`] },
    { kind: 'product_condition', value: r[`${P}product_condition.condition`] },
  ];
  // A dimension "is present" when the row carries either its value or its
  // level/index — the catch-all node has only the latter.
  const hit = dims.find((d) => d.value !== undefined && d.value !== null && d.value !== '')
    || dims.find((d) => d.level !== undefined && d.level !== null)
    || dims.find((d) => d.index !== undefined && d.index !== null);
  if (!hit) return { kind: null, value: null, level: null, index: null, label: '(ROOT)' };
  const value = hit.value === undefined || hit.value === null || hit.value === '' ? null : String(hit.value);
  return {
    kind: hit.kind,
    value,
    level: hit.level ?? null,
    index: hit.index ?? null,
    label: value === null ? '(POZOSTAŁE)' : `${hit.kind}=${value}`,
  };
}

/**
 * Read the COMPLETE listing-group filter tree of one PMax asset group, with a
 * child index attached to every node.
 *
 * `update-listing-filter` needs the whole tree rather than the single node it is
 * about to flip: the guards that make that flip safe are all statements about
 * neighbours — is this node a leaf, is it the root, would the asset group still
 * include anything afterwards.
 *
 * @param {string} customerId
 * @param {string|number} assetGroupId
 * @param {{loginCustomerId?: string}} [opts]
 * @returns {Promise<Array<{id:string, resourceName:string, type:number, typeName:string,
 *   listingSource:number|null, parentResourceName:string|null, assetGroupName:string,
 *   assetGroupStatus:string, dimension:object, childIds:Array<string>}>>}
 */
export async function getListingFilterTree(customerId, assetGroupId, opts = {}) {
  const clean = String(customerId).replace(/-/g, '');
  const id = String(assetGroupId).replace(/[^0-9]/g, '');
  if (!id) return [];
  const P = 'asset_group_listing_group_filter.';
  const rows = await runRawQuery(clean,
    `SELECT asset_group.id, asset_group.name, asset_group.status,
            ${P}id, ${P}resource_name, ${P}type, ${P}listing_source,
            ${P}parent_listing_group_filter,
            ${P}case_value.product_type.value, ${P}case_value.product_type.level,
            ${P}case_value.product_category.category_id, ${P}case_value.product_category.level,
            ${P}case_value.product_brand.value,
            ${P}case_value.product_item_id.value,
            ${P}case_value.product_custom_attribute.value, ${P}case_value.product_custom_attribute.index,
            ${P}case_value.product_channel.channel,
            ${P}case_value.product_condition.condition
     FROM asset_group_listing_group_filter
     WHERE asset_group.id = ${id}`,
    { loginCustomerId: opts.loginCustomerId });

  const nodes = rows.map((r) => ({
    id: String(r[`${P}id`] ?? ''),
    resourceName: r[`${P}resource_name`],
    type: Number(r[`${P}type`]),
    typeName: LISTING_FILTER_TYPE_NAME[Number(r[`${P}type`])] || String(r[`${P}type`]),
    listingSource: r[`${P}listing_source`] ?? null,
    parentResourceName: r[`${P}parent_listing_group_filter`] || null,
    assetGroupName: r['asset_group.name'] || '',
    assetGroupStatus: normaliseStatus(r['asset_group.status']),
    dimension: listingFilterDimension(r),
    childIds: [],
  }));

  const byResource = new Map(nodes.map((n) => [n.resourceName, n]));
  for (const n of nodes) {
    if (!n.parentResourceName) continue;
    const parent = byResource.get(n.parentResourceName);
    if (parent) parent.childIds.push(n.id);
  }
  return nodes;
}
