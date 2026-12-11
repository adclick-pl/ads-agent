import { GoogleAdsApi } from 'google-ads-api';
import { loadConfig, validateConfig } from './config.js';
import { loadAccounts } from './accounts.js';
import { hasAccountFor, getCredentials, getAccessToken, expiredLoginError } from '../../google-auth/scripts/tokens.js';

let rawApi = null;
let apiInstance = null;
let apiConfig = null;

/**
 * Initializes and returns the global Google Ads API client and configuration.
 * @returns {{api: GoogleAdsApi, config: object}}
 */
export function getApiClient() {
  if (apiInstance && apiConfig) {
    return { api: apiInstance, config: apiConfig };
  }

  const config = loadConfig();
  validateConfig(config);

  apiConfig = config;
  rawApi = new GoogleAdsApi({
    client_id: config.client_id,
    client_secret: config.client_secret,
  });
  // The default login (config.refresh_token) serves api-level calls such as listAccessibleCustomers.
  apiInstance = withLoginHandoff(rawApi, config.google_account);

  return { api: apiInstance, config: apiConfig };
}

/**
 * Obtains a Google Ads Customer instance for operations.
 * @param {string} [customerId] - Optional 10-digit customer ID. Falls back to default.
 * @param {string} [loginCustomerId] - Optional MCC manager ID for THIS call,
 *   overriding the global config. Needed when accounts sit under different
 *   managers (resolved per-account from accounts.json). Dashes are stripped.
 * @returns {object} The Customer instance
 */
export function getCustomer(customerId, loginCustomerId) {
  const { config } = getApiClient();

  // Clean customer ID format (remove dashes)
  let targetCustomerId = customerId ? String(customerId).replace(/-/g, '') : config.default_customer_id;

  if (!targetCustomerId) {
    throw new Error('No target Customer ID specified and no default Customer ID configured. Please specify a customer ID.');
  }

  const login = loginFor(targetCustomerId, config);
  const options = {
    customer_id: targetCustomerId,
    refresh_token: login.refreshToken,
  };

  // Per-call login_customer_id wins over global config; either way an MCC
  // manager ID MUST be passed when querying a child account.
  const effectiveLogin = loginCustomerId
    ? String(loginCustomerId).replace(/-/g, '')
    : config.login_customer_id;
  if (effectiveLogin) {
    options.login_customer_id = effectiveLogin;
  }

  return withLoginHandoff(rawApi.Customer(options), login.googleAccount);
}

/**
 * The Google login that sees this customer: `googleAccount` from accounts.json,
 * else the default login. GADS_REFRESH_TOKEN in .env always wins.
 * `googleAccount` is the google-auth account behind the token, or undefined when
 * the token does not come from the google-auth store (.env / yaml only).
 */
function loginFor(customerId, config) {
  const fallback = { refreshToken: config.refresh_token, googleAccount: config.google_account };
  if (process.env.GADS_REFRESH_TOKEN || !hasAccountFor('ads')) return fallback;
  const entry = loadAccounts().find((a) => a.id === customerId);
  if (!entry?.googleAccount) return fallback;
  const c = getCredentials('ads', entry.googleAccount);
  return { refreshToken: c.refreshToken, googleAccount: c.email };
}

// ---------------------------------------------------------------------------
// Expired login → google-auth
//
// google-ads-api refreshes the token itself, so an expired login surfaces as a
// bare `invalid_grant` from the library. google-auth owns the login: on that
// error we ask it for a token for the same Google account; it marks the token
// invalid and throws its INVALID_GRANT AuthError, which we pass on unchanged.
// Every Customer / api object handed out by this module goes through
// withLoginHandoff, so queries, mutations, the account list, the CLI and the MCP
// server all see the same error.
// ---------------------------------------------------------------------------
const isInvalidGrant = (e) =>
  e?.response?.data?.error === 'invalid_grant' || /\binvalid_grant\b/.test(String(e?.message ?? e ?? ''));

async function handOffExpiredLogin(error, googleAccount) {
  if (error?.code === 'INVALID_GRANT' || !isInvalidGrant(error)) throw error;
  if (googleAccount) await getAccessToken('ads', googleAccount); // throws google-auth's INVALID_GRANT
  // Token outside the google-auth store (.env / yaml), or the store's token still refreshes.
  throw expiredLoginError({ email: googleAccount, services: ['ads'] });
}

/**
 * Proxy over a library object: every promise it (or a nested service object such
 * as `customer.campaigns`) returns hands an expired login over to google-auth.
 */
function withLoginHandoff(target, googleAccount) {
  return new Proxy(target, {
    get(t, prop) {
      const value = Reflect.get(t, prop, t);
      const own = Object.getOwnPropertyDescriptor(t, prop);
      if (own && !own.configurable && !own.writable) return value; // Proxy invariant
      if (typeof value === 'function') {
        return (...args) => {
          const result = value.apply(t, args);
          if (result && typeof result.then === 'function') return result.catch((e) => handOffExpiredLogin(e, googleAccount));
          return result && typeof result === 'object' ? withLoginHandoff(result, googleAccount) : result;
        };
      }
      return value && typeof value === 'object' ? withLoginHandoff(value, googleAccount) : value;
    },
  });
}

/**
 * Helper to extract human-readable error messages from nested Google Ads API failures.
 * @param {Error} error 
 * @returns {string} Fully readable error report
 */
export function unpackError(error) {
  // google-auth's expired-login error IS the answer: rethrow it unchanged, so the
  // many `throw new Error(`…: ${unpackError(error)}`)` call sites never bury its
  // code (INVALID_GRANT) and message under their own prefix.
  if (error?.code === 'INVALID_GRANT') throw error;
  const hasErrors = Array.isArray(error.errors) && error.errors.length > 0;
  let message = error.message
    || (hasErrors
      ? `Google Ads rejected the request: ${error.errors[0].message || JSON.stringify(error.errors[0].error_code)}`
      : error.request_id
        ? `Google Ads returned an empty error (request_id: ${error.request_id}) — usually transient on Google's side, retry the call.`
        : 'Unknown error occurred.');
  const details = [];

  if (error.errors && Array.isArray(error.errors)) {
    error.errors.forEach((err, idx) => {
      let detail = `Error ${idx + 1}: `;
      if (err.message) detail += err.message;
      else if (typeof err === 'string') detail += err;
      else detail += JSON.stringify(err);

      if (err.error_code) {
        detail += ` (Code: ${JSON.stringify(err.error_code)})`;
      }
      if (err.trigger) {
        detail += ` [Triggered by: ${JSON.stringify(err.trigger)}]`;
      }
      if (err.location) {
        detail += ` [At: ${JSON.stringify(err.location)}]`;
      }
      details.push(detail);
    });
  }

  if (details.length > 0) {
    return `${message}\nDetails:\n${details.join('\n')}`;
  }

  return message;
}
