/**
 * raport-html.js — warstwa prezentacji raportu wykluczeń.
 *
 * Struktura: podsumowanie konta, a pod nim sekcja PER KAMPANIA (zwijana) z dokładnie
 * dwiema tabelami: „Pewne — do wykluczenia" i „Do sprawdzenia". Nie ma tu przeglądu
 * haseł konta, TOP-ów ani motywów — od tego są inne narzędzia.
 *
 * Podział na kampanie jest tu, a nie tylko w analizie, bo wykluczające dodaje się
 * w koncie per kampania (albo per lista) — scalona lista zmuszałaby operatora do
 * ręcznego rozdzielania haseł z powrotem. Benchmarki też są lokalne dla kampanii,
 * więc „drogo" w jednej znaczy co innego niż w drugiej.
 */

import { fmt, fmtMoney, fmtPeriod } from './format.js';
import { yearOf } from './analiza.js';
import { motywDomyslny, motywHead, przyciskMotywu, motywSkrypt } from './motyw.js';

// Ile wierszy pokazujemy w jednej tabeli. Listy bywają ogromne (samo PMax potrafi
// dać ponad tysiąc kandydatów), a są posortowane wg kosztu — poniżej progu mowa
// o ogonie za grosze. Ucięcie jest ZAWSZE opisane, żeby nie wyglądało na komplet.
export const MAX_WIERSZY = 100;

const PAGE_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }

  :root, [data-theme="light"] {
    --bg: #f0f2f5; --surface: #ffffff; --surface2: #f8faff;
    --border: #e8edf5; --border2: #f0f2f5;
    --text: #1a1a1a; --text2: #6b7280; --text3: #9ca3af;
    --header-bg: #1a1a2e; --header-sub: #94a3b8;
    --hover: #fafbff; --th-bg: #f8faff; --kpi-bg: #f8faff;
    --shadow: 0 1px 4px rgba(0,0,0,0.08);
    --toggle-bg: #e2e8f0; --toggle-text: #374151;
  }
  [data-theme="dark"] {
    --bg: #0f1117; --surface: #1a1d27; --surface2: #222537;
    --border: #2d3148; --border2: #252840;
    --text: #e2e8f0; --text2: #94a3b8; --text3: #64748b;
    --header-bg: #0d0f1a; --header-sub: #64748b;
    --hover: #1e2236; --th-bg: #1e2236; --kpi-bg: #1e2236;
    --shadow: 0 1px 4px rgba(0,0,0,0.4);
    --toggle-bg: #2d3148; --toggle-text: #94a3b8;
  }

  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: var(--bg); color: var(--text); padding: 24px; font-size: 14px; }
  .header { background: var(--header-bg); color: white; border-radius: 12px; padding: 24px 28px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; gap: 24px; flex-wrap: wrap; }
  .header-left h1 { font-size: 1.4em; font-weight: 600; }
  .header-left .subtitle { color: var(--header-sub); margin-top: 4px; font-size: 0.9em; }
  .header-right { text-align: right; color: var(--header-sub); font-size: 0.85em; line-height: 1.6; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
  .badge { display: inline-block; background: #4285f4; color: white; border-radius: 6px; padding: 2px 8px; font-size: 0.75em; font-weight: 600; margin-left: 8px; }
  .theme-toggle { background: var(--toggle-bg); color: var(--toggle-text); border: 1px solid var(--border); border-radius: 8px; padding: 6px 12px; font-size: 0.8em; cursor: pointer; font-family: inherit; }
  .theme-toggle:hover { opacity: 0.85; }

  .section { background: var(--surface); border-radius: 12px; padding: 20px 24px; margin-bottom: 16px; box-shadow: var(--shadow); border: 1px solid var(--border); }
  .section-title { font-size: 0.8em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--text2); margin-bottom: 16px; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
  .kpi { background: var(--kpi-bg); border-radius: 10px; padding: 14px 16px; border: 1px solid var(--border); }
  .kpi-label { font-size: 0.75em; color: var(--text2); font-weight: 500; margin-bottom: 6px; }
  .kpi-value { font-size: 1.5em; font-weight: 700; line-height: 1.1; }
  .kpi-sub { color: var(--text3); font-size: 0.75em; margin-top: 4px; }
  .kpi-red .kpi-value { color: #dc2626; }
  .kpi-amber .kpi-value { color: #a16207; }
  [data-theme="dark"] .kpi-red .kpi-value { color: #f87171; }
  [data-theme="dark"] .kpi-amber .kpi-value { color: #fbbf24; }

  /* Wiersz hasła: nazwa + plakietka + zdanie, pod spodem dwie linie liczb. */
  .kw-list { border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px; }
  .kw { padding: 10px 14px; border-bottom: 1px solid var(--border2); }
  .kw:last-child { border-bottom: none; }
  .kw-top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; }
  .kw-term { font-weight: 600; word-break: break-word; }
  .kw-pill { font-size: 0.78em; border-radius: 4px; padding: 1px 8px; background: var(--surface2); border: 1px solid var(--border); color: var(--text2); white-space: nowrap; }
  .kw-pill.z { background: rgba(239,68,68,0.10); border-color: rgba(239,68,68,0.30); color: #dc2626; }
  .kw-pill.o { background: rgba(234,179,8,0.12); border-color: rgba(234,179,8,0.35); color: #a16207; }
  .kw-pill.d { background: rgba(34,197,94,0.10); border-color: rgba(34,197,94,0.30); color: #15803d; }
  [data-theme="dark"] .kw-pill.z { color: #f87171; }
  [data-theme="dark"] .kw-pill.o { color: #fbbf24; }
  [data-theme="dark"] .kw-pill.d { color: #4ade80; }
  .kw-zd { font-size: 0.88em; margin-top: 3px; line-height: 1.45; }
  .kw-l { font-size: 0.8em; color: var(--text2); margin-top: 2px; font-variant-numeric: tabular-nums; }

  /* Kampania jako <details>: kliknięcie w nagłówek zwija/rozwija tabele. */
  .camp-section { border: 1px solid var(--border); border-radius: 10px; margin-bottom: 12px; overflow: hidden; }
  .camp-header { display: flex; align-items: center; gap: 12px; padding: 14px 18px; background: var(--surface2); cursor: pointer; user-select: none; list-style: none; flex-wrap: wrap; }
  .camp-header::-webkit-details-marker { display: none; }
  .camp-header:hover { filter: brightness(1.04); }
  .camp-header::before { content: '▸'; color: var(--text3); font-size: 0.9em; transition: transform 0.15s; }
  .camp-section[open] > .camp-header { border-bottom: 1px solid var(--border); }
  .camp-section[open] > .camp-header::before { transform: rotate(90deg); }
  .camp-name { font-weight: 600; font-size: 0.95em; }
  .camp-meta { font-size: 0.8em; color: var(--text2); }
  .camp-typ { font-size: 0.7em; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; padding: 2px 7px; border-radius: 4px; background: var(--border); color: var(--text2); }
  .camp-badge { margin-left: auto; font-size: 0.78em; padding: 2px 8px; border-radius: 4px; background: var(--border); color: var(--text2); white-space: nowrap; }
  .camp-badge.ma-pewne { background: rgba(239,68,68,0.14); color: #dc2626; font-weight: 700; }
  [data-theme="dark"] .camp-badge.ma-pewne { color: #f87171; }
  .camp-body { padding: 4px 18px 18px; }
  .camp-toggle-all { font-size: 0.78em; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); color: var(--text2); cursor: pointer; font-family: inherit; }
  .camp-toggle-all:hover { filter: brightness(1.08); }
  .bez-kandydatow { color: var(--text3); font-size: 0.8em; line-height: 1.6; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
  .panel-label { font-size: 0.8em; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text2); padding: 12px 0 4px; }
  .panel-desc { color: var(--text3); font-size: 0.8em; margin: 0 0 10px; line-height: 1.5; }
  .empty { color: var(--text3); font-size: 0.85em; padding: 12px 0; }
  .copy-box { position: relative; margin-top: 8px; }
  .copy-box textarea { width: 100%; font-family: ui-monospace, Menlo, monospace; font-size: 0.85em; padding: 12px; background: var(--surface2); border: 1px solid var(--border); border-radius: 8px; color: var(--text); resize: vertical; line-height: 1.7; }
  .copy-box button { position: absolute; top: 8px; right: 8px; padding: 4px 12px; font-size: 0.78em; background: var(--surface); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; color: var(--text2); font-family: inherit; }
  .footer { text-align: center; color: var(--text3); font-size: 0.78em; margin-top: 20px; line-height: 1.7; }
`;

const PAGE_SCRIPT = `
<script>
function copyBox(btn, id) {
  const t = document.getElementById(id);
  t.select();
  document.execCommand('copy');
  btn.textContent = '✓ Skopiowano';
  setTimeout(() => { btn.textContent = 'Kopiuj'; }, 2000);
}
function toggleAllCamps(btn) {
  const sections = document.querySelectorAll('.camp-section');
  const rozwin = [...sections].some(d => !d.open);
  sections.forEach(d => { d.open = rozwin; });
  btn.textContent = rozwin ? 'Zwiń wszystkie' : 'Rozwiń wszystkie';
}
</script>`;

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');


// Adnotacja o słowie kluczowym idzie PIERWSZA: to ona tłumaczy, dlaczego hasło z pewnym
// sygnałem obok siedzi mimo wszystko w „do sprawdzenia".
const SLOWO_KLUCZOWE = 'Hasło jest słowem kluczowym tej kampanii — wykluczenie je zabije; decyzja należy do człowieka';

// ============================================================
// REKOMENDACJE (ocena AI, plik -negatives.json, pole „rekomendacje")
// ============================================================

const DECYZJE = { wyklucz: 'Wyklucz', zostaw: 'Zostaw', 'do decyzji': 'Do decyzji' };
const TON_DECYZJI = { Wyklucz: 'z', 'Do decyzji': 'o', Zostaw: 'd' };

/**
 * Dokleja do kandydatów rekomendację Claude (`c.rekomendacja`), żeby ten sam tekst był
 * w pełnym raporcie, w liście do skopiowania i w widgecie. Wpis z `kampania` wygrywa
 * z wpisem bez niej. Hasło z werdyktem „negative” bez osobnej rekomendacji dostaje
 * „Wyklucz” (uzasadnieniem jest powód oceny AI, który i tak stoi w powodach).
 * rekomendacje: [{ term, kampania?, decyzja: "Wyklucz"|"Zostaw"|"Do decyzji", negatyw?, uzasadnienie }]
 */
export function dolaczRekomendacje(kampanie, rekomendacje = []) {
    const klucz = (camp, term) => `${camp || ''}|${String(term || '').toLowerCase().trim()}`;
    const mapa = new Map();
    rekomendacje.forEach(r => {
        const decyzja = DECYZJE[String(r?.decyzja || '').toLowerCase().trim()];
        if (!r?.term || !decyzja) return;
        mapa.set(klucz(r.kampania, r.term), {
            decyzja, negatyw: decyzja === 'Wyklucz' ? String(r.negatyw || '').trim() : '', uzasadnienie: String(r.uzasadnienie || '').trim(),
        });
    });
    kampanie.forEach(k => [...k.pewne, ...k.doSprawdzenia].forEach(c => {
        c.rekomendacja = mapa.get(klucz(k.camp, c.row.term)) || mapa.get(klucz('', c.row.term))
            || (c.reasons.some(r => r.kind === 'ai') ? { decyzja: 'Wyklucz', negatyw: '', uzasadnienie: '' } : null);
    }));
}

const negatywDla = (c) => c.rekomendacja?.negatyw || `[${c.row.term}]`;
const opisRekomendacji = (r) => `${r.decyzja}${r.decyzja === 'Wyklucz' ? ` ${r.negatyw || 'w dopasowaniu ścisłym'}` : ''}`;

// ============================================================
// TABELA KANDYDATÓW
// ============================================================

// Wiersz hasła: nazwa, plakietka decyzji i jedno zdanie, a pod spodem liczby z 30 dni i z roku
// w dwóch krótkich liniach — bez szerokiej tabeli, która nie mieści się w wąskim oknie.

// Jedno zdanie przy decyzji: uzasadnienie rekomendacji, a bez niego powody ze skryptu.
function zdanie(c) {
    if (c.rekomendacja?.uzasadnienie) return c.rekomendacja.uzasadnienie;
    return [...(c.jestSlowemKluczowym ? [SLOWO_KLUCZOWE] : []), ...c.reasons.map(r => r.text)].join('; ');
}

// Dwie linie liczb: 30 dni i rok (rok bez danych → „Rok: brak danych”).
export function linieMetryk(t, y, isEcom) {
    const proc = (a, b, d) => `${fmt(b > 0 ? a / b * 100 : 0, d)}%`;
    const wynik = (cost, conv, value) => isEcom
        ? `ROAS ${cost > 0 ? fmt(value / cost, 2) : '–'}`
        : `koszt konw. ${conv > 0 ? fmtMoney(cost / conv) : '–'}`;
    const d30 = `30 dni: ${fmt(t.impressions)} wyśw. · ${fmt(t.clicks)} klik. · ${fmtMoney(t.cost)} · CTR ${proc(t.clicks, t.impressions, 2)}`
        + ` · ${fmt(t.conversions, 1)} konw.${isEcom ? ` · wartość ${fmtMoney(t.value)}` : ''} · ${wynik(t.cost, t.conversions, t.value)}`
        + ` · wsp. konw. ${proc(t.conversions, t.clicks, 1)}`;
    const rok = y
        ? `Rok: ${fmtMoney(y.cost)} · ${fmt(y.conversions, 1)} konw. · ${wynik(y.cost, y.conversions, y.value)} · wsp. konw. ${proc(y.conversions, y.clicks, 1)}`
        : 'Rok: brak danych';
    return [d30, rok];
}

function candidateRow(c, isEcom, yearMap) {
    const r = c.rekomendacja;
    const [d30, rok] = linieMetryk(c.row, yearOf(yearMap, c.row), isEcom);
    return `<div class="kw">
        <div class="kw-top"><span class="kw-term">${esc(c.row.term)}</span>${r ? `<span class="kw-pill ${TON_DECYZJI[r.decyzja]}">${esc(opisRekomendacji(r))}</span>` : ''}</div>
        <div class="kw-zd">${esc(zdanie(c))}</div>
        <div class="kw-l">${esc(d30)}</div>
        <div class="kw-l">${esc(rok)}</div>
      </div>`;
}

// Ucięcie tabeli (MAX_WIERSZY) opisane słowami — ten sam tekst w raporcie i w widgecie.
// Lista jest posortowana malejąco, więc pierwszy pominięty to najdroższy z ogona.
// Hasła z samymi wyświetleniami (koszt 0) też bywają kandydatami — stąd osobny opis.
function notkaUciecia(list) {
    const ucieto = list.length - MAX_WIERSZY;
    if (ucieto <= 0) return '';
    const maxPominiety = list[MAX_WIERSZY].row.cost;
    const opisOgona = maxPominiety > 0 ? `kosztowały najwyżej ${fmtMoney(maxPominiety)}` : 'nie miały kosztu';
    return `Pokazano ${MAX_WIERSZY} z ${list.length} (wg kosztu malejąco) — pominięte ${ucieto} ${opisOgona} w 30 dniach.`;
}

function candidateTable(list, isEcom, yearMap) {
    const notkaTekst = notkaUciecia(list);
    const notka = notkaTekst ? `<div class="panel-desc">${esc(notkaTekst)}</div>` : '';
    return notka + `<div class="kw-list">${list.slice(0, MAX_WIERSZY).map(c => candidateRow(c, isEcom, yearMap)).join('')}</div>`;
}

// Lista gotowa do wklejenia w Google Ads. Dopasowanie ŚCISŁE (`[hasło]`), bo
// wykluczamy konkretne zapytanie, które padło — szersze dopasowanie wycięłoby
// przy okazji warianty, których nikt nie oceniał.
// Hasła z rekomendacją „Zostaw” albo „Do decyzji” nie trafiają do listy; „Wyklucz” idzie
// w dopasowaniu z rekomendacji (domyślnie ścisłe).
const doWklejenia = (list) => [...new Set(list.filter(c => !c.rekomendacja || c.rekomendacja.decyzja === 'Wyklucz').map(negatywDla))];

function copyBox(list, id, label) {
    const terms = doWklejenia(list);
    if (!terms.length) return '';
    return `
      <div class="panel-label">${esc(label)} (${terms.length})</div>
      <div class="copy-box">
        <textarea id="${id}" readonly rows="${Math.min(terms.length, 12)}">${terms.map(esc).join('\n')}</textarea>
        <button onclick="copyBox(this, '${id}')">Kopiuj</button>
      </div>`;
}

// ============================================================
// SEKCJA KAMPANII
// ============================================================

// Sekcja z pewnymi kandydatami startuje ROZWINIĘTA — to jest to, po co ktoś otwiera
// ten raport. Reszta zwinięta, żeby konto z 30 kampaniami dało się przejrzeć.
// `rozwin` wymusza rozwinięcie także bez pewnych: gdy na całym koncie nie ma ani
// jednego pewnego hasła, raport otwierałby się w całości zwinięty i wyglądał na pusty.
const progKampanii = (k) => k.minKlikniec ? `Kampania produktowa — pod uwagę brane tylko hasła z min. ${k.minKlikniec} kliknięciami w 30 dniach.` : '';

// Nagłówek sekcji kampanii.
function naglowekKampanii(k) {
    const maPewne = k.pewne.length > 0;
    const kosztKandydatow = [...k.pewne, ...k.doSprawdzenia].reduce((s, c) => s + c.row.cost, 0);
    const badge = maPewne
        ? `⚠ ${k.pewne.length} pewnych${k.doSprawdzenia.length ? ` · ${k.doSprawdzenia.length} do sprawdzenia` : ''}`
        : (k.doSprawdzenia.length ? `${k.doSprawdzenia.length} do sprawdzenia` : '✓ brak kandydatów');
    const meta = `${fmt(k.totals.terms)} haseł · ${fmtMoney(k.totals.cost)} / 30 dni${kosztKandydatow > 0 ? ` · kandydaci: ${fmtMoney(kosztKandydatow)}` : ''}`;
    return { maPewne, badge, meta };
}

function campSection(k, isEcom, yearMap, idx, rozwin = false) {
    const { maPewne, badge, meta } = naglowekKampanii(k);
    const progNotka = progKampanii(k) ? `<div class="panel-desc">${esc(progKampanii(k))}</div>` : '';

    return `
    <details class="camp-section"${maPewne || rozwin ? ' open' : ''}>
      <summary class="camp-header">
        <span class="camp-name">${esc(k.camp)}</span>
        ${k.typ ? `<span class="camp-typ">${esc(k.typ)}</span>` : ''}
        <span class="camp-meta">${meta}</span>
        <span class="camp-badge${maPewne ? ' ma-pewne' : ''}">${badge}</span>
      </summary>
      <div class="camp-body">
        ${progNotka}
        <div class="panel-label">Pewne — do wykluczenia (${k.pewne.length})</div>
        ${k.pewne.length ? candidateTable(k.pewne, isEcom, yearMap) : '<div class="empty">✓ Brak haseł z pewnym sygnałem do wykluczenia.</div>'}

        <div class="panel-label">Do sprawdzenia — decyduje człowiek (${k.doSprawdzenia.length})</div>
        ${k.doSprawdzenia.length ? candidateTable(k.doSprawdzenia, isEcom, yearMap) : '<div class="empty">✓ Brak haseł do ręcznego sprawdzenia.</div>'}

        ${copyBox(k.pewne, `copy-camp-${idx}`, 'Do skopiowania — pewne z tej kampanii')}
      </div>
    </details>`;
}

// ============================================================
// RAPORT
// ============================================================

// Kafelki podsumowania: [etykieta, wartość, podpis, ton].
function kafelki({ kampanie, hasel, kosztCalosc, ocenionychAI, niepewnychDoOceny, juzWykluczone = { hasel: 0, koszt: 0 } }) {
    const wszystkie = (pole) => kampanie.flatMap(k => k[pole]);
    const koszt = (l) => l.reduce((s, c) => s + c.row.cost, 0);
    const pewne = wszystkie('pewne'), doSprawdzenia = wszystkie('doSprawdzenia');
    const udzial = kosztCalosc > 0 ? ((koszt(pewne) + koszt(doSprawdzenia)) / kosztCalosc * 100) : 0;
    return [
        ['Haseł przeanalizowanych', fmt(hasel), `koszt ${fmtMoney(kosztCalosc)} / 30 dni`, ''],
        ['Pewne — do wykluczenia', fmt(pewne.length), `${fmtMoney(koszt(pewne))} / 30 dni`, 'z'],
        ['Do sprawdzenia', fmt(doSprawdzenia.length), `${fmtMoney(koszt(doSprawdzenia))} / 30 dni`, 'o'],
        ['Udział w koszcie konta', `${fmt(udzial, 1)}%`, 'tyle budżetu dotyczą obie listy', ''],
        ['Obronione wynikiem rocznym', fmt(wszystkie('bronione').length), 'słabe w 30 dniach, ale rok trzyma cel', ''],
        ['Już wykluczone na koncie', fmt(juzWykluczone.hasel), `${fmtMoney(juzWykluczone.koszt)} / 30 dni — pominięte, koszt sprzed dodania negatywu`, ''],
        ocenionychAI > 0
            ? ['Ocena AI (warstwa 3b)', fmt(ocenionychAI), 'haseł ocenionych z kontekstem oferty', '']
            : ['Ocena AI (warstwa 3b)', '–', niepewnychDoOceny > 0 ? `${fmt(niepewnychDoOceny)} haseł czeka na ocenę — uruchom drugi przebieg` : 'brak haseł wymagających oceny', ''],
    ];
}
const KLASA_KPI = { z: 'kpi-red', o: 'kpi-amber' };

const kpi = (label, value, sub = '', cls = '') =>
    `<div class="kpi ${cls}"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div>${sub ? `<div class="kpi-sub">${sub}</div>` : ''}</div>`;

export function buildReport({
    accountName, isEcom, industry, dates,
    kampanie, yearMap,
    hasel, kosztCalosc, ocenionychAI, niepewnychDoOceny,
    juzWykluczone = { hasel: 0, koszt: 0 }
}) {
    const wszystkie = (pole) => kampanie.flatMap(k => k[pole]);
    const pewne = wszystkie('pewne');

    const zKandydatami = kampanie.filter(k => k.pewne.length || k.doSprawdzenia.length);
    const bezKandydatow = kampanie.filter(k => !k.pewne.length && !k.doSprawdzenia.length);


    const bodyHtml = `
<div class="header">
  <div class="header-left">
    <h1>${esc(accountName)} <span class="badge">${isEcom ? 'ecommerce' : 'leadgen'}</span></h1>
    <div class="subtitle">Wykluczające słowa kluczowe — kandydaci${industry ? ` · ${esc(industry)}` : ''}</div>
  </div>
  <div class="header-right">
    ${przyciskMotywu()}
    <div><strong>Okres oceny:</strong> ${fmtPeriod(dates.days30.start, dates.days30.end)}</div>
    <div style="font-size:0.9em">Kontekst roczny: ${fmtPeriod(dates.days365.start, dates.days365.end)}</div>
    <div style="font-size:0.9em">Wygenerowano: ${new Date().toLocaleDateString('pl-PL')}</div>
  </div>
</div>

<div class="section">
  <div class="section-title">Podsumowanie</div>
  <div class="kpi-grid">
    ${kafelki({ kampanie, hasel, kosztCalosc, ocenionychAI, niepewnychDoOceny, juzWykluczone }).map(([l, v, p, t]) => kpi(l, v, esc(p), KLASA_KPI[t] || '')).join('\n    ')}
  </div>
</div>

<div class="section">
  <div style="display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:14px">
    <span class="section-title" style="margin:0">Hasła do wykluczenia — per kampania</span>
    <button class="camp-toggle-all" onclick="toggleAllCamps(this)">Rozwiń wszystkie</button>
  </div>

  ${zKandydatami.length
        ? zKandydatami.map((k, i) => campSection(k, isEcom, yearMap, i, pewne.length === 0)).join('')
        : '<div class="empty">✓ Żadna kampania nie ma kandydatów do wykluczenia.</div>'}

  ${bezKandydatow.length
        ? `<div class="bez-kandydatow"><strong>Bez kandydatów (${bezKandydatow.length}):</strong> ${bezKandydatow.map(k => esc(k.camp)).join(' · ')}</div>`
        : ''}
</div>

${pewne.length && zKandydatami.length > 1 ? `
<div class="section">
  <div class="section-title">Wszystkie pewne razem</div>
  ${copyBox(pewne, 'copy-pewne', 'Do skopiowania — pewne ze wszystkich kampanii')}
</div>` : ''}

<div class="footer">
  Kandydaci do wykluczenia · ${esc(accountName)} · ${new Date().toLocaleDateString('pl-PL')}<br>
  Dokument roboczy. Wykluczenia dodajesz sam w Google Ads — raport niczego nie zmienia na koncie.
</div>`;

    return `<!DOCTYPE html>
<html lang="pl" data-theme="${motywDomyslny()}">
<head>
<meta charset="UTF-8">
${motywHead()}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wykluczenia haseł — ${esc(accountName)}</title>
<style>${PAGE_CSS}</style>
</head>
<body>
${bodyHtml}
${PAGE_SCRIPT}
${motywSkrypt()}
</body>
</html>`;
}

// ============================================================
// ODPOWIEDŹ W CZACIE (tabele markdown)
// ============================================================

// Komórka tabeli markdown: `|` i nowe linie rozbiłyby wiersz.
const komorka = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

// Powód w tabeli: decyzja z rekomendacji i to samo jedno zdanie co w raporcie HTML.
const powodOdpowiedzi = (c) => (c.rekomendacja ? `${opisRekomendacji(c.rekomendacja)} — ` : '') + zdanie(c);

/**
 * Odpowiedź skilla w czacie: „Pewne”, potem „Do sprawdzenia”, w każdej części podnagłówek na
 * kampanię (te same kampanie co w raporcie) i tabela: słowo kluczowe | koszt 30 dni | powód.
 * Wszystkie hasła, bez przycinania; kampania bez haseł w danej części — „brak”.
 */
export function odpowiedzMarkdown({ kampanie }) {
    const zKandydatami = kampanie.filter(k => k.pewne.length || k.doSprawdzenia.length);
    const czesc = (tytul, pole) => [`## ${tytul}`, '', ...zKandydatami.flatMap(k => [
        `### ${komorka(k.camp)}`, '',
        ...(k[pole].length
            ? ['| Słowo kluczowe | Koszt (30 dni) | Powód |', '|---|---:|---|',
                ...k[pole].map(c => `| ${komorka(c.row.term)} | ${fmtMoney(c.row.cost)} | ${komorka(powodOdpowiedzi(c))} |`)]
            : ['brak']),
        '',
    ])];
    if (!zKandydatami.length) return 'Żadna kampania nie ma kandydatów do wykluczenia.\n';
    return [...czesc('Pewne', 'pewne'), ...czesc('Do sprawdzenia', 'doSprawdzenia')].join('\n').trimEnd() + '\n';
}
