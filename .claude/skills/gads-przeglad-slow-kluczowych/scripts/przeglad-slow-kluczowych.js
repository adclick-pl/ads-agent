#!/usr/bin/env node

/**
 * przeglad-slow-kluczowych.js — Audyt słów kluczowych DODANYCH DO KONTA Google Ads.
 *
 * Obiektem analizy jest słowo kluczowe wpisane do konta, nie hasło, które je wywołało.
 * Założenie: skoro ktoś dodał słowo kluczowe, jest ono zgodne z ofertą — dlatego skrypt
 * NIE ocenia dopasowania tematycznego i nie korzysta z modelu językowego. Ocenia
 * wyłącznie liczby: co przepala, gdzie jest sygnał do wstrzymania, gdzie do sprawdzenia.
 *
 * Słowa kluczowe istnieją tylko w kampaniach Search (i Display z kierowaniem na hasła);
 * PMax, Shopping i DSA nie mają czego audytować.
 *
 * Skrypt niczego nie zmienia na koncie — tylko czyta. Wstrzymania wykonuje osobno
 * konektor `gads-connector` (`--action=update-keyword-status`), po potwierdzeniu.
 *
 * Użycie:
 *   node przeglad-slow-kluczowych.js --account={alias|ID} [--out=<folder>] [--open]
 *   node przeglad-slow-kluczowych.js --all [--konta-json=<plik>] [--out=<plik.html>] [--open]
 *
 * Opcje:
 *   --account       alias z .claude/accounts.json albo 10-cyfrowy customer ID
 *   --all           wszystkie konta z .claude/accounts.json (bez MCC): raport każdego konta
 *                   + raport zbiorczy Konta Google Ads/_raporty/RRRR-MM-DD-slowa-kluczowe.html
 *   --konta-json    (z --all) gotowa lista kont zamiast rejestru: {konta: [{key, id, name,
 *                   currency, loginId, timezone, config, raportyDir}], pominiete: [...]}
 *                   — dla instalacji, które trzymają klientów i ich cele gdzie indziej
 *   --out           jedno konto: folder raportu; --all: ścieżka raportu zbiorczego
 *   --connector-cli (z --all) ścieżka CLI konektora w poleceniach wstrzymania raportu zbiorczego
 *                   (domyślnie .claude/skills/gads-connector/scripts/cli.js)
 *   --accounts-dir  katalog, od którego szukamy .claude/accounts.json (domyślnie: bieżący)
 *   --out           folder raportu (domyślnie: Konta Google Ads/{alias}/Optymalizacja)
 *   --typ           ecom | leadgen — nadpisuje config.json i wykrywanie automatyczne
 *   --cel-roas      docelowy ROAS (ecom) — nadpisuje targetRoas z config.json
 *   --cel-cpa       docelowy koszt konwersji (leadgen) — nadpisuje targetCpa z config.json
 *   --open          otwórz raport po wygenerowaniu (macOS)
 */

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'fs';
import { join, isAbsolute, resolve, dirname } from 'path';
import { execFileSync } from 'child_process';

import { runRawQuery, resolveAccount, getAccountTimezone, accountSlug, clientsDir, loadAccounts } from './connector.js';
import { setCurrency, getDates, formatDate, fmt, fmtMoney } from './format.js';
import {
    fetchKeywordList, fetchMetrics30, fetchMetricsYear, fetchCampaignTargets,
    mergeMetrics, campaignAverages, buildPauseModel, buildCandidatesCsv,
} from './analiza.js';
import { buildReport } from './raport-html.js';
import { buildZbiorczy } from './raport-zbiorczy.js';

// ============================================================
// ARGUMENTY
// ============================================================

const args = process.argv.slice(2).reduce((acc, arg) => {
    if (arg.startsWith('--')) {
        const [key, ...val] = arg.slice(2).split('=');
        acc[key] = val.length ? val.join('=') : true;
    }
    return acc;
}, {});

if (!args.account && !args.all) {
    console.error('Użycie: node przeglad-slow-kluczowych.js --account={alias|ID} [--out=<folder>] [--open]');
    console.error('        node przeglad-slow-kluczowych.js --all [--konta-json=<plik>] [--out=<plik.html>] [--open]');
    process.exit(1);
}

// ============================================================
// KONTO
// ============================================================

// Alias z .claude/accounts.json albo surowy customer ID. Nazwę i walutę dociągamy z API,
// gdy rejestr ich nie zna — nagłówek raportu i formatowanie kwot mają być poprawne także
// dla konta podanego samym numerem.
async function ustalKonto(selector, accountsDir) {
    const cyfry = String(selector).replace(/\D/g, '');
    const czyId = /^\d{10}$/.test(cyfry);
    // ZAWSZE próbuj rejestru — `resolveAccount` znajduje wpis po `id`, aliasie, kluczu
    // albo nazwie. Wcześniejszy warunek `czyId ? null : …` pomijał rejestr, gdy user
    // podał ID; tracono wtedy zdefiniowany alias i folder klienta lądował z surową
    // liczbą (`Konta Google Ads/1234567890/`) mimo że w rejestrze siedział sensowny slug.
    const zRejestru = resolveAccount(selector, accountsDir);

    if (!zRejestru && !czyId) {
        console.error(`Konto „${selector}" nie znalezione w .claude/accounts.json (szukano od: ${accountsDir}).`);
        console.error('Podaj alias z rejestru albo 10-cyfrowy customer ID.');
        process.exit(1);
    }

    const konto = {
        id: zRejestru ? zRejestru.id : cyfry,
        login_customer_id: zRejestru ? zRejestru.login_customer_id : undefined,
        name: zRejestru?.name,
        currency: zRejestru?.currency,
        // `timezone` w formacie IANA (np. `Europe/Warsaw`) — używana do liczenia okien
        // dat tak, jak liczy je Google Ads (unika off-by-one, gdy operator jest w innej
        // strefie niż konto).
        timezone: zRejestru?.timezone,
        // `key` ustawiamy niżej — po dociągnięciu nazwy z API, żeby dla kont spoza
        // rejestru dało się zbudować czytelny slug zamiast folderu-liczby.
    };

    if (!konto.name || !konto.currency) {
        try {
            const [r] = await runRawQuery(konto.id, 'SELECT customer.descriptive_name, customer.currency_code FROM customer', { loginCustomerId: konto.login_customer_id });
            konto.name ||= r?.['customer.descriptive_name'];
            konto.currency ||= r?.['customer.currency_code'];
        } catch (e) {
            console.log(`   ⚠ Nie udało się pobrać danych konta z API (${e.message}).`);
        }
    }
    if (!konto.timezone) {
        // Rejestr nie miał strefy — dociągamy z API. Fallback do strefy lokalnej,
        // gdyby zapytanie padło (nie chcemy blokować raportu z powodu jednego pola).
        konto.timezone = await getAccountTimezone(konto.id, konto.login_customer_id);
    }
    konto.name ||= konto.id;
    // Klucz folderu — hierarchia od najczytelniejszego. Zasada: NIGDY surowe cyfry.
    // Jeśli żadne ze źródeł nie da sensownej nazwy → wyjście z sygnałem dla orchestratora
    // (SKILL.md: zapytaj usera przez AskUserQuestion, re-run z `--out="Konta Google Ads/<nazwa>/…"`).
    let key = zRejestru?.key || accountSlug(konto.name, konto.id);
    let zrodlo = zRejestru?.key ? 'rejestr' : (key ? 'nazwa konta z API' : null);
    let urlKandydat = null;
    let brandKandydat = null;
    if (!key) {
        const url = await urlHostname(konto);
        urlKandydat = url.hostname; // do wypisania w komunikacie
        const slug = accountSlug(url.baseDomain);
        if (slug && slug.length >= 3) { key = slug; zrodlo = `domena z reklam (${url.hostname})`; }
    }
    if (!key) {
        const brand = await brandKeywordCore(konto);
        brandKandydat = brand.tokens.slice(0, 5).join(', ') || null;
        const slug = accountSlug(brand.top);
        if (slug && slug.length >= 3) { key = slug; zrodlo = `słowa kluczowe kampanii Brand (top: „${brand.top}")`; }
    }
    if (!key) {
        console.error(`\n⚠  Nie umiem sam wybrać czytelnej nazwy folderu dla konta ${konto.id}.`);
        console.error(`   Sygnały które widziałem:`);
        console.error(`     • nazwa konta z API: ${konto.name === konto.id ? '(niedostępna)' : `"${konto.name}"`}`);
        console.error(`     • URL reklam: ${urlKandydat || '(brak włączonych reklam z final_urls)'}`);
        console.error(`     • słowa w kampanii Brand: ${brandKandydat || '(brak kampanii z „brand" w nazwie)'}`);
        console.error(`   Zapytaj usera jaką nazwę nadać folderowi (małe litery i cyfry, bez separatorów),`);
        console.error(`   następnie uruchom ponownie z --out="Konta Google Ads/<nazwa>/Optymalizacja".`);
        process.exit(78);
    }
    konto.key = key;
    if (!zRejestru) {
        console.log(`   ↳ Folder klienta: "${key}" (źródło: ${zrodlo})`);
    }
    return konto;
}

// Slug nazw kont mieszka w konektorze (`accountSlug`), bo ta sama wartość jest
// kluczem wpisu w `accounts.json` i nazwą folderu klienta — gdyby te dwa źródła
// się rozjechały, dopisanie konta do rejestru przemianowałoby folder i osierociło
// wcześniejsze raporty.

// Domena z URL reklam: `sklep.zielonyogrod.pl` → baseDomain `zielonyogrod`.
// Zwracamy też `hostname` do wypisania w komunikacie diagnostycznym, gdyby dalsze
// fallbacki też padły.
async function urlHostname(account) {
    try {
        const rows = await runRawQuery(account.id,
            "SELECT ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group_ad.status='ENABLED' LIMIT 20",
            { loginCustomerId: account.login_customer_id });
        const urls = rows.flatMap(r => r['ad_group_ad.ad.final_urls'] || []);
        for (const u of urls) {
            try {
                const hostname = new URL(u).hostname.replace(/^www\./, '');
                const parts = hostname.split('.').filter(Boolean);
                if (parts.length < 2) continue;
                const TLD = new Set(['pl', 'com', 'eu', 'net', 'org', 'es', 'de', 'uk', 'co', 'io', 'app', 'shop', 'store']);
                let base = '';
                for (let i = parts.length - 1; i >= 0; i--) {
                    if (!TLD.has(parts[i])) { base = parts[i]; break; }
                }
                return { hostname, baseDomain: base };
            } catch { /* nie-URL, pomijamy */ }
        }
    } catch { /* API padło */ }
    return { hostname: null, baseDomain: '' };
}

// SŁOWA KLUCZOWE (nie nazwa!) kampanii Brand. Kampania „Brand" zwykle ma słowa typu
// `[nazwa marki]`, `nazwa marki opinie`, `www nazwa marki` — nazwa marki jest
// najczęstszym tokenem po odsianiu generycznych dodatków. Zwracamy top token
// + listę najczęstszych do wypisania w komunikacie diagnostycznym.
async function brandKeywordCore(account) {
    try {
        const rows = await runRawQuery(account.id,
            `SELECT campaign.name, ad_group_criterion.keyword.text
             FROM ad_group_criterion
             WHERE campaign.status='ENABLED'
               AND ad_group_criterion.type='KEYWORD'
               AND ad_group_criterion.negative=FALSE
               AND ad_group_criterion.status='ENABLED'`,
            { loginCustomerId: account.login_customer_id });

        const brandKws = rows
            .filter(r => /brand/i.test(r['campaign.name'] || ''))
            .map(r => r['ad_group_criterion.keyword.text'] || '')
            .filter(Boolean);

        if (!brandKws.length) return { top: '', tokens: [] };

        // Stopwords: generyczne dodatki występujące „przy marce" (opinie, kontakt,
        // logowanie, sklep, oficjalna, strona, www itp.) + polskie/angielskie
        // przyimki + typowe TLD/subdomeny.
        const STOP = new Set([
            'a', 'i', 'o', 'u', 'w', 'z', 'na', 'do', 'od', 'po', 'za', 'ze',
            'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on',
            'pl', 'com', 'eu', 'net', 'org', 'de', 'es', 'uk', 'www', 'http', 'https',
            'opinie', 'opinia', 'kontakt', 'oficjalna', 'oficjalny', 'strona', 'sklep', 'shop',
            'online', 'sale', 'sales', 'promocja', 'promo', 'rabat', 'kupon', 'code',
            'login', 'logowanie', 'app', 'aplikacja', 'apka',
            'cena', 'ceny', 'cennik', 'tanio', 'najtaniej', 'oferta',
        ]);

        const counts = new Map();
        for (const kw of brandKws) {
            for (const token of kw.toLowerCase().split(/[^a-ząćęłńóśźż0-9]+/).filter(Boolean)) {
                if (STOP.has(token)) continue;
                if (/^\d+$/.test(token)) continue;
                if (token.length < 3) continue;
                counts.set(token, (counts.get(token) || 0) + 1);
            }
        }
        const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
        return {
            top: sorted[0]?.[0] || '',
            tokens: sorted.map(([t, n]) => `${t} (${n})`),
        };
    } catch { return { top: '', tokens: [] }; }
}

// ============================================================
// KONFIG KLIENTA
// ============================================================

// Cele i typ konta z `Konta Google Ads/<alias>/config.json`. Brak pliku albo błąd składni daje
// pusty obiekt — config jest wygodą, nie warunkiem uruchomienia. Bez configu skrypt
// wykryje typ konta automatycznie (po wartości konwersji), a poprzeczką będą średnie
// roczne kampanii.
function loadClientConfig(clientDir) {
    const p = join(clientDir, 'config.json');
    if (!existsSync(p)) return {};
    try {
        return JSON.parse(readFileSync(p, 'utf8'));
    } catch {
        console.log(`   ⚠ ${p} nie jest poprawnym JSON-em — pomijam.`);
        return {};
    }
}

// ============================================================
// PRZEGLĄD JEDNEGO KONTA
// ============================================================

// Dwie fazy, bo waluta jest stanem modułu `format.js`. Pobieranie (async) nie formatuje
// kwot, więc przy --all konta mogą się pobierać równolegle. Ocena i raport (sync) ustawiają
// walutę konta i nie oddają sterowania — inne konto nie wejdzie im w środek.
async function pobierzDane(account, log) {
    const dates = getDates(account.timezone);
    log(`   30 dni: ${dates.days30.start} → ${dates.days30.end} | rok: ${dates.days365.start} → ${dates.days365.end}`);
    log('   Pobieram listę słów kluczowych...');
    const map = await fetchKeywordList(account);
    if (map.size === 0) return { dates, map };
    log('   Pobieram metryki 30 dni i roczne, cele kampanii...');
    const [m30, mRok, celeKampanii] = await Promise.all([
        fetchMetrics30(account, dates.days30),
        fetchMetricsYear(account, dates.days365),
        fetchCampaignTargets(account),
    ]);
    const dop30 = mergeMetrics(map, m30, 'd30');
    mergeMetrics(map, mRok, 'rok');
    return { dates, map, celeKampanii, dop30 };
}

// Zwraca podsumowanie konta dla raportu zbiorczego. Liczby, nie sformatowane teksty —
// poza opisem powodu, który powstaje tu, przy ustawionej walucie konta.
function ocenKonto(account, dane, { cfg, outputDir, log }) {
    setCurrency(account.currency);
    const { dates, map, celeKampanii, dop30 } = dane;
    const wynik = { key: account.key, name: account.name, currency: account.currency || 'PLN' };
    if (map.size === 0) {
        log('\n⚠️  Konto nie ma żadnych słów kluczowych (same PMax / Shopping / DSA?) — nie ma czego audytować.');
        return { ...wynik, status: 'brak-slow', aktywne: 0, wszystkie: 0 };
    }

    // Cele: flaga CLI > config.json > (automatyczne wykrycie typu po wartości konwersji).
    const targetRoas = args['cel-roas'] != null ? Number(args['cel-roas']) : (cfg.targetRoas ?? null);
    const targetCpa = args['cel-cpa'] != null ? Number(args['cel-cpa']) : (cfg.targetCpa ?? null);
    const cele = { roas: targetRoas, cpa: targetCpa };

    // Typ konta: flaga CLI > config.businessType. Świadomie BEZ auto-detekcji z danych —
    // wcześniejsza heurystyka `wartoscRoczna > 0 → ecom` była fałszywa: konta leadgen
    // często mają przypisaną sztywną wartość akcjom leadowym (np. „formularz = 200 zł"),
    // przez co czysty leadgen dostawał tryb ecom i był oceniany ROAS-em zamiast kosztu
    // konwersji. Wykrywaniem typu (API + strona + dopytanie) zajmuje się orchestrator
    // skilla (patrz KROK 0 w SKILL.md) — skrypt dostaje już gotową decyzję.
    //
    // Ostateczny fallback: leadgen. Koszt konwersji ma sens dla każdego konta z konwersjami,
    // ROAS wymaga realnego przychodu — pomyłka „ecom → leadgen" pokazuje inne liczby,
    // pomyłka „leadgen → ecom" na koncie z przypisaną wartością akcji da fałszywy ROAS.
    const typ = String(args.typ || cfg.businessType || '').toLowerCase();
    const isEcom = ['ecom', 'ecommerce'].includes(typ);
    if (!typ) {
        log(`   ⚠ Nie podano typu konta (brak config.businessType i --typ) — zakładam leadgen.`);
        log(`     Dla konta ecom uruchom z --typ=ecom albo dopisz \`"businessType":"ecom"\` do Konta Google Ads/${account.key}/config.json.`);
    }
    log(`   Tryb: ${isEcom ? 'e-commerce (ROAS)' : 'lead gen (koszt konwersji)'}`
        + `${isEcom && targetRoas ? ` · cel ROAS ${targetRoas}` : ''}`
        + `${!isEcom && targetCpa ? ` · cel koszt konw. ${fmtMoney(targetCpa)}` : ''}`);

    const keywords = [...map.values()];
    const avg30 = campaignAverages(keywords, 'd30');
    const avgRok = campaignAverages(keywords, 'rok');
    const pause = buildPauseModel(keywords, avg30, avgRok, cele, isEcom, celeKampanii);
    const model = { keywords, avg30, avgRok };
    const aktywneKw = keywords.filter(kw => kw.aktywne);

    const zCelem = Object.values(celeKampanii).filter(c => c.roas || c.cpa).length;
    log(`\n   ✓ Słów kluczowych: ${keywords.length} (aktywnych: ${aktywneKw.length}) · z metrykami 30 dni: ${dop30}`);
    log(`   ✓ Kampanii z własnym celem (tROAS/tCPA): ${zCelem}/${Object.keys(celeKampanii).length}`);
    log(`   ✓ Do wstrzymania: pewne ${pause.pewne.length} · do sprawdzenia ${pause.sprawdz.length} · bronione wynikiem ${pause.bronione}`);

    const html = buildReport({
        accountName: account.name, dates, industry: cfg.industry || '', isEcom, model, pause, targetRoas, targetCpa,
    });

    mkdirSync(outputDir, { recursive: true });
    const dateStr = formatDate(new Date());
    const raport = join(outputDir, `${dateStr}-slowa-kluczowe.html`);
    writeFileSync(raport, html, 'utf8');
    log(`\n✅ Raport zapisany: ${raport}`);

    // Klucze kryteriów — jedyne, czego nie da się odczytać z HTML, a bez czego konektor
    // nie zidentyfikuje słowa przy wstrzymywaniu.
    const csv = join(outputDir, `${dateStr}-slowa-kluczowe-kandydaci.csv`);
    writeFileSync(csv, buildCandidatesCsv(pause, isEcom), 'utf8');
    log(`   Kandydaci (klucze kryteriów): ${csv}`);

    const notacja = kw => kw.matchTypeRaw === 2 ? `[${kw.text}]` : kw.matchTypeRaw === 3 ? `"${kw.text}"` : kw.text;
    const wpisZbiorczy = (kw, sygnaly) => ({
        criterion: kw.key, slowo: notacja(kw), matchType: kw.matchType, campaign: kw.campaign, adGroup: kw.adGroup,
        rok: kw.rok, d30: kw.d30, powod: sygnaly.map(s => s.opis).join(' · '),
    });
    return {
        ...wynik, status: 'ok', isEcom, dates, raport, csv,
        wszystkie: keywords.length, aktywne: aktywneKw.length,
        sprawdz: pause.sprawdz.length, bronione: pause.bronione,
        pewne: pause.pewne.map(({ kw, sygnaly }) => wpisZbiorczy(kw, sygnaly.filter(s => s.poziom === 'pewny'))),
        doSprawdzenia: pause.sprawdz.map(({ kw, sygnaly }) => wpisZbiorczy(kw, sygnaly)),
    };
}

// Cele i typ konta z `Konta Google Ads/<alias>/config.json`. Brak pliku albo błąd składni daje
// pusty obiekt — config jest wygodą, nie warunkiem uruchomienia.
function configKonta(key) {
    return loadClientConfig(join(clientsDir(), String(key).toLowerCase()));
}

// ============================================================
// TRYB: JEDNO KONTO
// ============================================================

async function jednoKonto() {
    const accountsDir = args['accounts-dir'] || process.cwd();
    const account = await ustalKonto(args.account, accountsDir);

    // Folder klienta wg konwencji pakietu: Konta Google Ads/<alias>/Optymalizacja/…
    // (stara nazwa `Klienci/` działa dalej — patrz clientsDir w gads-connector)
    const outputDir = args.out
        ? (isAbsolute(args.out) ? args.out : resolve(process.cwd(), args.out))
        : join(clientsDir(), String(account.key).toLowerCase(), 'Optymalizacja');

    console.log(`\n🔑 Przegląd słów kluczowych — ${account.name}`);
    const log = (...a) => console.log(...a);
    const dane = await pobierzDane(account, log);
    const wynik = ocenKonto(account, dane, { cfg: configKonta(account.key), outputDir, log });

    if (args.open && wynik.raport) {
        // execFileSync, nie execSync — ścieżka trafia jako argument, nie w łańcuch shellowy,
        // więc znaki specjalne (spacje, cudzysłowy) nie są interpretowane.
        try { execFileSync('open', [wynik.raport]); } catch { /* nie-macOS albo brak GUI */ }
    }
}

// ============================================================
// TRYB: WSZYSTKIE KONTA (--all)
// ============================================================

const cleanId = v => (v ? String(v).replace(/\D/g, '') : '');

// Lista kont: `--konta-json` albo rejestr. Konto menedżera (MCC) nie ma własnych słów
// kluczowych. To samo ID podane dwa razy (np. klient z dwiema umowami) liczy się raz.
function listaKont() {
    let konta, pominiete = [];
    if (args['konta-json']) {
        const plik = JSON.parse(readFileSync(resolve(args['konta-json']), 'utf8'));
        konta = (Array.isArray(plik) ? plik : plik.konta || []).map(a => ({
            key: a.key, id: cleanId(a.id), name: a.name || a.key, currency: a.currency,
            login_customer_id: cleanId(a.loginId || a.login_customer_id) || undefined,
            timezone: a.timezone, config: a.config || null, raportyDir: a.raportyDir || null,
        }));
        if (!Array.isArray(plik)) pominiete.push(...(plik.pominiete || []));
    } else {
        konta = loadAccounts(args['accounts-dir'] || process.cwd())
            .filter(a => a.type !== 'manager')
            .map(a => ({ ...a, config: null, raportyDir: null }));
        if (!konta.length) {
            console.error('Nie znalazłem kont w .claude/accounts.json — uruchom skill z katalogu projektu (zob. ONBOARDING.md).');
            process.exit(1);
        }
    }
    const bezId = konta.filter(a => !a.id);
    pominiete.push(...bezId.map(a => `${a.key} (brak ID)`));
    const unikalne = [...new Map(konta.filter(a => a.id).map(a => [a.id, a])).values()];
    return { konta: unikalne, pominiete };
}

async function wszystkieKonta() {
    const { konta, pominiete } = listaKont();
    console.log(`\n🔑 Przegląd słów kluczowych — wszystkie konta (${konta.length})\n`);

    // Kilka kont naraz — API znosi to bez problemu, a 30 kont po kolei to kilka minut.
    // Log konta zbierany i wypisywany w całości, żeby linie różnych kont się nie mieszały.
    const ROWNOLEGLE = 4;
    const wyniki = new Array(konta.length);
    let nastepne = 0;
    async function pracownik() {
        while (nastepne < konta.length) {
            const i = nastepne++;
            const k = konta[i];
            const linie = [];
            const log = (...a) => linie.push(a.join(' '));
            try {
                if (!k.timezone) k.timezone = await getAccountTimezone(k.id, k.login_customer_id);
                if (!k.name || !k.currency) {
                    const [r] = await runRawQuery(k.id, 'SELECT customer.descriptive_name, customer.currency_code FROM customer', { loginCustomerId: k.login_customer_id });
                    k.name ||= r?.['customer.descriptive_name'] || k.key;
                    k.currency ||= r?.['customer.currency_code'];
                }
                const dane = await pobierzDane(k, log);
                const outputDir = k.raportyDir || join(clientsDir(), String(k.key).toLowerCase(), 'Optymalizacja');
                wyniki[i] = ocenKonto(k, dane, { cfg: k.config || configKonta(k.key), outputDir, log });
            } catch (e) {
                wyniki[i] = { key: k.key, name: k.name || k.key, currency: k.currency || 'PLN', status: 'blad', blad: e.message };
            }
            const w = wyniki[i];
            const stan = w.status === 'ok' ? `pewne ${w.pewne.length} · do sprawdzenia ${w.sprawdz}`
                : w.status === 'brak-slow' ? 'brak słów kluczowych' : `❌ ${w.blad}`;
            console.log(`   ${String(i + 1).padStart(2)}/${konta.length} ${w.name}: ${stan}`);
            if (args.verbose) console.log(linie.map(l => `      ${l}`).join('\n'));
        }
    }
    await Promise.all(Array.from({ length: Math.min(ROWNOLEGLE, konta.length) }, pracownik));

    const outputPath = args.out
        ? (isAbsolute(args.out) ? args.out : resolve(process.cwd(), args.out))
        : join(clientsDir(), '_raporty', `${formatDate(new Date())}-slowa-kluczowe.html`);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, buildZbiorczy({ wyniki, pominiete, outputPath, cli: args['connector-cli'] || undefined }), 'utf8');

    const pewne = wyniki.filter(w => w.status === 'ok').reduce((s, w) => s + w.pewne.length, 0);
    const zPewnymi = wyniki.filter(w => w.pewne?.length).length;
    const bledy = wyniki.filter(w => w.status === 'blad');
    console.log(`\n   ✓ Pewne do wstrzymania: ${pewne} na ${zPewnymi} ${zPewnymi === 1 ? 'koncie' : 'kontach'}`
        + `${bledy.length ? ` · błędy: ${bledy.map(b => b.name).join(', ')}` : ''}`);
    if (pominiete.length) console.log(`   Pominięte: ${pominiete.join(', ')}`);
    console.log(`\n✅ Raport zbiorczy: ${outputPath}`);

    if (args.open) {
        try { execFileSync('open', [outputPath]); } catch { /* nie-macOS albo brak GUI */ }
    }
}

(args.all ? wszystkieKonta() : jednoKonto()).catch(err => {
    console.error('\n❌ Błąd:', err.message);
    process.exit(1);
});
