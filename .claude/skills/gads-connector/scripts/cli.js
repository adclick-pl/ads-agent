#!/usr/bin/env node

import { writeFileSync, readFileSync, existsSync } from 'fs';
import path from 'path';
import { getApiClient } from './client.js';
import {
  listAccounts,
  listAccessibleAccounts,
  getCampaigns,
  getCampaignBiddingInfo,
  getKeywords,
  getSearchTerms,
  getPmaxSearchTerms,
  getKeywordIdeas,
  getBudgets,
  getChangeHistory,
  runRawQuery,
  getAccountTimezone,
  getConversionActions,
  getConversionActionActivity,
  getConversionTrackingSetting,
  getConversionGoals,
} from './queries.js';
import {
  updateCampaignStatus,
  updateAdStatus,
  updateAdGroupStatus,
  updateKeywordStatus,
  updateCampaignBudget,
  updateCampaignBidding,
  renameCampaign,
  BIDDING_STRATEGIES,
  addNegativeKeywords,
  removeNegativeKeywords,
  addAccountNegativePlacements,
  addAccountNegativeYouTubeChannels,
  addAccountNegativeMobileApps,
  updateFinalUrls,
  clearKeywordFinalUrls,
  buildFinalUrlResourceName,
  swapSitelinkFinalUrls,
  addSitelinks,
  pauseSitelinkLinks,
  createSearchCampaigns,
  createPmaxCampaigns,
  createAssetGroup,
  createAdGroups,
  addKeywords,
  addAds,
  updateAdAssets,
  addCallouts,
  addPromotionAssets,
  updatePromotionCode,
  pauseCallouts,
  setAssetLinkStatus,
  addStructuredSnippets,
  linkAssets,
  addCallAssets,
  addPriceAssets,
  addYoutubeAssets,
  createDemandGenAdGroups,
  updateDemandGenChannels,
  copyAdGroupTargeting,
  addDemandGenAds,
  addDemandGenProductAds,
  addListingGroups,
  createConversionActions,
  updateConversionActions,
  updateConversionGoals,
  updateAssetGroupStatus,
  updateListingFilter,
  syncListingTypes,
  addLabelExclusion,
  addItemExclusion,
  removeItemIds,
  updateCustomAudienceUrls,
  createCustomAudience,
  addAudienceSegmentsToAssetGroup,
  updateAdGroupAudienceSegments,
  addCampaignLanguages,
  setCampaignAdSchedule,
  updateAssetAutomation,
  updateAiMax,
  addCampaignTextAssets,
} from './mutator.js';
import {
  znajdzKonto, uzupelnijNazwy, loadAccounts, registryConflicts, findAccountsFile,
  registryPath, buildRegistryDraft, writeRegistry,
} from './accounts.js';
import { rowsToCsv, parseCsv } from './csv.js';
import { chooseOutputMode, defaultCsvPath, DEFAULT_INLINE_THRESHOLD } from './output.js';
import { DEFAULT_MAX_BUDGET_CHANGE_PCT } from './safety.js';

/**
 * A list from a flag ("a,b,c") or from a file (one entry per line). The file form
 * exists for URLs: shop category paths often contain commas ("/pochwyty,c18.html"),
 * which a comma-split would silently cut into pieces.
 */
function urlList(flagValue, filePath) {
  if (filePath) return readFileSync(path.resolve(filePath), 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return String(flagValue || '').split(',').map((s) => s.trim()).filter(Boolean);
}

const PREVIEW_ROWS = 10;

// Parse command line arguments
const args = process.argv.slice(2).reduce((acc, arg) => {
  if (arg.startsWith('--')) {
    const [key, ...val] = arg.slice(2).split('=');
    acc[key] = val.length ? val.join('=') : true;
  }
  return acc;
}, {});

/**
 * Resolve the target account. `--account` or `--customer` may be a friendly
 * name/alias/slug from .claude/accounts.json, or a raw 10-digit ID. Returns the
 * customer ID plus the account's login_customer_id and timezone when known.
 */
/**
 * `--under` wskazuje węzeł drzewa PMax: same cyfry to id węzła, reszta to nazwa typu
 * produktu (dopasowywana bez względu na wielkość liter, niejednoznaczna jest odrzucana).
 */
function parseUnderSelector(value) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  return /^\d+$/.test(v) ? { filterId: v } : { productType: v };
}

async function resolveTarget() {
  const selector = args.account || args.customer;
  // Registry first; an account it doesn't know is looked up by name in Google Ads.
  const rec = await znajdzKonto(selector);
  if (rec) {
    return {
      customerId: rec.id,
      loginCustomerId: args['login-customer-id'] || rec.login_customer_id,
      timezone: rec.timezone,
      name: rec.name,
    };
  }
  return {
    customerId: undefined, // no selector → falls back to config default
    loginCustomerId: args['login-customer-id'],
    timezone: undefined,
    name: undefined,
  };
}

/**
 * When there is no registry yet, PROPOSE building one.
 *
 * `test-connection` is the last step of the install and `list-accessible` is the
 * natural first command when you don't know your account IDs. Both succeed
 * silently on a fresh checkout, and the only mention of the registry sits in
 * --help, which nobody reads after a command that just worked. Same lesson the
 * gsc-connector learned. Proposal only: the write goes through
 * `--action=init-accounts --commit` and needs the user's word.
 */
function proposeRegistry(accountCount) {
  if (findAccountsFile()) return;
  console.log(`\n💡 Rejestru kont (.claude/accounts.json) jeszcze nie ma — dlatego konto trzeba`);
  console.log(`   podawać 10-cyfrowym ID. Rejestr pozwala pisać --account=zielonyogrod, sam`);
  console.log(`   dobiera MCC i strefę czasową, a klucz wpisu jest zarazem nazwą folderu`);
  console.log(`   klienta w Konta Google Ads/ i działa tak samo w konektorach GA4 i Search Console.`);
  if (accountCount) console.log(`   Kont do zarejestrowania: ${accountCount}.`);
  console.log(`   Zobacz, co zostałoby zapisane (nic nie zmienia):`);
  console.log(`   node scripts/cli.js --action=init-accounts`);
  console.log(`   Zapis dopiero z --commit. Pełny format pól: references/accounts.example.json`);
}

/** Write rows to a CSV file and print a small JSON summary + preview. */
function writeCsvSummary(rows, file, action) {
  const target = path.resolve(file || defaultCsvPath(action));
  writeFileSync(target, rowsToCsv(rows));
  const columns = rows.length ? Object.keys(rows[0]) : [];
  console.log(JSON.stringify({
    output: target,
    rowCount: rows.length,
    columns,
    preview: rows.slice(0, PREVIEW_ROWS),
  }));
}

/**
 * Emit query results. Precedence:
 *   --json            → always inline JSON (force).
 *   --auto            → row count decides: <= threshold inline JSON, else CSV
 *                       (to --output or a temp file) + a short preview.
 *                       Tune with --max-inline-rows=N (default 500).
 *   --output=FILE     → always CSV to FILE + summary.
 *   (none)            → human-readable table.
 */
function emitRows(rows, prettyFn, action) {
  if (args.json) {
    console.log(JSON.stringify(rows));
    return;
  }
  if (args.auto) {
    const threshold = args['max-inline-rows'] ? Number(args['max-inline-rows']) : DEFAULT_INLINE_THRESHOLD;
    const mode = chooseOutputMode(rows.length, { threshold });
    if (mode === 'json') {
      console.log(JSON.stringify(rows));
    } else {
      writeCsvSummary(rows, args.output, action);
    }
    return;
  }
  if (args.output) {
    writeCsvSummary(rows, args.output, action);
    return;
  }
  prettyFn(rows);
}

/**
 * Build the list of Final-URL updates for update-ad-url / update-keyword-url,
 * from either a batch CSV (`--input`) or single-item flags.
 *
 * CSV columns (case-insensitive, first match wins):
 *   id | resource_name | ad_id | criterion   → the entity ID or full resource name
 *   final_url | new_url | url                 → the new Final URL
 *   label | grupa | ad_group | campaign       → optional human label for output
 *
 * @param {'ad'|'keyword'} entity
 * @param {string} customerId
 * @returns {Array<{resourceName: string, finalUrl: string, label: string}>}
 */
function loadFinalUrlItems(entity, customerId) {
  const pick = (obj, keys) => { for (const k of keys) if (obj[k] !== undefined && obj[k] !== '') return obj[k]; return undefined; };

  if (args.input) {
    const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
    if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
    return rows.map((r, i) => {
      const id = pick(r, ['id', 'resource_name', 'ad_id', 'criterion', 'criterion_id']);
      const url = pick(r, ['final_url', 'new_url', 'url']);
      const label = pick(r, ['label', 'grupa', 'ad_group', 'campaign']) || String(id ?? `wiersz ${i + 2}`);
      if (!id) throw new Error(`Wiersz ${i + 2}: brak kolumny id/resource_name.`);
      if (!url) throw new Error(`Wiersz ${i + 2} (${label}): brak kolumny final_url.`);
      return { resourceName: buildFinalUrlResourceName(customerId, entity, id), finalUrl: url, label };
    });
  }

  // Single-item mode
  const singleId = entity === 'ad' ? (args.ad || args.id) : (args.criterion || args.id);
  const url = args.url;
  const flag = entity === 'ad' ? '--ad=<adId>' : '--criterion=<adGroupId~criterionId>';
  if (!singleId || !url) {
    throw new Error(`${entity === 'ad' ? 'update-ad-url' : 'update-keyword-url'} wymaga ${flag} i --url=<https://...>, albo --input=mapa.csv`);
  }
  return [{ resourceName: buildFinalUrlResourceName(customerId, entity, singleId), finalUrl: url, label: String(singleId) }];
}

/**
 * Build the list of sitelink URL swaps for update-sitelink-url. A sitelink item
 * needs the FULL link resource name (e.g. .../campaignAssets/111~222~SITELINK) —
 * it can't be built from a bare ID — plus the new Final URL.
 *
 * CSV columns: link_resource_name | resource_name | id → the full link resource
 * name; final_url | new_url | url → new URL; label | grupa | campaign → optional.
 *
 * @returns {Array<{linkResourceName: string, finalUrl: string, label: string}>}
 */
function loadSitelinkItems() {
  const pick = (obj, keys) => { for (const k of keys) if (obj[k] !== undefined && obj[k] !== '') return obj[k]; return undefined; };

  if (args.input) {
    const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
    if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
    return rows.map((r, i) => {
      const rn = pick(r, ['link_resource_name', 'resource_name', 'id']);
      const url = pick(r, ['final_url', 'new_url', 'url']);
      const label = pick(r, ['label', 'grupa', 'campaign']) || rn;
      if (!rn) throw new Error(`Wiersz ${i + 2}: brak kolumny link_resource_name/resource_name.`);
      if (!String(rn).includes('/')) throw new Error(`Wiersz ${i + 2} (${label}): sitelink wymaga PEŁNEGO resource_name linku (np. .../campaignAssets/111~222~SITELINK), nie samego ID.`);
      if (!url) throw new Error(`Wiersz ${i + 2} (${label}): brak kolumny final_url.`);
      return { linkResourceName: String(rn), finalUrl: url, label };
    });
  }

  const rn = args.sitelink;
  const url = args.url;
  if (!rn || !url) throw new Error('update-sitelink-url wymaga --sitelink=<pełny resource_name linku> i --url=<https://...>, albo --input=mapa.csv');
  if (!String(rn).includes('/')) throw new Error('--sitelink musi być PEŁNYM resource_name linku (np. customers/ID/campaignAssets/111~222~SITELINK).');
  return [{ linkResourceName: String(rn), finalUrl: url, label: String(rn) }];
}

function printHelp() {
  console.log(`
🚀 --- Google Ads Connector CLI --- 🚀

Sposób użycia:
  node scripts/cli.js --action=<action> [opcje]
  node scripts/cli.js --list-accounts            (konta z .claude/accounts.json)

Akcje odczytu:
  test-connection         Test połączenia z API.
  list-accessible         WSZYSTKIE konta dostępne dla użytkownika: bezpośrednio
                          udostępnione (np. konto klienta spoza MCC) + dzieci
                          każdego MCC. Pokazuje, jaki --login-customer-id użyć.
  list-accounts           Konta klientów pod JEDNYM MCC (z API).
  check-accounts          Sprawdza rejestr .claude/accounts.json pod kątem
                          niejednoznaczności (powtórzone klucze, ID, aliasy;
                          alias zasłonięty cudzym kluczem; kilka "default").
                          Kod wyjścia 1, gdy coś znalazł.
  get-campaigns           Kampanie i statystyki.
  get-keywords            Słowa kluczowe i Quality Score.
  get-search-terms        Hasła wyszukiwania Search (do negatywów).
  get-pmax-search-terms   Hasła wyszukiwania dla Performance Max (--campaign opcjonalnie).
  keyword-ideas           Research słów kluczowych w Keyword Planner (--keywords i/lub --url).
  get-budgets             Aktywne budżety.
  get-bidding             Strategia licytacji kampanii (--campaign=<ID>): nazwa strategii,
                          tCPA/tROAS i czy kampania siedzi na strategii portfelowej.
                          Nazwa dekodowana przez enums biblioteki, więc zgodna z wersją API.
  get-change-history      Kto co zmienił na koncie (change_event; maks. 29 dni wstecz,
                          --user=email[,email] opcjonalny filtr; teksty wykluczeń
                          rozwiązywane dla poziomu grupy i kampanii).
  raw-query               Własne zapytanie GAQL (wymaga --query).
  list-goals              Cele konwersji: które kategorie są celami konta, który poziom
                          celów (konto/kampania) ma każda kampania i na co REALNIE
                          licytuje (efektywne cele). Akcja główna liczy się do stawek
                          tylko wtedy, gdy jej cel jest aktywny na tym poziomie.

Akcje zapisu (domyślnie SYMULACJA — zapis dopiero z --commit):
  init-accounts           Zakłada/uzupełnia rejestr .claude/accounts.json z kont
                          widocznych dla tego loginu (list-accessible). Klucz
                          buduje z nazwy konta, dopisuje ID, MCC, walutę i strefę.
                          Pomija konta managerskie, nieaktywne i te już w rejestrze;
                          istniejących wpisów NIE nadpisuje. Nie nadaje aliasów ani
                          flagi "default" — te dopisujesz sam. Konta, których nazwa
                          nie daje czytelnego klucza (albo daje klucz zajęty/zderzony
                          z innym kontem), są pomijane z podaniem powodu.
                          Opcje: --commit, --accounts-file=<ścieżka>.
  update-goals            Cele konwersji. --account-goals=KAT[,KAT~ŹRÓDŁO] to PEŁNA lista
                          celów konta (reszta przestaje się liczyć), np.
                          SUBMIT_LEAD_FORM,CONTACT,QUALIFIED_LEAD. --campaigns=all|ID,ID
                          --level=account|campaign przełącza kampanie na cele konta albo
                          własne. Symulacja pokazuje cele każdej kampanii przed i po;
                          blokuje, gdy strategia oparta na konwersjach zostałaby bez celu.
                          Kampanie próbne eksperymentów są pomijane.
  update-status           Zmiana statusu kampanii (--campaign, --status).
  update-ad-status        Wstrzymanie/wznowienie REKLAM po ID reklamy (tym z UI).
                          Pojedynczo/lista: --ad=<ID[,ID]> --status=<ENABLED|PAUSED>;
                          wsadowo: --input=mapa.csv (kolumny: ad_id,status).
                          Zwalnia slot, gdy grupa ma limit 3 aktywnych RSA.
  update-keyword-status   Wstrzymanie/wznowienie SŁÓW KLUCZOWYCH.
                          --criterion=<adGroupId~criterionId[,...]> --status=<...>;
                          wsadowo: --input=mapa.csv (kolumny: criterion,status).
                          Odwracalna emerytura dla słowa — historia zostaje.
  update-ad-group-status  Wstrzymanie/wznowienie GRUP REKLAM po ID grupy.
                          Pojedynczo/lista: --ad-group=<ID[,ID]> --status=<...>;
                          wsadowo: --input=mapa.csv (kolumny: ad_group_id,status).
                          Tym wznawiasz grupę, której create-ad-groups nie ruszy
                          (jest idempotentne i pomija istniejące).
  update-asset-group-status
                          Wstrzymanie/wznowienie GRUP PLIKÓW w Performance Max.
                          Pojedynczo/lista: --asset-group=<ID[,ID]> --status=<ENABLED|PAUSED>;
                          wsadowo: --input=mapa.csv (kolumny: asset_group_id,status).
                          Sezonowy włącznik konta PMax. Uwaga: wstrzymanie grupy
                          nie zatrzymuje produktów — nadal lecą z grupy zbiorczej.
  update-listing-filter   Przełącza JEDEN liść drzewa filtrów PMax:
                          włączony <-> wykluczony (INCLUDED <-> EXCLUDED).
                          --asset-group=<ID> --to=<INCLUDED|EXCLUDED>
                          + --product-type="typ produktu" albo --filter-id=<ID>.
                          Jedyny sposób, by zdjąć wykluczenie typu produktu:
                          API nie pozwala edytować typu węzła, więc to usunięcie
                          starego liścia i utworzenie przeciwnego (tak robi panel).
                          Symulacja jest walidowana przez Google (validate_only).
                          Rusza tylko LIŚCIE, nigdy podziałów ani korzenia.
  sync-listing-types      Dorównuje węzły product_type grup plików PMax do feedu:
                          dokłada brakujące nazwy kategorii, przełącza istniejące
                          i sprząta martwe (takie, których w feedzie już nie ma).
                          --input=mapa.csv (kolumny: asset_group_id,product_type,action,
                          gdzie action = INCLUDED | EXCLUDED | REMOVE) — jeden plik
                          obsługuje wiele grup plików, każda w osobnym żądaniu.
                          Skrót dla jednej grupy: --asset-group=<ID>
                          --types="typ1,typ2" --to=<INCLUDED|EXCLUDED|REMOVE>.
                          PO CO: drzewo filtrów trzyma nazwy kategorii przepisane
                          z ręki, a feed potrafi je zmienić z dnia na dzień. Węzeł
                          z nieistniejącą nazwą nie zgłasza błędu — po prostu nic
                          nie łapie: grupa plików głodnieje, a wykluczenie przestaje
                          chronić, bo produkty spadają do „wszystko inne".
                          Akcja update-listing-filter tego nie zrobi — przełącza WYŁĄCZNIE
                          liść, który już istnieje.
                          Odmawia, gdy typy wiszą pod różnymi podziałami, gdy usunięcie
                          zabrałoby podwęzły i gdy po zmianie w gałęzi nie zostałby ani
                          jeden włączony typ przy wykluczonym „wszystko inne".
                          Snapshot drzewa przed zmianą (--snapshot=przedrostek).
                          Typy na kilku poziomach (kategoria → podkategoria):
                          --under=<id węzła | typ produktu> (albo kolumna under)
                          wskazuje podział, pod który trafiają wiersze.
                          Symulacja jest walidowana przez Google (validate_only).
  add-label-exclusion     Dopilnowuje, by grupa plików PMax WYKLUCZAŁA etykietę
                          niestandardową z feedu (typowo: śmieci oznaczone
                          etykietą custom_label_0 = wyklucz).
                          --asset-group=<ID> --label-value="wyklucz"
                          [--label-index=0..4, domyślnie 0]
                          Wykluczenie ląduje zawsze na PIERWSZYM podziale: nic (już
                          tam jest), przełączenie albo dołożenie liścia przy korzeniu —
                          albo PRZEBUDOWĘ: etykieta staje się pierwszym podziałem, całe
                          obecne drzewo zjeżdża pod jej gałąź „wszystko inne", a jej
                          głębsze podziały znikają. Zakres kierowania zostaje ten sam.
                          Jedna z akcji, które usuwają kryteria (obok
                          add-item-exclusion, sync-listing-types i remove-item-ids) — wolno im,
                          bo drzewo filtrów to sama konfiguracja kierowania, a przed
                          zmianą leci snapshot (--snapshot=plik.json, domyślnie
                          listing-tree-<ID>-<data>.json w katalogu roboczym).
                          Węzły dostają nowe id, więc ich statystyki startują od zera;
                          historia kampanii i produktów zostaje nietknięta.
                          Symulacja jest walidowana przez Google (validate_only).
  add-item-exclusion      Wyklucza KONKRETNE PRODUKTY (po product_item_id) z grupy
                          plików PMax — droga bez feedu i bez etykiety.
                          --asset-group=<ID> + --item-ids="id1,id2"
                          albo --input=plik.csv (kolumna item_ids; ID rozdziel
                          spacją, przecinkiem albo | ; wiele wierszy się skleja).
                          ID trafiają do API MAŁYMI literami — tak je trzyma
                          Google Ads, choć feed bywa pisany inaczej; bez tego
                          każde kolejne uruchomienie dokładałoby duplikaty.
                          Sam dobiera najmniejszą możliwą zmianę: nic (już
                          wykluczone), przełączenie liścia, dołożenie liścia obok
                          istniejącego podziału po item_id — albo PRZEBUDOWĘ, gdy
                          korzeń dzieli po czym innym. Uwaga: drzewo rośnie o jeden
                          węzeł na WARIANT i utrzymuje się je w każdej grupie plików
                          osobno, więc przy wykluczeniach obejmujących całe konto
                          tańszy jest --action=add-label-exclusion.
                          Gdy podział po ID siedzi NIŻEJ w drzewie (przebudowa przy
                          korzeniu jest wtedy zabroniona), --under=<id | typ produktu>
                          kieruje wykluczenia pod wskazany węzeł: dokłada je do
                          istniejącego podziału po ID albo dzieli po ID włączony liść
                          („wszystko inne" pod nim zostaje włączone).
                          Usuwa kryteria na tych samych zasadach co
                          add-label-exclusion (snapshot przed zmianą: --snapshot=).
                          Symulacja jest walidowana przez Google (validate_only).
  remove-item-ids         USUWA wskazane liście ID produktu (włączone albo
                          wykluczone) z drzewa grupy plików PMax — sprzątanie list
                          ID, które zastąpił węzeł typu produktu. Produkt nie znika
                          z kampanii: spada do „wszystko inne" obok i dalej decyduje
                          reszta drzewa — symulacja pokazuje to per ID (pole skutki).
                          --asset-group=<ID> + --item-ids="id1,id2" albo --input=plik.csv
                          (kolumna item_ids); --under=<id> gdy to samo ID jest w kilku
                          gałęziach. Usuwa tylko liście, nigdy podziały; odmawia, gdy
                          pod podziałem zostałoby samo „wszystko inne" albo gdy grupa
                          przestałaby cokolwiek wyświetlać. Snapshot przed zmianą
                          (--snapshot=), symulacja walidowana przez Google.
  update-budget           Zmiana budżetu dziennego (--budget-id, --amount).
                          SafetyLimits blokuje skok > ${DEFAULT_MAX_BUDGET_CHANGE_PCT}% — użyj --force, by wymusić.
  update-bidding          Zmiana STRATEGII STAWEK istniejącej kampanii.
                          --campaign=<ID> --strategy=<MAXIMIZE_CLICKS|MAXIMIZE_CONVERSIONS|
                          MAXIMIZE_CONVERSION_VALUE|MANUAL_CPC>, opcjonalnie --target-cpa=<x>,
                          --target-roas=<x> (np. 6.5 = 650%), --cpc-bid-ceiling=<x>,
                          --enhanced-cpc. Pominięcie celu = brak celu: kampania nie jest
                          nim ograniczana i Google uczy się sam. Symulacja pokazuje plan
                          from→to i ostrzega, że przełączenie restartuje fazę uczenia.
                          Odmawia dla kampanii na strategii PORTFOLIO (trzeba ją najpierw
                          odpiąć w panelu) i dla kampanii roboczych/eksperymentów.
  rename-campaign         Zmiana NAZWY kampanii (--campaign=<ID> --name="Nowa nazwa").
                          Odmawia, gdy nazwa jest już zajęta przez inną kampanię
                          (Google wymaga unikalnych nazw wśród nieusuniętych).
  add-negatives           Negatywne słowa kluczowe w kampanii (--campaign), w jednej grupie
                          reklam (--ad-group) ALBO na liście wspólnej wykluczeń (--shared-list=<ID>,
                          działa we wszystkich kampaniach, do których lista jest podpięta;
                          ID: raw-query "SELECT shared_set.id, shared_set.name FROM shared_set
                          WHERE shared_set.type = NEGATIVE_KEYWORDS"); --keywords, --match-type.
  remove-negatives        Usuwa wykluczające słowa z kampanii albo grupy reklam (--campaign | --ad-group,
                          --keywords, --match-type).
                          Jedyne usuwanie słów w konektorze — dozwolone, bo da się je cofnąć:
                          wynik podaje gotową komendę add-negatives przywracającą stan.
                          Rusza tylko wykluczenia z tego poziomu o tym samym tekście I typie dopasowania.
  add-negative-placements Wykluczenia miejsc docelowych — domeny (--domains).
  add-negative-youtube-channels  Wykluczenia kanałów YouTube na poziomie konta (--channels).
  add-negative-mobile-apps  Wykluczenia pojedynczych aplikacji mobilnych na poziomie konta
                          (--apps="2-com.example.app,1-123456789", też link do sklepu).
  update-custom-audience  Dopisuje/usuwa URL-e w niestandardowym segmencie odbiorców
                          (--audience=<custom_audience.id> --add-urls="a,b" --remove-urls="c").
                          URL-e z przecinkiem w ścieżce → --add-urls-file=plik (1 URL na linię).
                          Pozostałe elementy (słowa kluczowe) zostają; duplikaty są pomijane.
  create-custom-audience  Nowy niestandardowy segment z URL-i i/lub słów (--name="…" --urls="a,b"
                          --keywords="x,y"; albo --urls-file=plik, 1 URL na linię — dla URL-i
                          z przecinkiem). Segment o tej samej nazwie → zwraca istniejący.
  add-asset-group-audience  Dopina segmenty do sygnału odbiorców grupy plików PMax
                          (--asset-group=<ID> --custom-audience=<ID[,ID]> i/lub
                          --user-list=<ID[,ID]> — listy remarketingowe). Reszta sygnału
                          zostaje; grupa bez sygnału odbiorców → odmowa (dodaj go raz w panelu).
  update-ad-group-audience  Listy remarketingowe w odbiorcach grupy Demand Gen
                          (--ad-group=<ID> --add-user-list=<ID[,ID]> i/lub
                          --remove-user-list=<ID[,ID]>). Wiek, płeć i wykluczenia zostają;
                          --all-ages zdejmuje ograniczenie wieku (reklama dla każdego wieku);
                          --name="<nazwa>" zmienia nazwę tych odbiorców (też bez zmiany list).
                          Usuwa też listy, których konto już nie widzi. Odmawia, gdy tych
                          samych odbiorców używa inna grupa albo gdy zostałyby puste.
  add-languages           Dodaje języki do kampanii (--campaign=<ID[,ID]> --languages=ru,uk
                          albo ID 1031,1036). Kampanię kierowaną na wszystkie języki pomija —
                          dodanie języka by ją zawęziło.
  set-ad-schedule         Zastępuje harmonogram reklam kampanii (--campaign=<ID[,ID]>
                          --schedule="MON-FRI 00:00-24:00; SAT 10:00-14:00", dni też pn..nd;
                          "always" = bez ograniczeń). Stare wpisy usuwa i tworzy nowe
                          w jednym żądaniu — Google nie przyjmie godzin nachodzących na
                          stare. Symulacja pokazuje harmonogram przed i po oraz korekty
                          stawek, które przepadną.
  update-asset-automation Włącza/wyłącza automatyzacje kampanii (głównie PMax): --campaign=<ID[,ID]>
                          --off=<…> i/lub --on=<…>. Przełączniki: url-expansion (rozwijanie
                          końcowego URL), text, image-extraction, image-enhancement,
                          image-design-versions, video-enhancement, video-vertical, video-shorter,
                          video-from-assets, landing-page-preview, all (albo pełna nazwa enuma).
  update-ai-max           AI Max w kampanii Search: --ai-max=on|off (wymaga --campaign=<ID[,ID]>)
                          i/lub --search-term-matching=on|off dla grup (--ad-group=<ID[,ID]> albo
                          wszystkie grupy z --campaign). Dopasowanie off we wszystkich grupach ze
                          słowami = AI Max włączony w kampanii, ale w praktyce nieaktywny.
                          Grupy DSA pomija (ustawienie ich nie dotyczy).
  update-ad-url           Zmiana Final URL reklamy (RSA). Pojedynczo: --ad=<adId> --url=<...>;
                          wsadowo: --input=mapa.csv (kolumny: id,final_url).
  update-keyword-url      Zmiana Final URL słowa kluczowego (override). Pojedynczo:
                          --criterion=<adGroupId~criterionId> --url=<...>; wsadowo: --input=mapa.csv.
  clear-keyword-url       Czyści override Final URL słowa (final_urls=[]) → słowo dziedziczy URL
                          reklamy. Tylko --input=mapa.csv (kolumna id lub resource_name).
  update-sitelink-url     Zmiana Final URL sitelinka bez utraty danych: klonuje asset z nowym
                          URL, podpina (ENABLED) i wstrzymuje stary link (PAUSED). Pojedynczo:
                          --sitelink=<pełny resource_name linku> --url=<...>; wsadowo: --input=mapa.csv.
  add-sitelinks           Tworzy NOWE sitelinki (asset + link) na poziomie konta lub kampanii,
                          atomowo. Tylko --input=mapa.csv (kolumny: level=customer|campaign,
                          campaign_id,link_text,description1,description2,final_url).
  pause-sitelinks         Wstrzymuje (PAUSED) istniejące linki sitelink — dane zostają.
                          --input=mapa.csv (kolumna link_resource_name) lub --links="rn1,rn2".
  create-campaigns        Tworzy KAMPANIE Search wraz z budżetem dziennym. Domyślnie powstają
                          jako PAUSED (kampania ENABLED zaczyna wydawać od razu). Idempotentne
                          po nazwie kampanii; budżet o istniejącej nazwie jest ponownie użyty,
                          a nie duplikowany (kwoty nie zmienia — od tego jest update-budget).
                          Tylko --input=mapa.csv (kolumny: campaign_name,budget_amount
                          [,budget_name,status,bidding_strategy,cpc_bid_ceiling,target_cpa,
                          target_roas,enhanced_cpc,geo_targets,excluded_geo_targets,languages,
                          geo_target_type,search_partners,content_network,
                          eu_political_advertising,start_date,end_date]).
                          excluded_geo_targets = wykluczone lokalizacje (ID rozdzielone |),
                          np. Polska bez dużych miast: geo_targets=2616 + lista miast.
                          bidding_strategy: MAXIMIZE_CLICKS (domyślnie) | MAXIMIZE_CONVERSIONS |
                          MAXIMIZE_CONVERSION_VALUE | MANUAL_CPC. Domyślnie Polska (2616),
                          polski (1030), obecność w lokalizacji, bez partnerów i sieci reklamowej.
  create-pmax             Tworzy kampanie PERFORMANCE MAX tylko z feedem (bez tekstów i grafik):
                          budżet + kampania + jedna grupa plików + filtr produktów, atomowo.
                          Domyślnie PAUSED, idempotentne po nazwie, budżet o istniejącej nazwie
                          jest ponownie użyty. Tylko --input=mapa.csv (kolumny: campaign_name,
                          budget_amount,merchant_id,final_url[,target_roas,product_types,
                          product_type_level,asset_group_name,budget_name,feed_label,status,
                          geo_targets,languages,geo_target_type,eu_political_advertising,
                          start_date,end_date]). product_types rozdziel | — każdy typ jest
                          włączony, „wszystko inne" wykluczone; bez nich kampania bierze cały feed.
                          product_type_level: 1-5 (domyślnie 1). Strategia: maks. wartość konw.
  create-asset-group      Dokłada GRUPĘ PLIKÓW tylko z feedem (bez tekstów i grafik) do
                          ISTNIEJĄCEJ kampanii PMax — razem z drzewem produktów, atomowo.
                          Do wydzielenia kategorii w większej kampanii jako osobnej grupy:
                          brak zasobów trzyma ją z dala od Discover/Gmaila/YouTube.
                          --campaign=<ID> --name="…" --final-url=<URL>
                          [--product-type="poziom1 > poziom2"]  kategoria włączona
                          [--include-items=<ID,ID | plik.txt>]  włączone po ID (także spoza kategorii)
                          [--exclude-items=<ID,ID | plik.txt>]  wykluczone po ID (wycina z kategorii)
                          [--exclude-label=wyklucz --label-index=0]  etykieta wykluczona
                          Pierwszeństwo: etykieta > ID > kategoria; reszta feedu wykluczona.
                          Domyślnie PAUSED (--status=ENABLED, by od razu działała),
                          idempotentne po nazwie grupy. Symulacja walidowana przez Google.
  create-ad-groups        Tworzy grupy reklam w istniejących kampaniach Search. Idempotentne:
                          pomija grupę, której nazwa już jest w kampanii. Tylko --input=mapa.csv
                          (kolumny: campaign_id,ad_group_name[,status,cpc_bid]).
                          cpc_bid = maks. CPC grupy w walucie konta (tylko MANUAL_CPC).
  add-keywords           Dodaje POZYTYWNE słowa kluczowe do grup reklam. Idempotentne: pomija
                          duplikaty (tekst + typ dopasowania). Grupę wskazujesz przez ad_group_id
                          albo campaign_id + ad_group_name. Tylko --input=mapa.csv
                          (kolumny: [ad_group_id|campaign_id+ad_group_name],keyword,match_type[,final_url]).
  add-callouts            Dodaje objaśnienia (callouts) na poziomie konta/kampanii/grupy.
                          Idempotentne. --input=mapa.csv (kolumny: level,campaign_id,
                          ad_group_name|ad_group_id,text[,start_date,end_date]).
                          Daty RRRR-MM-DD — objaśnienie okresowe samo się wyłączy.
  add-campaign-headlines  Nagłówki/teksty na poziomie KAMPANII (Google dokleja je do każdej
                          RSA w kampanii) — dobre na okresową ofertę bez edycji reklam.
                          Limit Google: 3 aktywne nagłówki i 2 teksty na kampanię; paczka
                          ponad limit jest blokowana z listą aktywnych linków do
                          wstrzymania (pause-assets). Tekst już podpięty (też wstrzymany)
                          jest pomijany. Symulacja walidowana przez Google.
                          --input=mapa.csv (kolumny: campaign_id,text[,field_type=HEADLINE|DESCRIPTION]).
  pause-callouts          Wstrzymuje objaśnienia — dane zostają. Callout jest niezmienialny,
                          więc "edycja" = add-callouts nowego + pause-callouts starego.
                          --input=mapa.csv (kolumna link_resource_name) lub --links="rn1,rn2".
  pause-assets            To samo dla DOWOLNEGO rozszerzenia (fragment, cennik, obraz,
                          sitelink, callout, promocja) — wstrzymuje link, zasób zostaje.
                          --input=mapa.csv (kolumna link_resource_name) lub --links="rn1,rn2".
  enable-assets           Odwrotność pause-assets: włącza z powrotem wstrzymany link.
                          Tak wraca się do poprzedniej wersji niezmienialnego zasobu
                          (promocja, objaśnienie) — zamiast tworzyć kopię tego, co konto
                          już ma. Te same argumenty co pause-assets.
  update-promotion-assets WYJĄTEK: zmienia sam kod istniejących promocji w miejscu (statystyki
                          starego kodu przechodzą na nowy). Domyślnie nowa promocja =
                          add-promotion-assets + pause-assets starej. Symulacja walidowana
                          przez Google. --assets="ID1,ID2" --promotion-code=NOWYKOD.
  link-assets             Podpina ISTNIEJĄCE komponenty (po asset_id) na poziomie konta/kampanii/
                          grupy — bez tworzenia nowych, np. przy kopii kampanii (sitelinki,
                          objaśnienia, obrazy, logo, nazwa firmy). Idempotentne po miejscu +
                          asset_id + field_type. Symulacja walidowana przez Google.
                          --input=mapa.csv (kolumny: level,campaign_id|ad_group_id|ad_group_name,
                          asset_id,field_type). field_type: SITELINK, CALLOUT, AD_IMAGE,
                          BUSINESS_LOGO, BUSINESS_NAME, HEADLINE, DESCRIPTION, ...
  add-structured-snippets Dodaje fragmenty strukturalne na poziomie konta/kampanii/grupy.
                          Idempotentne po NAGŁÓWKU na danym poziomie. --input=mapa.csv
                          (kolumny: level,campaign_id|ad_group_id|ad_group_name,header,
                          value1..value10 albo values="a|b|c"). Nagłówek musi być z listy
                          Google dla języka konta (PL: Typy, Usługi, Marki, Style, Modele...).
  add-call-assets         Dodaje rozszerzenia połączeń (numer telefonu) na poziomie
                          konta/kampanii/grupy. Idempotentne po kraju + cyfrach numeru.
                          Inny AKTYWNY numer na tym samym poziomie jest wypisywany
                          (otherEnabledNumbers) do wstrzymania pause-assets. Symulacja
                          walidowana przez Google. --input=mapa.csv (kolumny: level,
                          campaign_id,country_code,phone_number[,call_conversion_reporting_state,
                          call_conversion_action,schedule]). reporting_state: account |
                          resource (wymaga call_conversion_action = ID konwersji) | off.
                          schedule: "MON-FRI 09:00-17:00; SAT 10:00-14:00" (albo pn-pt),
                          minuty 00/15/30/45; puste = zawsze.
  add-price-assets        Dodaje rozszerzenia cenowe. Jeden wiersz CSV = jedna pozycja
                          cennika; wiersze z tym samym "group" tworzą jedno rozszerzenie
                          (3-8 pozycji). Ceny w walucie standardowej, NIE w mikro.
                          Idempotentne po TYPIE cennika na danym poziomie. --input=mapa.csv
                          (kolumny: group,level,campaign_id,price_type,price_qualifier,
                          language,unit,currency,header,description,price,final_url).
  add-ads                 Dodaje reklamy RSA do grup reklam. Idempotentne po TREŚCI: pomija
                          reklamę o tym samym zestawie nagłówków/tekstów i Final URL. Tylko
                          --input=mapa.csv (kolumny: [ad_group_id|campaign_id+ad_group_name],
                          final_url,headline1..15,description1..4[,path1,path2,final_url_suffix]).
                          final_url_suffix = parametry doklejane do URL (np. UTM), jak w UI.
                          Przypięcie nagłówka: dopisz "|H1", "|H2" albo "|H3" na końcu
                          komórki (np. "Donice ceramiczne|H1"). Marker nie liczy się do
                          limitu 30 znaków. Bez markera nagłówek rotuje swobodnie.
  --- Demand Gen (kampanie DemGen; kolejność jak niżej) ---
  add-youtube-assets      1/5. Dodaje film YouTube jako ZASÓB konta. Idempotentne po ID filmu
                          (Google NIE deduplikuje — dwa wywołania = dwa zasoby na ten sam film,
                          a zasobów nie da się usunąć). Przyjmuje ID albo dowolny URL
                          (watch?v=, youtu.be, /shorts/, /embed/). Zwraca asset_id do kroku 4.
                          --input=mapa.csv (kolumny: video[,name]).
  create-demand-gen-ad-groups
                          2/5. Tworzy grupy reklam w istniejących kampaniach DEMAND GEN.
                          Odmawia, gdy kampania nie jest DemGen. Idempotentne po nazwie.
                          Kanały ustawiasz JEDNYM z dwóch pól (to oneof w API):
                            channel_strategy=ALL_CHANNELS | ALL_OWNED_AND_OPERATED_CHANNELS
                            channels=youtube_shorts|youtube_in_feed|youtube_in_stream|discover|gmail|display
                          Puste oba = grupa dziedziczy domyślne kampanii.
                          --input=mapa.csv (kolumny: campaign_id,ad_group_name[,status]
                          [,channel_strategy|channels]).
  update-demand-gen-channels
                          Zmienia kanały ISTNIEJĄCYCH grup Demand Gen (np. dołącza in-stream).
                          Lista kanałów to komplet: kanał spoza listy zostaje WYŁĄCZONY.
                          Odmawia, gdy grupa nie jest w kampanii DemGen; pomija grupy, które
                          już mają te kanały. Pojedynczo/lista: --ad-group=<ID[,ID]>
                          --channels="youtube_in_stream|youtube_in_feed" albo
                          --channel-strategy=ALL_CHANNELS; wsadowo: --input=mapa.csv
                          (kolumny: ad_group_id,channel_strategy|channels).
  copy-ad-group-targeting 3/5. Klonuje targetowanie z istniejącej grupy na nową. Zachowanie
                          zależy od trybu grupy DOCELOWEJ (pole "audienceGrouped" w wyniku):
                            • audience grouped (typowe dla DemGen) — całe targetowanie, RAZEM
                              z demografią, siedzi w zasobie Audience; kopiowane jest wyłącznie
                              to jedno przypisanie odbiorców, reszta trafia do "notCopied".
                            • bez grupowania — wiek, płeć, dochód, status rodzicielski,
                              zainteresowania, odbiorcy własni/łączeni i listy pojedynczo.
                          Pomija wartości UNKNOWN/UNSPECIFIED (Google ich nie przyjmuje).
                          Niczego nie gubi po cichu — ZAWSZE czytaj "notCopied".
                          Idempotentne (pomija kryteria już obecne na celu).
                          --input=mapa.csv (kolumny: source_ad_group_id,target_ad_group_id).
  add-demand-gen-ads      4/5. Tworzy reklamy wideo responsywne Demand Gen. Film musi już być
                          zasobem konta (krok 1) — ta akcja go NIE tworzy. API wymaga filmu,
                          logo i nazwy firmy. CTA jest zasobem, nie enumem: brakujące zasoby CTA
                          tworzy sama i współdzieli między wierszami. Idempotentne po
                          (grupa + film + Final URL). --input=mapa.csv (kolumny: ad_group_id,
                          final_url,video,logo_asset_id,business_name,headline1..5,
                          long_headline1..5,description1..5[,cta,status,name]).
  add-demand-gen-product-ads
                          4b/5. Tworzy reklamy PRODUKTOWE Demand Gen — ten typ renderuje
                          produkty z feedu, czyli robi z remarketingu DemGen remarketing
                          DYNAMICZNY (multi-asset pokazuje wszystkim tę samą kreację).
                          Może stać w grupie obok reklamy wideo. Jeden nagłówek i jeden
                          tekst (nie listy). Odmawia, gdy grupa nie jest w kampanii DemGen
                          albo nie ma jeszcze kanału produktowego (→ add-listing-groups).
                          Idempotentne po (grupa + nagłówek + Final URL).
                          --input=mapa.csv (kolumny: ad_group_id,final_url,headline,
                          description,logo_asset_id,business_name[,cta,breadcrumb1,
                          breadcrumb2,status,name]).
  add-listing-groups      5/5. Podpina kanał produktowy do grupy DemGen, zawężony do wskazanych
                          produktów — buduje drzewo: korzeń + po jednym węźle na produkt +
                          węzeł "wszystko inne" jako WYKLUCZONY (bez niego poszedłby cały
                          katalog). Odmawia, gdy grupa ma już kanał produktowy — przebudowa
                          wymaga usuwania kryteriów, a konektor nie usuwa (zrób to w UI).
                          --input=mapa.csv (kolumny: ad_group_id,product_item_ids — ID rozdziel
                          | ; lub przecinkiem, albo jeden wiersz na produkt).

  update-ad-assets        Podmienia nagłówki/teksty ISTNIEJĄCEJ reklamy RSA (to samo ID reklamy,
                          nic nie jest wstrzymywane). Grupa musi mieć dokładnie jedną RSA albo
                          podaj ad_id. --input=mapa.csv (kolumny jak w add-ads, bez final_url).

Opcje:
  --account=<nazwa|alias|ID>  Alias z accounts.json, nazwa konta w Google Ads (szukana na
                              kontach tego loginu, gdy rejestr jej nie zna) LUB 10-cyfrowe ID.
  --customer=<ID|nazwa>       To samo co --account.
  --login-customer-id=<ID>    MCC nadrzędny (nadpisuje accounts.json / config).
  --days=<n>                  Zakres dni (domyślnie 30; liczony w strefie konta).
  --min-cost=<x>              Minimalny koszt dla get-search-terms.
  --item-ids="a,b"            ID produktów do wykluczenia (add-item-exclusion).
  --under=<id|typ produktu>   Węzeł drzewa PMax, pod którym działać (add-item-exclusion:
                              podział po ID do uzupełnienia albo liść do podzielenia
                              po ID; sync-listing-types: podział po typie produktu).
  --label-value="wyklucz"     Wartość etykiety do wykluczenia (add-label-exclusion).
  --label-index=<0-4>         Który custom_label (domyślnie 0).
  --snapshot=<plik.json>      Gdzie zapisać drzewo sprzed przebudowy.
  --query="<GAQL>"            Zapytanie GAQL (dla raw-query).
  --keywords="a,b"            Słowa-zalążki dla keyword-ideas; lub frazy do add-negatives (po przecinku).
  --match-type=<typ>          OBOWIĄZKOWE dla add-negatives i remove-negatives: EXACT | PHRASE | BROAD (wybierz świadomie).
  --url=<https://...>         Strona-zalążek dla keyword-ideas (zamiast/oprócz --keywords).
  --geo=<ID>                  geoTargetConstant dla keyword-ideas (domyślnie 2616 = Polska).
  --language=<ID>             languageConstant dla keyword-ideas (domyślnie 1030 = polski).
  --network=<sieć>            GOOGLE_SEARCH (domyślnie) lub GOOGLE_SEARCH_AND_PARTNERS.
  --page-size=<n>             Limit pomysłów dla keyword-ideas (domyślnie 1000).
  --auto                      Inteligentny output: wynik <= progu → JSON inline;
                              powyżej → CSV (do --output albo pliku tymczasowego) + podgląd.
  --max-inline-rows=<n>       Próg dla --auto (domyślnie ${DEFAULT_INLINE_THRESHOLD}).
  --output=<plik.csv>         WYMUŚ zapis do CSV (omija context window) — zwraca ścieżkę + liczbę wierszy.
  --json                      WYMUŚ czysty JSON na stdout (niezależnie od liczby wierszy).
  --commit                    ZATWIERDŹ mutację (zapis na koncie). Bez tej flagi każda
                              akcja zapisu jest tylko symulacją — zapomnienie flagi nigdy
                              nie zmienia konta.
  --dry-run                   Wymuś symulację (nadpisuje --commit). Domyślne dla akcji zapisu,
                              więc zwykle zbędne — zostawione dla starych komend.
  --force                     Wymuś mutację mimo blokady SafetyLimits (skok budżetu > ${DEFAULT_MAX_BUDGET_CHANGE_PCT}%).
  --ad=<adId>                 ID reklamy dla update-ad-url (pojedynczo).
  --criterion=<agId~critId>   Zasób słowa kluczowego dla update-keyword-url (pojedynczo).
  --sitelink=<resource_name>  Pełny resource_name linku sitelink dla update-sitelink-url (pojedynczo).
  --input=<mapa.csv>          Plik wsadowy dla update-*-url (kolumny: id/resource_name,final_url).
  --domain=<zielonyogrod.example>     Blokada domeny: odrzuć Final URL spoza tej domeny (guardrail).

Przykłady:
  node scripts/cli.js --action=list-accessible --auto
  node scripts/cli.js --list-accounts
  node scripts/cli.js --action=get-campaigns --account="Example Client One" --days=30 --auto
  node scripts/cli.js --action=get-search-terms --customer=1234567890 --days=90 --auto --max-inline-rows=1000
  node scripts/cli.js --action=get-pmax-search-terms --customer=1234567890 --days=30 --campaign=987654321 --auto
  node scripts/cli.js --action=keyword-ideas --customer=1234567890 --keywords="buty trekkingowe,buty górskie" --auto
  node scripts/cli.js --action=keyword-ideas --customer=1234567890 --url="https://example.com/sklep" --geo=2616 --language=1030 --auto
  node scripts/cli.js --action=get-campaigns --customer=1234567890 --days=30 --json
  node scripts/cli.js --action=raw-query --account=client-one --query="SELECT campaign.name, metrics.cost_micros FROM campaign WHERE segments.date DURING LAST_30_DAYS" --json
  node scripts/cli.js --action=create-asset-group --account=zielonyogrod --campaign=987654321 --name="[Produktowa] Meble ogrodowe" --final-url=https://zielonyogrod.example/meble-ogrodowe --product-type="ogród > meble ogrodowe" --exclude-items="sku_1,sku_2" --exclude-label=wyklucz --status=ENABLED
  node scripts/cli.js --action=add-item-exclusion --account=zielonyogrod --asset-group=987654321 --item-ids="shopify_pl_1_2,shopify_pl_1_3"
  node scripts/cli.js --action=update-budget --customer=1234567890 --budget-id=111222333 --amount=150.00
  node scripts/cli.js --action=update-budget --customer=1234567890 --budget-id=111222333 --amount=150.00 --commit
  node scripts/cli.js --action=update-bidding --customer=1234567890 --campaign=987654321 --strategy=MAXIMIZE_CONVERSION_VALUE
  node scripts/cli.js --action=update-bidding --customer=1234567890 --campaign=987654321 --strategy=MAXIMIZE_CONVERSION_VALUE --target-roas=6.5 --commit

  Konwersje (wdrożenie śledzenia — Google Ads, potem GTM):
  node scripts/cli.js --action=list-conversions --account=zielonyogrod --days=30
  node scripts/cli.js --action=list-conversions --account=zielonyogrod --with-snippets
  node scripts/cli.js --action=create-conversions --account=zielonyogrod --input=konwersje.csv
  node scripts/cli.js --action=create-conversions --account=zielonyogrod --input=konwersje.csv --commit
  node scripts/cli.js --action=update-conversions --account=zielonyogrod --id=987654321 --primary=true --commit
  node scripts/cli.js --action=list-goals --account=zielonyogrod
  node scripts/cli.js --action=update-goals --account=zielonyogrod --account-goals=SUBMIT_LEAD_FORM,CONTACT --campaigns=all --level=account
`);
}

function printLocalAccounts() {
  const accounts = loadAccounts();
  if (accounts.length === 0) {
    console.log('Brak .claude/accounts.json (lub pusty). Użyj surowych 10-cyfrowych ID przez --customer.');
    return;
  }
  if (args.json) {
    console.log(JSON.stringify(accounts.map(({ _file, ...a }) => a)));
    return;
  }
  console.log(`\n👥 Konta z accounts.json (${accounts.length}):`);
  console.table(accounts.map((a) => ({
    Nazwa: a.name || a.key,
    ID: a.id,
    MCC: a.login_customer_id || '-',
    Waluta: a.currency || '-',
    Strefa: a.timezone || '-',
    Domyślne: a.default ? '✓' : '',
    Aliasy: (a.aliases || []).join(', '),
  })));
}

async function main() {
  const action = args.action;

  if (args.help || args.h) {
    printHelp();
    process.exit(0);
  }

  // --list-accounts as a standalone flag lists the local registry.
  if (args['list-accounts'] && !action) {
    printLocalAccounts();
    process.exit(0);
  }

  if (!action) {
    printHelp();
    process.exit(0);
  }

  // The registry actions exist to BUILD or REPAIR the registry, so they have to
  // survive one that `resolveAccount` refuses to read — otherwise the only tool
  // that reports a duplicate key is also the one the duplicate key crashes.
  const REGISTRY_ACTIONS = new Set(['init-accounts', 'check-accounts']);
  let target;
  try {
    target = await resolveTarget();
  } catch (e) {
    if (!REGISTRY_ACTIONS.has(action)) {
      console.error(`❌ ${e.message}`);
      process.exit(1);
    }
    target = { customerId: undefined, loginCustomerId: undefined, timezone: undefined, name: undefined };
  }
  const { customerId, loginCustomerId, timezone, name } = target;
  const days = args.days ? Number(args.days) : 30;

  // Writes are opt-in, reads are free. The read-only actions are a closed set;
  // ANYTHING else — including an action added later — counts as a mutation and
  // runs as a simulation unless `--commit` is passed. That way a forgotten flag
  // can only ever produce a dry-run, never a live change, and committing has to
  // be a deliberate act. `--dry-run` stays valid (and wins over `--commit`).
  const READ_ONLY_ACTIONS = new Set([
    'test-connection', 'list-accessible', 'list-accounts', 'get-campaigns', 'get-keywords',
    'get-search-terms', 'get-pmax-search-terms', 'keyword-ideas', 'get-budgets',
    'get-change-history', 'raw-query', 'list-conversions', 'check-accounts', 'get-bidding',
    'list-goals',
  ]);
  const isMutation = !READ_ONLY_ACTIONS.has(action);
  const dryRun = isMutation && (!args.commit || !!args['dry-run']);
  const jsonMode = !!args.json;

  // Resolve the timezone for --days date ranges. Prefer the value from
  // accounts.json; if unknown and this action computes a range, fall back to
  // fetching the account's timezone from the API (one extra query). For raw GAQL
  // without --days, Google evaluates DURING macros in the account timezone anyway.
  const dateBasedActions = new Set(['get-campaigns', 'get-keywords', 'get-search-terms', 'get-pmax-search-terms', 'get-change-history', 'list-conversions']);
  const usesDateRange = dateBasedActions.has(action) || (action === 'raw-query' && !!args.days);
  let effectiveTimezone = timezone;
  if (usesDateRange && !effectiveTimezone) {
    effectiveTimezone = await getAccountTimezone(customerId, loginCustomerId);
  }
  const readOpts = { loginCustomerId, timezone: effectiveTimezone };

  try {
    if (action === 'test-connection') {
      if (!jsonMode) console.log('\n🔍 Testowanie połączenia z Google Ads API...\n');
      const { config } = getApiClient();
      const targetId = customerId || config.default_customer_id;
      const accounts = await listAccounts(targetId, readOpts);

      if (jsonMode) {
        console.log(JSON.stringify({ success: true, accountsCount: accounts.length }));
      } else {
        console.log(`✅ Połączenie udane!`);
        console.log(`📊 Customer ID: ${targetId}${name ? ` (${name})` : ''}`);
        console.log(`👥 Kont podpiętych pod login/MCC: ${accounts.length}`);
        accounts.slice(0, 5).forEach((acc) => {
          console.log(`  • [${acc['customer_client.id']}] ${acc['customer_client.descriptive_name'] || 'Brak nazwy'} (Manager: ${acc['customer_client.manager']})`);
        });
        proposeRegistry(accounts.length);
      }
    }

    else if (action === 'list-accessible') {
      const accounts = await listAccessibleAccounts();
      emitRows(accounts, (rows) => {
        console.log(`\n👤 Wszystkie konta dostępne dla użytkownika (${rows.length}):`);
        console.table(rows.map((a) => ({
          'ID Konta': a.id,
          'Nazwa Konta': a.descriptive_name || 'Brak nazwy',
          'Typ': a.manager ? 'MCC Manager' : 'Klient Ads',
          Status: a.status,
          'Login (MCC)': a.source === 'direct' ? '— bezpośrednio —' : a.login_customer_id,
        })));
        proposeRegistry(rows.filter((a) => !a.manager).length);
      }, 'list-accessible');
    }

    else if (action === 'init-accounts') {
      // Bootstraps `.claude/accounts.json` from the accounts this login can reach.
      // Like every writing action here it SIMULATES by default; `--commit` writes.
      const file = args['accounts-file'] || registryPath();
      // Nameless accounts get the domain their ads point to — the same folder name
      // the skills give them when run without a registry.
      const rows = await uzupelnijNazwy(await listAccessibleAccounts());
      let existing = {};
      if (existsSync(file)) {
        try {
          existing = JSON.parse(readFileSync(file, 'utf8'));
        } catch (e) {
          console.error(`\n❌ Rejestr ${file} nie jest poprawnym JSON-em (${e.message}). Napraw go ręcznie.`);
          process.exit(1);
        }
      }

      const { add, skipped } = buildRegistryDraft(rows, existing);
      const entries = Object.entries(add);

      console.log(`\n🗂  Rejestr kont: ${file}`);
      console.log(`   Kont widocznych dla tego loginu: ${rows.length}`);
      console.log(`   Do dopisania: ${entries.length}   ·   pominiętych: ${skipped.length}`);

      if (entries.length) {
        console.log(`\n➕ Nowe wpisy:`);
        console.table(entries.map(([key, e]) => ({
          Klucz: key,
          Nazwa: e.name,
          ID: e.id,
          'Login (MCC)': e.login_customer_id || '— bezpośrednio —',
          Waluta: e.currency || '—',
          Strefa: e.timezone || '—',
        })));
      }

      if (skipped.length) {
        console.log(`\n⏭  Pominięte — każde wymaga decyzji człowieka albo już jest w rejestrze:`);
        for (const s of skipped) {
          console.log(`   • ${s.id}  ${s.name || '(bez nazwy)'} — ${s.reason}`);
        }
      }

      // Aliases and `default` are never generated; say so once, here, rather than
      // leaving the operator to wonder why the file looks sparse.
      console.log(`\nℹ  Generator nie nadaje aliasów ani flagi "default" — alias, którego nikt nie sprawdził,`);
      console.log(`   to ryzyko trafienia w złe konto. Dopisz je ręcznie tam, gdzie są potrzebne.`);

      if (!entries.length) {
        console.log(`\n✅ Nie ma czego dopisywać.`);
      } else if (!dryRun) {
        writeRegistry(file, add);
        console.log(`\n✅ Zapisano ${entries.length} wpisów do ${file}`);
        const problems = registryConflicts();
        if (problems.length) {
          console.log(`\n⚠  Rejestr po zapisie ma niejednoznaczności:`);
          for (const p of problems) console.log(`   • ${p}`);
        }
      } else {
        console.log(`\n🧪 SYMULACJA — nic nie zapisano. Powtórz z --commit, żeby zapisać.`);
      }
    }

    else if (action === 'check-accounts') {
      const file = findAccountsFile();
      const problems = registryConflicts();
      console.log(`\n🔎 Rejestr: ${file || '(nie znaleziono .claude/accounts.json)'}`);
      if (!problems.length) {
        console.log('✅ Bez niejednoznaczności — każdy selektor wskazuje dokładnie jedno konto.');
      } else {
        console.log(`\n⚠  Znaleziono ${problems.length}:`);
        for (const p of problems) console.log(`   • ${p}`);
        process.exitCode = 1;
      }
    }

    else if (action === 'list-accounts') {
      const accounts = await listAccounts(customerId, readOpts);
      emitRows(accounts, (rows) => {
        console.log(`\n👥 Lista kont klientów (${rows.length}):`);
        console.table(rows.map((acc) => ({
          'ID Konta': acc['customer_client.id'],
          'Nazwa Konta': acc['customer_client.descriptive_name'] || 'Brak nazwy',
          'Typ konta': acc['customer_client.manager'] ? 'MCC Manager' : 'Klient Ads',
          Status: acc['customer_client.status'],
        })));
      }, 'list-accounts');
    }

    else if (action === 'get-campaigns') {
      const campaigns = await getCampaigns(customerId, days, readOpts);
      emitRows(campaigns, (rows) => {
        console.log(`\n📊 Kampanie i statystyki (${days} dni):`);
        console.table(rows.map((c) => ({
          Nazwa: c.name,
          ID: c.id,
          Status: c.statusName,
          Typ: c.typeName,
          Budżet: c.budget.toFixed(2),
          Kliknięcia: c.clicks,
          Wyświetlenia: c.impressions,
          Koszt: c.cost.toFixed(2),
          Konwersje: c.conversions.toFixed(2),
          Wartość: c.conversion_value.toFixed(2),
          ROAS: c.roas.toFixed(2),
        })));
      }, 'get-campaigns');
    }

    else if (action === 'get-bidding') {
      const campaignId = args.campaign;
      if (!campaignId) throw new Error('get-bidding requires --campaign=<ID>');
      const info = await getCampaignBiddingInfo(customerId, campaignId, readOpts);
      if (!info) throw new Error(`get-bidding: nie znaleziono kampanii ${campaignId} na koncie ${customerId}.`);
      emitRows([info], (rows) => {
        const r = rows[0];
        console.log(`\n💰 Strategia licytacji — ${r.name} (${r.campaignId}):`);
        console.table([{
          Strategia: r.typeName,
          'tCPA': r.targetCpa === null ? 'nie ustawiony' : r.targetCpa.toFixed(2),
          'tROAS': r.targetRoas === null ? 'nie ustawiony' : r.targetRoas,
          'Portfel': r.portfolio ? 'TAK' : 'nie',
          'Kod enuma': r.typeCode ?? '–',
        }]);
        if (r.portfolio) console.log(`   ⚠ Kampania na strategii portfelowej: ${r.portfolio}`);
      }, 'get-bidding');
    }

    else if (action === 'get-keywords') {
      const keywords = await getKeywords(customerId, days, readOpts);
      emitRows(keywords, (rows) => {
        console.log(`\n🔑 Słowa kluczowe (${days} dni):`);
        console.table(rows.slice(0, 50).map((k) => ({
          Kampania: k['campaign.name'],
          Grupa: k['ad_group.name'],
          Słowo: k['ad_group_criterion.keyword.text'],
          Dopasowanie: k['ad_group_criterion.keyword.match_type'],
          QS: k['ad_group_criterion.quality_info.quality_score'] || '-',
          Koszt: (k['metrics.cost'] || 0).toFixed(2),
          Konwersje: (k['metrics.conversions'] || 0).toFixed(1),
        })));
        if (rows.length > 50) console.log(`\n  * 50 z ${rows.length}. Użyj --auto / --output / --json po całość.`);
      }, 'get-keywords');
    }

    else if (action === 'get-search-terms') {
      const minCost = args['min-cost'] ? Number(args['min-cost']) : 0;
      const searchTerms = await getSearchTerms(customerId, days, minCost, readOpts);
      emitRows(searchTerms, (rows) => {
        console.log(`\n🔎 Hasła wyszukiwania (${days} dni, min. koszt: ${minCost}):`);
        console.table(rows.slice(0, 50).map((st) => ({
          Kampania: st['campaign.name'],
          Hasło: st['search_term_view.search_term'],
          Kliknięcia: st['metrics.clicks'],
          Koszt: (st['metrics.cost'] || 0).toFixed(2),
          Konwersje: (st['metrics.conversions'] || 0).toFixed(1),
        })));
        if (rows.length > 50) console.log(`\n  * 50 z ${rows.length}. Użyj --auto / --output / --json po całość.`);
      }, 'get-search-terms');
    }

    else if (action === 'get-pmax-search-terms') {
      const searchTerms = await getPmaxSearchTerms(customerId, days, { ...readOpts, campaignId: args.campaign });
      emitRows(searchTerms, (rows) => {
        console.log(`\n🔎 Hasła wyszukiwania PMax (${days} dni):`);
        console.table(rows.slice(0, 50).map((st) => ({
          Kampania: st['campaign.name'],
          Hasło: st['campaign_search_term_view.search_term'],
          Wyświetlenia: st['metrics.impressions'],
          Kliknięcia: st['metrics.clicks'],
          Koszt: (st['metrics.cost'] || 0).toFixed(2),
          Konwersje: (st['metrics.conversions'] || 0).toFixed(1),
        })));
        if (rows.length > 50) console.log(`\n  * 50 z ${rows.length}. Użyj --auto / --output / --json po całość.`);
      }, 'get-pmax-search-terms');
    }

    else if (action === 'get-change-history') {
      if (days > 29) {
        console.error('⚠️  Google Ads API przechowuje change_event tylko 30 dni — zakres przycięty do 29 dni.');
      }
      const effDays = Math.min(days, 29);
      const changes = await getChangeHistory(customerId, effDays, { ...readOpts, user: args.user });
      emitRows(changes, (rows) => {
        console.log(`\n📋 Historia zmian (${effDays} dni${args.user ? `, user: ${args.user}` : ''}):`);
        console.table(rows.slice(0, 50).map((c) => ({
          Data: (c.datetime || '').substring(0, 16),
          Kto: c.user,
          Operacja: c.operation,
          Typ: c.resourceType,
          Kampania: (c.campaign || '').substring(0, 28),
          Szczegóły: (c.detail || '').substring(0, 50),
        })));
        if (rows.length > 50) console.log(`\n  * 50 z ${rows.length}. Użyj --auto / --output / --json po całość.`);
      }, 'get-change-history');
    }

    else if (action === 'keyword-ideas') {
      const keywords = args.keywords ? String(args.keywords).split(',').map((k) => k.trim()).filter(Boolean) : [];
      const ideas = await getKeywordIdeas(customerId, {
        loginCustomerId,
        keywords,
        url: args.url,
        geoTargetId: args.geo,
        languageId: args.language,
        network: args.network,
        pageSize: args['page-size'] ? Number(args['page-size']) : undefined,
      });
      emitRows(ideas, (rows) => {
        console.log(`\n💡 Pomysły na słowa kluczowe (Keyword Planner) — ${rows.length} wyników:`);
        console.table(rows.slice(0, 50).map((k) => ({
          Słowo: k.keyword,
          'Śr. mies. wyszukiwań': k.avg_monthly_searches,
          Konkurencja: k.competition,
          Indeks: k.competition_index,
          'Stawka min.': k.low_top_of_page_bid.toFixed(2),
          'Stawka maks.': k.high_top_of_page_bid.toFixed(2),
        })));
        if (rows.length > 50) console.log(`\n  * 50 z ${rows.length}. Użyj --auto / --output / --json po całość.`);
      }, 'keyword-ideas');
    }

    else if (action === 'get-budgets') {
      const budgets = await getBudgets(customerId, readOpts);
      emitRows(budgets, (rows) => {
        console.log(`\n💰 Aktywne Budżety:`);
        console.table(rows.map((b) => ({
          'ID Budżetu': b['campaign_budget.id'],
          Nazwa: b['campaign_budget.name'],
          'Kwota Dzienna': (b['campaign_budget.amount'] || 0).toFixed(2),
          Status: b['campaign_budget.status'],
        })));
      }, 'get-budgets');
    }

    else if (action === 'raw-query') {
      const query = args.query;
      if (!query) throw new Error('Action raw-query requires parameter --query="..."');
      const results = await runRawQuery(customerId, query, { loginCustomerId, timezone: effectiveTimezone, days: args.days ? days : undefined });
      emitRows(results, (rows) => {
        // Podgląd 10 wierszy jest dla CZŁOWIEKA w terminalu. Na potoku drukujemy
        // pełny zbiór, bo skrócona tablica JSON jest składniowo poprawna i wygląda
        // jak kompletna odpowiedź — czytający ją program (albo agent) nie ma jak
        // zauważyć, że czegoś brakuje. Linia „* 10 z N" ostrzega tylko tego, kto
        // czyta całe wyjście; potok zwykle przepuszcza samą tablicę do parsera.
        if (!process.stdout.isTTY) { console.log(JSON.stringify(rows, null, 2)); return; }
        console.log(`\n📊 Wyniki GAQL (${rows.length} wierszy):`);
        console.log(JSON.stringify(rows.slice(0, 10), null, 2));
        if (rows.length > 10) console.log(`\n  * 10 z ${rows.length}. Użyj --auto / --output / --json po całość.`);
      }, 'raw-query');
    }

    else if (action === 'update-status') {
      const campaignId = args.campaign;
      const status = args.status;
      if (!campaignId || !status) throw new Error('update-status requires --campaign=<ID> and --status=<ENABLED|PAUSED>');
      const result = await updateCampaignStatus(customerId, campaignId, status, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-ad-status' || action === 'update-ad-group-status') {
      const isAd = action === 'update-ad-status';
      const idKey = isAd ? 'adId' : 'adGroupId';
      const flag = isAd ? 'ad' : 'ad-group';
      const csvCols = isAd ? 'ad_id,status' : 'ad_group_id,status';
      let items = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        items = rows.map((r) => ({
          [idKey]: r[isAd ? 'ad_id' : 'ad_group_id'] || r.id || '',
          status: r.status || args.status || '',
        }));
      } else if (args[flag]) {
        items = String(args[flag]).split(',').map((id) => ({ [idKey]: id.trim(), status: args.status || '' }));
      }
      if (items.length === 0) {
        throw new Error(`${action} wymaga --${flag}=<ID[,ID]> --status=<ENABLED|PAUSED> albo --input=mapa.csv (kolumny: ${csvCols})`);
      }
      const result = isAd
        ? await updateAdStatus(customerId, items, dryRun, loginCustomerId)
        : await updateAdGroupStatus(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-asset-group-status') {
      let items = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        items = rows.map((r) => ({
          assetGroupId: r.asset_group_id || r.id || '',
          status: r.status || args.status || '',
        }));
      } else if (args['asset-group']) {
        items = String(args['asset-group']).split(',').map((id) => ({ assetGroupId: id.trim(), status: args.status || '' }));
      }
      if (items.length === 0) {
        throw new Error('update-asset-group-status wymaga --asset-group=<ID[,ID]> --status=<ENABLED|PAUSED> albo --input=mapa.csv (kolumny: asset_group_id,status)');
      }
      const result = await updateAssetGroupStatus(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-listing-filter') {
      if (!args['asset-group']) throw new Error('update-listing-filter wymaga --asset-group=<ID grupy plików>.');
      if (!args.to) throw new Error('update-listing-filter wymaga --to=<INCLUDED|EXCLUDED>.');
      const selector = { filterId: args['filter-id'], productType: args['product-type'] };
      if (!selector.filterId && !selector.productType) {
        throw new Error('update-listing-filter wymaga --product-type="typ produktu" albo --filter-id=<ID węzła>.');
      }
      const result = await updateListingFilter(
        customerId, args['asset-group'], selector, args.to, dryRun, loginCustomerId,
      );
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'sync-listing-types') {
      // Jeden plik może obsłużyć kilka grup plików naraz — po to, żeby przebudowa
      // kategorii w feedzie była JEDNYM przebiegiem, a nie serią ręcznych wywołań.
      const rows = args.input
        ? parseCsv(readFileSync(path.resolve(args.input), 'utf8'))
        : String(args.types || '').split(',').map((t) => t.trim()).filter(Boolean)
          .map((t) => ({ asset_group_id: args['asset-group'], product_type: t, action: args.to }));
      if (!rows.length) {
        throw new Error('sync-listing-types wymaga --input=mapa.csv (kolumny: asset_group_id,product_type,action) '
          + 'albo --asset-group=<ID> --types="typ1,typ2" --to=<INCLUDED|EXCLUDED|REMOVE>.');
      }
      // Klucz to grupa plików + podział (--under / kolumna under): jedna grupa może mieć
      // typy na kilku poziomach, a każdy poziom to osobny zestaw rodzeństwa.
      const byGroup = new Map();
      rows.forEach((r, i) => {
        const ag = String(r.asset_group_id || args['asset-group'] || '').replace(/[^0-9]/g, '');
        if (!ag) throw new Error(`Wiersz ${i + 1}: brak asset_group_id (i nie podano --asset-group).`);
        const under = String(r.under || args.under || '').trim();
        const key = `${ag}|${under}`;
        if (!byGroup.has(key)) byGroup.set(key, { ag, under, items: [] });
        byGroup.get(key).items.push({ productType: r.product_type, to: r.action || args.to });
      });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const results = [];
      for (const { ag, under, items } of byGroup.values()) {
        // Snapshot per grupa plików: każda ma własne drzewo i własną drogę powrotu.
        const snapshotPath = dryRun ? null
          : path.resolve(args.snapshot ? `${args.snapshot}-${ag}.json` : `listing-tree-${ag}-${stamp}.json`);
        results.push(await syncListingTypes(customerId, ag, items, dryRun, loginCustomerId, {
          snapshotPath, under: parseUnderSelector(under),
        }));
      }
      console.log(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
    }

    else if (action === 'add-label-exclusion') {
      if (!args['asset-group']) throw new Error('add-label-exclusion wymaga --asset-group=<ID grupy plików>.');
      if (!args['label-value']) throw new Error('add-label-exclusion wymaga --label-value="wyklucz".');
      const label = {
        index: args['label-index'] === undefined ? 0 : Number(args['label-index']),
        value: args['label-value'],
      };
      // Snapshot ma sens tylko przy realnym zapisie, ale nazwę ustalamy zawsze,
      // żeby symulacja pokazała, gdzie plik wyląduje.
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const snapshotPath = dryRun ? null
        : path.resolve(args.snapshot || `listing-tree-${String(args['asset-group']).replace(/[^0-9]/g, '')}-${stamp}.json`);
      const result = await addLabelExclusion(
        customerId, args['asset-group'], label, dryRun, loginCustomerId, { snapshotPath },
      );
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-keyword-status') {
      let items = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        items = rows.map((r) => ({
          criterion: r.criterion || r.id || r.criterion_id || '',
          status: r.status || args.status || '',
        }));
      } else if (args.criterion) {
        items = String(args.criterion).split(',').map((c) => ({ criterion: c.trim(), status: args.status || '' }));
      }
      if (items.length === 0) {
        throw new Error('update-keyword-status wymaga --criterion=<adGroupId~criterionId[,...]> --status=<ENABLED|PAUSED> albo --input=mapa.csv (kolumny: criterion,status)');
      }
      const bad = items.filter((i) => !String(i.criterion).includes('~'));
      if (bad.length) {
        throw new Error(`🛑 ${bad.length} pozycji bez formatu adGroupId~criterionId (np. 158815334092~300772940111). Samo ID kryterium nie identyfikuje słowa jednoznacznie.`);
      }
      const result = await updateKeywordStatus(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-item-exclusion' || action === 'remove-item-ids') {
      if (!args['asset-group']) throw new Error(`${action} wymaga --asset-group=<ID grupy plików>.`);
      // ID mogą przyjść z flagi albo z CSV audytu produktów, gdzie jedna komórka
      // trzyma wszystkie warianty produktu. Rozdzielamy po spacji, przecinku i "|".
      let itemIds = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        itemIds = rows.flatMap((r) => String(r.item_ids || r.item_id || '').split(/[\s,|]+/));
      } else if (args['item-ids']) {
        itemIds = String(args['item-ids']).split(/[\s,|]+/);
      }
      itemIds = itemIds.map((v) => v.trim()).filter(Boolean);
      if (!itemIds.length) {
        throw new Error(`${action} wymaga --item-ids="id1,id2" albo --input=plik.csv (kolumna item_ids).`);
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const snapshotPath = dryRun ? null
        : path.resolve(args.snapshot || `listing-tree-${String(args['asset-group']).replace(/[^0-9]/g, '')}-${stamp}.json`);
      const run = action === 'remove-item-ids' ? removeItemIds : addItemExclusion;
      const result = await run(
        customerId, args['asset-group'], itemIds, dryRun, loginCustomerId,
        { snapshotPath, under: parseUnderSelector(args.under) },
      );
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-budget') {
      const budgetId = args['budget-id'];
      const amount = args.amount;
      if (!budgetId || amount === undefined) throw new Error('update-budget requires --budget-id=<ID> and --amount=<StandardFloat>');
      const result = await updateCampaignBudget(customerId, budgetId, Number(amount), dryRun, loginCustomerId, { force: !!args.force });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'rename-campaign') {
      const campaignId = args.campaign;
      const newName = args.name;
      if (!campaignId || !newName) throw new Error('rename-campaign requires --campaign=<ID> and --name="Nowa nazwa"');
      const result = await renameCampaign(customerId, campaignId, String(newName), dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-bidding') {
      const campaignId = args.campaign;
      const strategy = String(args.strategy || '').trim().toUpperCase();
      if (!campaignId || !strategy) {
        throw new Error(`update-bidding requires --campaign=<ID> and --strategy=<${BIDDING_STRATEGIES.join('|')}>`);
      }
      // A target is optional on purpose: omitting it means "no target", which is
      // the right start for a campaign that has too little data to aim at one.
      const num = (v) => (v === undefined || v === '' ? null : Number(v));
      const spec = {
        biddingStrategy: strategy,
        targetCpa: num(args['target-cpa']),
        targetRoas: num(args['target-roas']),
        cpcBidCeiling: num(args['cpc-bid-ceiling']),
        enhancedCpc: !!args['enhanced-cpc'],
      };
      const result = await updateCampaignBidding(customerId, campaignId, spec, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-negatives' || action === 'remove-negatives') {
      // Campaign OR ad-group level. Removal is the one undoable removal — see planNegativeRemoval in safety.js.
      const target = { campaignId: args.campaign, adGroupId: args['ad-group'], sharedSetId: args['shared-list'] };
      const keywordsString = args.keywords;
      if (!keywordsString || Object.values(target).filter(Boolean).length !== 1) {
        throw new Error(`${action} requires --keywords="fraza1,fraza 2" and exactly one of --campaign=<ID> | --ad-group=<ID> | --shared-list=<ID> (add-negatives only)`);
      }
      // Match type is mandatory — choosing EXACT vs PHRASE vs BROAD must always be a conscious decision.
      const matchType = String(args['match-type'] || '').trim().toUpperCase();
      if (!['EXACT', 'PHRASE', 'BROAD'].includes(matchType)) {
        throw new Error(action === 'add-negatives'
          ? 'add-negatives requires --match-type=EXACT|PHRASE|BROAD (mandatory — choose deliberately; for search-term exclusions EXACT is usually correct)'
          : 'remove-negatives requires --match-type=EXACT|PHRASE|BROAD — only a negative with the same text AND match type is removed');
      }
      const keywords = keywordsString.split(',').map((k) => ({ text: k.trim(), matchType })).filter((k) => k.text);
      const fn = action === 'add-negatives' ? addNegativeKeywords : removeNegativeKeywords;
      const result = await fn(customerId, target, keywords, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-custom-audience') {
      if (!args.audience) throw new Error('update-custom-audience requires --audience=<customAudienceId> and --add-urls="a,b" (or --add-urls-file) and/or --remove-urls="c,d"');
      const result = await updateCustomAudienceUrls(customerId, args.audience,
        { add: urlList(args['add-urls'], args['add-urls-file']), remove: urlList(args['remove-urls']) }, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'create-custom-audience') {
      if (!args.name) throw new Error('create-custom-audience requires --name="…" and --urls="a,b" (or --urls-file) and/or --keywords="x,y"');
      const result = await createCustomAudience(customerId,
        { name: args.name, urls: urlList(args.urls, args['urls-file']), keywords: urlList(args.keywords) }, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-asset-group-audience') {
      const idList = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const customAudienceIds = idList(args['custom-audience']);
      const userListIds = idList(args['user-list']);
      if (!args['asset-group'] || (customAudienceIds.length === 0 && userListIds.length === 0)) {
        throw new Error('add-asset-group-audience requires --asset-group=<ID> and --custom-audience=<ID[,ID]> and/or --user-list=<ID[,ID]>');
      }
      const result = await addAudienceSegmentsToAssetGroup(customerId, args['asset-group'], { customAudienceIds, userListIds }, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-ad-group-audience') {
      const idList = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const addUserListIds = idList(args['add-user-list']);
      const removeUserListIds = idList(args['remove-user-list']);
      const allAges = !!args['all-ages'];
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!args['ad-group'] || (addUserListIds.length === 0 && removeUserListIds.length === 0 && !allAges && !name)) {
        throw new Error('update-ad-group-audience requires --ad-group=<ID> and --add-user-list=<ID[,ID]>, --remove-user-list=<ID[,ID]>, --all-ages and/or --name="<name>"');
      }
      const result = await updateAdGroupAudienceSegments(customerId, args['ad-group'], { addUserListIds, removeUserListIds, allAges, name }, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-languages') {
      const idList = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const campaignIds = idList(args.campaign);
      const languages = idList(args.languages);
      if (campaignIds.length === 0 || languages.length === 0) {
        throw new Error('add-languages requires --campaign=<ID[,ID]> and --languages=<code|ID[,…]> (e.g. ru,uk)');
      }
      const result = await addCampaignLanguages(customerId, campaignIds, languages, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'set-ad-schedule') {
      const campaignIds = String(args.campaign ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (campaignIds.length === 0 || !args.schedule || args.schedule === true) {
        throw new Error('set-ad-schedule requires --campaign=<ID[,ID]> and --schedule="MON-FRI 00:00-24:00" (or "always")');
      }
      const result = await setCampaignAdSchedule(customerId, campaignIds, String(args.schedule), dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-asset-automation') {
      const list = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const campaignIds = list(args.campaign);
      if (campaignIds.length === 0 || (!args.on && !args.off)) {
        throw new Error('update-asset-automation requires --campaign=<ID[,ID]> and --off=<…> and/or --on=<…> (e.g. --off=url-expansion,text)');
      }
      const result = await updateAssetAutomation(customerId, campaignIds, { on: list(args.on), off: list(args.off) }, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-ai-max') {
      const list = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const lower = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : undefined);
      const result = await updateAiMax(customerId, {
        campaignIds: list(args.campaign),
        adGroupIds: list(args['ad-group']),
        aiMax: lower(args['ai-max']),
        searchTermMatching: lower(args['search-term-matching']),
      }, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-negative-placements') {
      const domainsString = args.domains;
      if (!domainsString) throw new Error('add-negative-placements requires --domains="domena1.com,domena2.pl"');
      const domains = domainsString.split(',').map((d) => d.trim()).filter(Boolean);
      const result = await addAccountNegativePlacements(customerId, domains, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-negative-youtube-channels') {
      const channelsString = args.channels;
      if (!channelsString) throw new Error('add-negative-youtube-channels requires --channels="UCxxx,UCyyy" (channel ids or full channel URLs)');
      const channels = channelsString.split(',').map((c) => c.trim()).filter(Boolean);
      const result = await addAccountNegativeYouTubeChannels(customerId, channels, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-negative-mobile-apps') {
      const apps = String(args.apps || '').split(',').map((a) => a.trim()).filter(Boolean);
      if (!apps.length) throw new Error('add-negative-mobile-apps requires --apps="2-com.example.app,1-123456789"');
      const result = await addAccountNegativeMobileApps(customerId, apps, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-ad-url' || action === 'update-keyword-url') {
      const entity = action === 'update-ad-url' ? 'ad' : 'keyword';
      const items = loadFinalUrlItems(entity, customerId);
      const result = await updateFinalUrls(customerId, entity, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'clear-keyword-url') {
      // Batch-only: clearing overrides one at a time is rarely useful.
      if (!args.input) throw new Error('clear-keyword-url wymaga --input=mapa.csv (kolumna: id lub resource_name słowa kluczowego)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => {
        const id = r.id || r.resource_name || r.criterion;
        if (!id) throw new Error(`Wiersz ${i + 2}: brak kolumny id/resource_name.`);
        const resourceName = buildFinalUrlResourceName(customerId, 'keyword', id);
        return { resourceName, label: r.label || r.grupa || id };
      });
      const result = await clearKeywordFinalUrls(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-sitelink-url') {
      const items = loadSitelinkItems();
      const result = await swapSitelinkFinalUrls(customerId, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-sitelinks') {
      // Batch-only: creating a sitelink set one flag at a time is error-prone.
      if (!args.input) throw new Error('add-sitelinks wymaga --input=mapa.csv (kolumny: level=customer|campaign|ad_group,campaign_id,ad_group_name|ad_group_id,link_text,description1,description2,final_url)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        level: r.level,
        campaignId: r.campaign_id || r.campaign,
        adGroupId: r.ad_group_id || '',
        adGroupName: r.ad_group_name || r.ad_group || '',
        linkText: r.link_text,
        description1: r.description1 || r.desc1 || '',
        description2: r.description2 || r.desc2 || '',
        finalUrl: r.final_url || r.url,
        label: r.label || `${r.link_text} (wiersz ${i + 2})`,
      }));
      const result = await addSitelinks(customerId, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'pause-sitelinks') {
      let names = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        names = rows.map((r) => r.link_resource_name || r.resource_name || r.id).filter(Boolean);
      } else if (args.links) {
        names = String(args.links).split(',').map((s) => s.trim()).filter(Boolean);
      }
      if (names.length === 0) throw new Error('pause-sitelinks wymaga --input=mapa.csv (kolumna: link_resource_name) albo --links="rn1,rn2"');
      const result = await pauseSitelinkLinks(customerId, names, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'create-campaigns') {
      // Batch-only, like every other build-out action: a campaign typed one flag
      // at a time is a campaign nobody reviewed, and under the no-delete policy a
      // wrong one can only be paused.
      if (!args.input) throw new Error('create-campaigns wymaga --input=mapa.csv (kolumny: campaign_name,budget_amount[,status,bidding_strategy,cpc_bid_ceiling,target_cpa,target_roas,geo_targets,languages,...])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        name: r.campaign_name || r.campaign || r.name,
        budgetName: r.budget_name || '',
        budgetAmount: r.budget_amount || r.budget || '',
        status: r.status || 'PAUSED',
        biddingStrategy: r.bidding_strategy || r.strategy || 'MAXIMIZE_CLICKS',
        cpcBidCeiling: r.cpc_bid_ceiling || '',
        targetCpa: r.target_cpa || '',
        targetRoas: r.target_roas || '',
        enhancedCpc: r.enhanced_cpc || '',
        geoTargets: r.geo_targets || r.geo || '',
        excludedGeoTargets: r.excluded_geo_targets || '',
        languages: r.languages || r.language || '',
        geoTargetType: r.geo_target_type || 'PRESENCE',
        euPoliticalAdvertising: r.eu_political_advertising || 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
        searchPartners: r.search_partners || '',
        contentNetwork: r.content_network || '',
        startDate: r.start_date || '',
        endDate: r.end_date || '',
        label: `${r.campaign_name || r.campaign || r.name} (wiersz ${i + 2})`,
      }));
      const result = await createSearchCampaigns(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'create-pmax') {
      // Batch-only, like create-campaigns: a campaign typed one flag at a time is a
      // campaign nobody reviewed, and under the no-delete policy a wrong one can
      // only be paused.
      if (!args.input) throw new Error('create-pmax wymaga --input=mapa.csv (kolumny: campaign_name,budget_amount,merchant_id,final_url[,target_roas,product_types,product_type_level,asset_group_name,...])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        name: r.campaign_name || r.campaign || r.name,
        budgetName: r.budget_name || '',
        budgetAmount: r.budget_amount || r.budget || '',
        merchantId: r.merchant_id || '',
        feedLabel: r.feed_label || '',
        finalUrl: r.final_url || '',
        targetRoas: r.target_roas || '',
        productTypes: r.product_types || r.product_type || '',
        productTypeLevel: r.product_type_level || '',
        assetGroupName: r.asset_group_name || '',
        status: r.status || 'PAUSED',
        geoTargets: r.geo_targets || r.geo || '',
        languages: r.languages || r.language || '',
        geoTargetType: r.geo_target_type || 'PRESENCE',
        euPoliticalAdvertising: r.eu_political_advertising || 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
        startDate: r.start_date || '',
        endDate: r.end_date || '',
        label: `${r.campaign_name || r.campaign || r.name} (wiersz ${i + 2})`,
      }));
      const result = await createPmaxCampaigns(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'create-asset-group') {
      // Listy ID z flagi albo z pliku (gdy wartość jest ścieżką istniejącego pliku):
      // przy setkach produktów plik jest jedyną wygodną drogą.
      const idList = (v) => {
        if (v === undefined || v === true) return [];
        const raw = existsSync(path.resolve(String(v))) ? readFileSync(path.resolve(String(v)), 'utf8') : String(v);
        return raw.split(/[\s,|]+/).map((x) => x.trim()).filter(Boolean);
      };
      const result = await createAssetGroup(customerId, {
        campaignId: args.campaign,
        name: args.name,
        finalUrl: args['final-url'],
        status: args.status || 'PAUSED',
        productTypePath: args['product-type'] || '',
        includeItems: idList(args['include-items']),
        excludeItems: idList(args['exclude-items']),
        excludeLabel: args['exclude-label'] || '',
        labelIndex: args['label-index'],
      }, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'create-ad-groups') {
      // Batch-only: building a group set one flag at a time invites typos in names
      // that then have to be un-made by hand (no-delete policy).
      if (!args.input) throw new Error('create-ad-groups wymaga --input=mapa.csv (kolumny: campaign_id,ad_group_name[,status,cpc_bid])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        campaignId: r.campaign_id || r.campaign,
        name: r.ad_group_name || r.ad_group || r.name,
        status: r.status || 'ENABLED',
        cpcBid: r.cpc_bid,
        label: `${r.ad_group_name || r.ad_group || r.name} (wiersz ${i + 2})`,
      }));
      const result = await createAdGroups(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-keywords') {
      if (!args.input) throw new Error('add-keywords wymaga --input=mapa.csv (kolumny: [ad_group_id|campaign_id+ad_group_name],keyword,match_type[,final_url])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        adGroupId: r.ad_group_id || '',
        campaignId: r.campaign_id || r.campaign || '',
        adGroupName: r.ad_group_name || r.ad_group || '',
        text: r.keyword || r.text,
        matchType: r.match_type || r.matchtype || args['match-type'] || '',
        finalUrl: r.final_url || '',
        label: `${r.keyword || r.text} (wiersz ${i + 2})`,
      }));
      const result = await addKeywords(customerId, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-callouts') {
      if (!args.input) throw new Error('add-callouts wymaga --input=mapa.csv (kolumny: level,campaign_id,ad_group_name|ad_group_id,text)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        level: r.level,
        campaignId: r.campaign_id || r.campaign || '',
        adGroupId: r.ad_group_id || '',
        adGroupName: r.ad_group_name || r.ad_group || '',
        text: r.text || r.callout_text,
        startDate: r.start_date || '',
        endDate: r.end_date || '',
        label: `${r.text || r.callout_text} (wiersz ${i + 2})`,
      }));
      const result = await addCallouts(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-campaign-headlines') {
      if (!args.input) throw new Error('add-campaign-headlines wymaga --input=mapa.csv (kolumny: campaign_id,text[,field_type=HEADLINE|DESCRIPTION])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        campaignId: r.campaign_id || r.campaign || '',
        fieldType: r.field_type || 'HEADLINE',
        text: r.text,
        label: `${r.text} (wiersz ${i + 2})`,
      }));
      const result = await addCampaignTextAssets(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'pause-callouts') {
      let names = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        names = rows.map((r) => r.link_resource_name || r.resource_name || r.id).filter(Boolean);
      } else if (args.links) {
        names = String(args.links).split(',').map((s) => s.trim()).filter(Boolean);
      }
      if (names.length === 0) throw new Error('pause-callouts wymaga --input=mapa.csv (kolumna link_resource_name) albo --links="rn1,rn2"');
      const result = await pauseCallouts(customerId, names, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'pause-assets' || action === 'enable-assets') {
      let names = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        names = rows.map((r) => r.link_resource_name || r.resource_name || r.id).filter(Boolean);
      } else if (args.links) {
        names = String(args.links).split(',').map((s) => s.trim()).filter(Boolean);
      }
      if (names.length === 0) throw new Error(`${action} wymaga --input=mapa.csv (kolumna link_resource_name) albo --links="rn1,rn2"`);
      const status = action === 'pause-assets' ? 'PAUSED' : 'ENABLED';
      const result = await setAssetLinkStatus(customerId, names, status, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'link-assets') {
      if (!args.input) throw new Error('link-assets wymaga --input=mapa.csv (kolumny: level,campaign_id|ad_group_id|ad_group_name,asset_id,field_type)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        level: r.level,
        campaignId: r.campaign_id || r.campaign || '',
        adGroupId: r.ad_group_id || '',
        adGroupName: r.ad_group_name || r.ad_group || '',
        assetId: r.asset_id || r.asset || '',
        fieldType: r.field_type || '',
        label: `${r.field_type} ${r.asset_id} (wiersz ${i + 2})`,
      }));
      const result = await linkAssets(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-structured-snippets') {
      if (!args.input) throw new Error('add-structured-snippets wymaga --input=mapa.csv (kolumny: level,campaign_id,ad_group_name|ad_group_id,header,value1..10)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => {
        // Values arrive either as value1..value10 columns or one `values` cell
        // separated by "|" — a CSV cell cannot hold commas without quoting, and
        // the pipe form is what a person actually types by hand.
        const numbered = Array.from({ length: 10 }, (_, k) => r[`value${k + 1}`]).filter((v) => v && v.trim());
        const packed = String(r.values ?? '').split('|').map((s) => s.trim()).filter(Boolean);
        return {
          level: r.level,
          campaignId: r.campaign_id || r.campaign || '',
          adGroupId: r.ad_group_id || '',
          adGroupName: r.ad_group_name || r.ad_group || '',
          header: r.header,
          values: numbered.length ? numbered : packed,
          label: `${r.header} (wiersz ${i + 2})`,
        };
      });
      const result = await addStructuredSnippets(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-call-assets') {
      if (!args.input) throw new Error('add-call-assets wymaga --input=mapa.csv (kolumny: level,campaign_id,country_code,phone_number[,call_conversion_reporting_state,call_conversion_action,schedule])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        level: r.level,
        campaignId: r.campaign_id || r.campaign || '',
        adGroupId: r.ad_group_id || '',
        adGroupName: r.ad_group_name || r.ad_group || '',
        countryCode: r.country_code || r.country,
        phoneNumber: r.phone_number || r.phone,
        reportingState: r.call_conversion_reporting_state || r.reporting,
        conversionAction: r.call_conversion_action || r.conversion_action_id,
        schedule: r.schedule,
        label: `${r.phone_number || r.phone} (wiersz ${i + 2})`,
      }));
      const result = await addCallAssets(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-price-assets') {
      if (!args.input) throw new Error('add-price-assets wymaga --input=mapa.csv (kolumny: group,level,campaign_id,price_type,price_qualifier,language,unit,currency,header,description,price,final_url)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      // One CSV row = one offering; rows sharing `group` become one price
      // extension. Without a `group` column every row for the same parent+type
      // is folded into a single extension, which is what a plain file means.
      const byGroup = new Map();
      rows.forEach((r, i) => {
        const key = r.group || `${r.level}|${r.campaign_id || ''}|${r.ad_group_id || r.ad_group_name || ''}|${r.price_type || 'PRODUCT_TIERS'}`;
        if (!byGroup.has(key)) {
          byGroup.set(key, {
            level: r.level,
            campaignId: r.campaign_id || r.campaign || '',
            adGroupId: r.ad_group_id || '',
            adGroupName: r.ad_group_name || r.ad_group || '',
            priceType: r.price_type || '',
            priceQualifier: r.price_qualifier || '',
            language: r.language || '',
            unit: r.unit || '',
            currency: r.currency || '',
            offerings: [],
            label: `cennik "${key}" (od wiersza ${i + 2})`,
          });
        }
        byGroup.get(key).offerings.push({
          header: r.header,
          description: r.description,
          price: r.price,
          currency: r.currency || '',
          unit: r.unit || '',
          finalUrl: r.final_url || r.url,
        });
      });
      const result = await addPriceAssets(customerId, [...byGroup.values()], dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-promotion-assets') {
      if (!args.input) throw new Error('add-promotion-assets wymaga --input=mapa.csv (kolumny: level,campaign_id|ad_group_id|ad_group_name,promotion_target,percent_off|money_amount_off,currency,orders_over_amount|promotion_code,discount_modifier,occasion,language,final_url,start_date,end_date)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        level: r.level,
        campaignId: r.campaign_id || r.campaign || '',
        adGroupId: r.ad_group_id || '',
        adGroupName: r.ad_group_name || r.ad_group || '',
        promotionTarget: r.promotion_target || r.target,
        percentOff: r.percent_off,
        moneyAmountOff: r.money_amount_off,
        currency: r.currency,
        ordersOverAmount: r.orders_over_amount,
        promotionCode: r.promotion_code,
        discountModifier: r.discount_modifier,
        occasion: r.occasion,
        language: r.language,
        finalUrl: r.final_url || r.url,
        startDate: r.start_date,
        endDate: r.end_date,
        label: `${r.promotion_target || r.target || 'promocja'} (wiersz ${i + 2})`,
      }));
      const result = await addPromotionAssets(customerId, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-promotion-assets') {
      if (!args.assets || !args['promotion-code']) throw new Error('update-promotion-assets wymaga --assets="ID1,ID2" i --promotion-code=NOWYKOD');
      const ids = String(args.assets).split(',').map((s) => s.trim()).filter(Boolean);
      const result = await updatePromotionCode(customerId, ids, args['promotion-code'], dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-ads') {
      if (!args.input) throw new Error('add-ads wymaga --input=mapa.csv (kolumny: [ad_group_id|campaign_id+ad_group_name],final_url,headline1..15,description1..4)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => {
        const pick = (prefix, n) => Array.from({ length: n }, (_, k) => r[`${prefix}${k + 1}`]).filter((v) => v && v.trim());
        return {
          adGroupId: r.ad_group_id || '',
          campaignId: r.campaign_id || r.campaign || '',
          adGroupName: r.ad_group_name || r.ad_group || '',
          headlines: pick('headline', 15),
          descriptions: pick('description', 4),
          finalUrl: r.final_url || r.url,
          path1: r.path1 || '',
          path2: r.path2 || '',
          finalUrlSuffix: r.final_url_suffix || '',
          label: `${r.ad_group_name || r.ad_group_id} (wiersz ${i + 2})`,
        };
      });
      const result = await addAds(customerId, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-ad-assets') {
      if (!args.input) throw new Error('update-ad-assets wymaga --input=mapa.csv (kolumny: [ad_id|ad_group_id|campaign_id+ad_group_name],headline1..15,description1..4)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => {
        const pick = (prefix, n) => Array.from({ length: n }, (_, k) => r[`${prefix}${k + 1}`]).filter((v) => v && v.trim());
        return {
          adId: r.ad_id || '',
          adGroupId: r.ad_group_id || '',
          campaignId: r.campaign_id || r.campaign || '',
          adGroupName: r.ad_group_name || r.ad_group || '',
          headlines: pick('headline', 15),
          descriptions: pick('description', 4),
          path1: r.path1 || '',
          path2: r.path2 || '',
          label: `${r.ad_group_name || r.ad_id} (wiersz ${i + 2})`,
        };
      });
      const result = await updateAdAssets(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-youtube-assets') {
      if (!args.input) throw new Error('add-youtube-assets wymaga --input=mapa.csv (kolumny: video[,name])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        video: r.video || r.video_id || r.url || r.youtube_video_id,
        name: r.name || '',
        label: `${r.video || r.video_id || r.url || ''} (wiersz ${i + 2})`,
      }));
      const result = await addYoutubeAssets(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'create-demand-gen-ad-groups') {
      if (!args.input) throw new Error('create-demand-gen-ad-groups wymaga --input=mapa.csv (kolumny: campaign_id,ad_group_name[,status][,channel_strategy|channels])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        campaignId: r.campaign_id || r.campaign,
        name: r.ad_group_name || r.ad_group || r.name,
        status: r.status || 'ENABLED',
        strategy: r.channel_strategy || '',
        // "shorts|in_feed" or "shorts,in_feed" — both read naturally in a CSV cell.
        channels: String(r.channels || '').split(/[|;,]/).map((c) => c.trim()).filter(Boolean),
        label: `${r.ad_group_name || r.ad_group || r.name} (wiersz ${i + 2})`,
      }));
      const result = await createDemandGenAdGroups(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-demand-gen-channels') {
      // "a|b" or "a,b" — same cell format as create-demand-gen-ad-groups.
      const splitChannels = (v) => String(v || '').split(/[|;,]/).map((c) => c.trim()).filter(Boolean);
      let items = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
        items = rows.map((r, i) => ({
          adGroupId: r.ad_group_id || r.ad_group || r.id,
          strategy: r.channel_strategy || '',
          channels: splitChannels(r.channels),
          label: `grupa ${r.ad_group_id || r.ad_group || r.id} (wiersz ${i + 2})`,
        }));
      } else if (args['ad-group']) {
        // A comma separates ad groups here, so channels take "|" only.
        const channels = String(args.channels || '').split('|').map((c) => c.trim()).filter(Boolean);
        items = String(args['ad-group']).split(',').map((id) => ({ adGroupId: id.trim(), strategy: args['channel-strategy'] || '', channels }));
      }
      if (items.length === 0) {
        throw new Error('update-demand-gen-channels wymaga --ad-group=<ID[,ID]> z --channels="kanał|kanał" albo --channel-strategy=<...>, albo --input=mapa.csv (kolumny: ad_group_id,channel_strategy|channels)');
      }
      const result = await updateDemandGenChannels(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'copy-ad-group-targeting') {
      if (!args.input) throw new Error('copy-ad-group-targeting wymaga --input=mapa.csv (kolumny: source_ad_group_id,target_ad_group_id)');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        sourceAdGroupId: r.source_ad_group_id || r.source,
        targetAdGroupId: r.target_ad_group_id || r.target,
        label: `${r.source_ad_group_id || r.source} → ${r.target_ad_group_id || r.target} (wiersz ${i + 2})`,
      }));
      const result = await copyAdGroupTargeting(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-demand-gen-ads') {
      if (!args.input) throw new Error('add-demand-gen-ads wymaga --input=mapa.csv (kolumny: ad_group_id,final_url,video,logo_asset_id,business_name,headline1..5,long_headline1..5,description1..5[,cta,status,name])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const pick = (r, prefix, n) => Array.from({ length: n }, (_, k) => r[`${prefix}${k + 1}`]).filter((v) => v !== undefined && String(v).trim() !== '');
      const items = rows.map((r, i) => ({
        adGroupId: r.ad_group_id,
        finalUrl: r.final_url,
        video: r.video || r.video_id || r.url,
        logoAssetId: r.logo_asset_id,
        businessName: r.business_name,
        headlines: pick(r, 'headline', 5),
        longHeadlines: pick(r, 'long_headline', 5),
        descriptions: pick(r, 'description', 5),
        cta: r.cta || '',
        status: r.status || 'ENABLED',
        name: r.name || '',
        label: `grupa ${r.ad_group_id} (wiersz ${i + 2})`,
      }));
      const result = await addDemandGenAds(customerId, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-demand-gen-product-ads') {
      if (!args.input) throw new Error('add-demand-gen-product-ads wymaga --input=mapa.csv (kolumny: ad_group_id,final_url,headline,description,logo_asset_id,business_name[,cta,breadcrumb1,breadcrumb2,status,name])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        adGroupId: r.ad_group_id,
        finalUrl: r.final_url,
        headline: r.headline || r.headline1 || '',
        description: r.description || r.description1 || '',
        logoAssetId: r.logo_asset_id,
        businessName: r.business_name,
        cta: r.cta || '',
        breadcrumb1: r.breadcrumb1 || '',
        breadcrumb2: r.breadcrumb2 || '',
        status: r.status || 'ENABLED',
        name: r.name || '',
        label: `grupa ${r.ad_group_id} (wiersz ${i + 2})`,
      }));
      const result = await addDemandGenProductAds(customerId, items, dryRun, loginCustomerId, { domain: args.domain });
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'list-conversions') {
      // The inventory you read BEFORE deploying anything, and the source of the
      // two values GTM needs afterwards (AW-… + label).
      const [tracking, actions] = await Promise.all([
        getConversionTrackingSetting(customerId, readOpts).catch(() => null),
        getConversionActions(customerId, { loginCustomerId, withSnippets: !!args['with-snippets'], all: !!args.all }),
      ]);

      // Activity is best-effort: a brand-new account has no history to report and
      // that must not fail the listing.
      let rows = actions;
      if (args.days) {
        try {
          const activity = await getConversionActionActivity(customerId, days, readOpts);
          rows = actions.map((a) => {
            const m = activity.get(a.id) || { conversions: 0, value: 0, lastConversionDate: null };
            return { ...a, conversions: Number(m.conversions.toFixed(2)), conversionValue: Number(m.value.toFixed(2)), lastConversionDate: m.lastConversionDate };
          });
        } catch (e) {
          rows = actions.map((a) => ({ ...a, conversions: null, conversionValue: null, lastConversionDate: null }));
          if (!jsonMode) console.error(`⚠️  Nie udało się pobrać aktywności konwersji: ${e.message}`);
        }
      }

      if (jsonMode) {
        console.log(JSON.stringify({ tracking, actions: rows }));
      } else if (args.output) {
        writeCsvSummary(rows.map(({ eventSnippet, globalSiteTag, ...r }) => r), args.output, action);
      } else {
        if (tracking) {
          console.log(`\n🎯 Śledzenie konwersji — ${tracking.accountName || customerId}`);
          console.log(`   ID konwersji do GTM: ${tracking.gtmConversionId || '— (konto nie ma jeszcze śledzenia konwersji)'}`);
          console.log(`   Zarządzanie: ${tracking.managedBy}${tracking.crossAccountConversionTrackingId ? ' (ID z konta managera — w GTM użyj właśnie tego)' : ''}`);
          console.log(`   Dane klienta zaakceptowane: ${tracking.acceptedCustomerDataTerms ? 'tak' : 'nie'} | Konwersje rozszerzone dla leadów: ${tracking.enhancedConversionsForLeads ? 'włączone' : 'wyłączone'}`);
        }
        console.log(`\n📋 Konwersje w koncie (${rows.length}):`);
        console.table(rows.map((a) => ({
          ID: a.id,
          Nazwa: a.name,
          Typ: a.type,
          Kategoria: a.category,
          Status: a.status,
          Główna: a.primaryForGoal ? '✓' : '',
          Zliczanie: a.countingType,
          Wartość: a.alwaysUseDefaultValue ? `${a.defaultValue ?? 0} ${a.currency || ''} (zawsze)` : (a.defaultValue ? `${a.defaultValue} ${a.currency || ''} (dom.)` : '—'),
          'Okno klik.': a.clickLookbackDays ?? '—',
          'AW / etykieta': a.conversionId ? `${a.conversionId} / ${a.label || '—'}` : '—',
          ...(args.days ? { [`Konw. ${days}d`]: a.conversions ?? '—', Ostatnia: a.lastConversionDate || '—' } : {}),
        })));
        if (args['with-snippets']) {
          for (const a of rows.filter((x) => x.eventSnippet)) {
            console.log(`\n--- ${a.name} (${a.conversionId || '?'} / ${a.label || '?'}) ---\n${a.eventSnippet}`);
          }
        }
      }
    }

    else if (action === 'create-conversions') {
      // Batch-only on purpose: a conversion action created by a typo cannot be
      // deleted by this connector (no-delete policy), only hidden.
      if (!args.input) throw new Error('create-conversions wymaga --input=konwersje.csv (kolumny: name,type,category[,primary_for_goal,counting_type,default_value,currency,always_use_default_value,click_lookback_days,view_lookback_days,attribution_model,status,call_duration_seconds])');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        name: r.name || r.nazwa,
        type: r.type || r.typ || 'WEBPAGE',
        category: r.category || r.kategoria,
        status: r.status,
        primaryForGoal: r.primary_for_goal ?? r.primary ?? r.glowna,
        countingType: r.counting_type || r.counting,
        defaultValue: r.default_value ?? r.value ?? r.wartosc,
        currency: r.currency || r.waluta,
        alwaysUseDefaultValue: r.always_use_default_value ?? r.always_use_value,
        clickLookbackDays: r.click_lookback_days ?? r.click_lookback,
        viewLookbackDays: r.view_lookback_days ?? r.view_lookback,
        attributionModel: r.attribution_model || r.attribution,
        callDurationSeconds: r.call_duration_seconds,
        label: `${r.name || r.nazwa} (wiersz ${i + 2})`,
      }));
      const result = await createConversionActions(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'update-conversions') {
      // Single-item flags are allowed here (unlike create): promoting one action
      // to primary after its tag is verified is the everyday case.
      let items = [];
      if (args.input) {
        const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
        if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
        items = rows.map((r, i) => ({
          id: r.id || r.conversion_action_id,
          resourceName: r.resource_name,
          name: r.name,
          // Passed through only so the mutator can say "type is immutable" instead
          // of the misleading "this row changes nothing".
          type: r.type,
          category: r.category,
          status: r.status,
          primaryForGoal: r.primary_for_goal ?? r.primary,
          countingType: r.counting_type || r.counting,
          defaultValue: r.default_value ?? r.value,
          currency: r.currency,
          alwaysUseDefaultValue: r.always_use_default_value,
          clickLookbackDays: r.click_lookback_days ?? r.click_lookback,
          viewLookbackDays: r.view_lookback_days ?? r.view_lookback,
          attributionModel: r.attribution_model || r.attribution,
          label: `${r.name || r.id} (wiersz ${i + 2})`,
        }));
      } else if (args.id) {
        items = [{
          id: args.id,
          name: args.name,
          type: args.type,
          category: args.category,
          status: args.status,
          primaryForGoal: args.primary,
          countingType: args.counting,
          defaultValue: args.value,
          currency: args.currency,
          alwaysUseDefaultValue: args['always-use-value'],
          clickLookbackDays: args['click-lookback'],
          viewLookbackDays: args['view-lookback'],
          attributionModel: args.attribution,
          label: `konwersja ${args.id}`,
        }];
      }
      if (items.length === 0) throw new Error('update-conversions wymaga --input=zmiany.csv (kolumna id + zmieniane pola) albo --id=123 z flagami (np. --primary=true, --status=HIDDEN, --value=150 --currency=PLN)');
      const result = await updateConversionActions(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'list-goals') {
      const goals = await getConversionGoals(customerId, { loginCustomerId });
      if (jsonMode) {
        console.log(JSON.stringify(goals));
      } else {
        const acc = goals.account.filter((g) => g.biddable).map((g) => g.goal);
        console.log(`\n🎯 Cele konta (licytowane): ${acc.length ? acc.join(', ') : '— brak'}`);
        console.log(`   Pozostałe cele konta: ${goals.account.filter((g) => !g.biddable).map((g) => g.goal).join(', ') || '—'}`);
        console.log('\n📋 Kampanie — poziom celów i na co realnie licytują:');
        console.table(goals.campaigns.map((c) => ({
          ID: c.id, Kampania: c.name, Status: c.status, Strategia: c.biddingStrategyType,
          Poziom: c.level === 'CUSTOMER' ? 'konto' : c.level === 'CAMPAIGN' ? 'kampania' : c.level,
          ...(c.experimentType !== 'BASE' && { Eksperyment: c.experimentType }),
          'Cele efektywne': c.effectiveGoals.join(', ') || '— brak',
        })));
      }
    }

    else if (action === 'update-goals') {
      const list = (v) => String(v ?? '').split(/[,|;]/).map((x) => x.trim()).filter(Boolean);
      const spec = {
        ...(args['account-goals'] !== undefined && { accountGoals: list(args['account-goals']) }),
        ...(args.campaigns !== undefined && { campaigns: String(args.campaigns).trim().toLowerCase() === 'all' ? 'all' : list(args.campaigns) }),
        level: args.level,
      };
      const result = await updateConversionGoals(customerId, spec, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else if (action === 'add-listing-groups') {
      if (!args.input) throw new Error('add-listing-groups wymaga --input=mapa.csv (kolumny: ad_group_id,product_item_ids) — ID rozdziel | ; lub przecinkiem, albo daj jeden wiersz na produkt');
      const rows = parseCsv(readFileSync(path.resolve(args.input), 'utf8'));
      if (rows.length === 0) throw new Error(`Plik --input jest pusty lub bez wierszy danych: ${args.input}`);
      const items = rows.map((r, i) => ({
        adGroupId: r.ad_group_id,
        itemIds: String(r.product_item_ids || r.product_item_id || r.item_id || '')
          .split(/[|;,]/).map((v) => v.trim()).filter(Boolean),
        label: `grupa ${r.ad_group_id} (wiersz ${i + 2})`,
      }));
      const result = await addListingGroups(customerId, items, dryRun, loginCustomerId);
      console.log(JSON.stringify(result, null, 2));
    }

    else {
      console.error(`❌ Nieznana akcja: ${action}`);
      printHelp();
      process.exit(1);
    }

    // Make the simulation impossible to mistake for a completed change. Registry
    // actions touch no account and print their own simulation notice.
    if (isMutation && dryRun && !REGISTRY_ACTIONS.has(action)) {
      console.log(`\n🔒 SYMULACJA — nic nie zapisano na koncie ${name || customerId}.`);
      console.log(`   Aby zatwierdzić, powtórz tę samą komendę z flagą --commit (bez --dry-run).`);
    }
  } catch (error) {
    if (jsonMode) {
      // `code` (e.g. INVALID_GRANT from google-auth) lets a calling agent or script tell an expired login from other errors.
      console.error(JSON.stringify(typeof error.code === 'string' ? { error: error.message, code: error.code } : { error: error.message }));
    } else {
      console.error(`\n❌ Błąd:\n${error.message}`);
    }
    process.exit(1);
  }
}

main();
