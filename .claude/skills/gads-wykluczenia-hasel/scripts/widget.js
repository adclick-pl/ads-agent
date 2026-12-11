/**
 * widget.js — podsumowanie raportu HTML, które Claude pokazuje w rozmowie (widget),
 * oraz koniec skryptu: widget, przeglądarka albo sam zapis.
 *
 * Samodzielna kopia: identyczny plik leży w każdym skillu z raportem HTML — skill nie
 * importuje go z innego skilla (zasady: `.claude/rules/raporty-html.md` w repo Firma).
 *
 * Podsumowanie powstaje z tych samych danych i w tym samym przebiegu co plik raportu;
 * plik się nie zmienia. Fragment używa wyłącznie zmiennych CSS hosta widgetu
 * (--text-primary, --border…), więc w aplikacji Claude sam przełącza się z motywem.
 * Ograniczenia widgetu: bez <details>, display:none, position:fixed i zasobów
 * zewnętrznych, font-weight 400/500. Claude przepisuje fragment jako parametr narzędzia,
 * więc rozmiar jest pilnowany: listy są przycinane do LIMIT_WIDGETU (cel ok. 8 KB).
 *
 * Użycie w skrypcie:
 *   import { fragmentWidgetu, pokazRaport, pill } from './widget.js';
 *   const fragment = fragmentWidgetu({ tytul, podtytul, kpi: [...], listy: [...], uwagi: [...] });
 *   po zapisie raportu: pokazRaport(sciezka, fragment, args)
 *     --widget        wypisz fragment dla show_widget, nie otwieraj przeglądarki
 *     --nie-otwieraj  tylko zapis (np. rutyna albo wiele raportów naraz)
 *     domyślnie       otwórz raport w przeglądarce (otworz.js)
 */

import { otworzRaport } from './otworz.js';

export const LIMIT_WIDGETU = 10 * 1024;   // bajty; cel to ok. 8 KB
const WIERSZY = 10;

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Komórka z gotowym HTML-em (np. plakietka) — reszta komórek jest escapowana. */
export const html = (s) => ({ html: String(s) });

/** Plakietka decyzji. ton: 'z' (źle, czerwona) | 'o' (uwaga, żółta) | 'd' (dobrze, zielona) | '' (szara). */
export const pill = (tekst, ton = '') => html(`<span class="p ${ton}">${esc(tekst)}</span>`);

const komorka = (c) => (c && typeof c === 'object' && 'html' in c ? c.html : esc(c));

const STYL = `<style>
.aw{color:var(--text-primary);font-size:14px;line-height:1.45}
.aw h2{font-size:16px;font-weight:500;margin:0 0 2px}
.aw .s{color:var(--text-secondary);font-size:12px;margin:0 0 12px}
.aw .k{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin:0 0 14px}
.aw .k>div{background:var(--bg-neutral);border-radius:var(--radius);padding:10px 12px}
.aw .k b{display:block;font-size:20px;font-weight:500}
.aw .k span{display:block;color:var(--text-secondary);font-size:12px}
.aw .k .z b{color:var(--text-danger)}.aw .k .o b{color:var(--text-warning)}.aw .k .d b{color:var(--text-success)}
.aw h3{font-size:14px;font-weight:500;margin:14px 0 6px}
.aw .t{overflow-x:auto}
.aw table{width:100%;border-collapse:collapse;font-size:13px}
.aw th{font-weight:500;color:var(--text-secondary);text-align:left;padding:5px 8px;border-bottom:1px solid var(--border-strong)}
.aw td{padding:5px 8px;border-bottom:1px solid var(--border);vertical-align:top}
.aw .r{text-align:right;white-space:nowrap}
.aw .p{border-radius:4px;padding:1px 6px;font-size:12px;white-space:nowrap;background:var(--surface-2)}
.aw .p.z{background:var(--bg-danger);color:var(--text-danger)}.aw .p.o{background:var(--bg-warning);color:var(--text-warning)}.aw .p.d{background:var(--bg-success);color:var(--text-success)}
.aw .m{color:var(--text-muted);font-size:12px;margin:6px 0 0}
</style>`;

function rysuj({ tytul, podtytul, kpi, listy, uwagi }) {
    const kafelki = kpi.length ? `<div class="k">${kpi.map(k =>
        `<div${k.ton ? ` class="${k.ton}"` : ''}><span>${esc(k.etykieta)}</span><b>${esc(k.wartosc)}</b>${k.opis ? `<span>${esc(k.opis)}</span>` : ''}</div>`).join('')}</div>` : '';
    const tabele = listy.map(l => {
        const pokazane = l.wiersze.slice(0, l.max);
        const reszta = l.wszystkich - pokazane.length;
        const prawe = l.kolumny.map(k => typeof k === 'object' && k.prawo);
        const nazwy = l.kolumny.map(k => (typeof k === 'object' ? k.nazwa : k));
        const tabela = pokazane.length
            ? `<div class="t"><table><tr>${nazwy.map((n, i) => `<th${prawe[i] ? ' class="r"' : ''}>${esc(n)}</th>`).join('')}</tr>${pokazane.map(w =>
                `<tr>${w.map((c, i) => `<td${prawe[i] ? ' class="r"' : ''}>${komorka(c)}</td>`).join('')}</tr>`).join('')}</table></div>`
            : `<p class="m">${esc(l.pusta || 'Brak pozycji.')}</p>`;
        const notka = reszta > 0 ? `<p class="m">+ ${reszta} kolejnych w pełnym raporcie.</p>` : '';
        return `<h3>${esc(l.tytul)}</h3>${tabela}${notka}`;
    }).join('');
    const stopka = uwagi.filter(Boolean).map(u => `<p class="m">${esc(u)}</p>`).join('');
    return `<div class="aw">${STYL}<h2>${esc(tytul)}</h2>${podtytul ? `<p class="s">${esc(podtytul)}</p>` : ''}${kafelki}${tabele}${stopka}</div>`;
}

/**
 * Fragment podsumowania: do 4 kafelków KPI, listy decyzji (do 10 wierszy każda), uwagi.
 * kpi:   [{ etykieta, wartosc, opis?, ton? }]        ton: 'z' | 'o' | 'd'
 * listy: [{ tytul, kolumny: ['Nazwa', {nazwa:'Koszt', prawo:true}], wiersze: [[...]], wszystkich?, pusta? }]
 * uwagi: [tekst] — krótkie zdania pod spodem (np. co jeszcze jest w pełnym raporcie).
 * Za duży fragment → skrypt ucina wiersze z najdłuższej listy, aż zmieści się w limicie.
 */
export function fragmentWidgetu({ tytul, podtytul = '', kpi = [], listy = [], uwagi = [] }) {
    const l = listy.map(x => ({ ...x, max: WIERSZY, wszystkich: x.wszystkich ?? x.wiersze.length }));
    const dane = { tytul, podtytul, kpi: kpi.slice(0, 4), listy: l, uwagi };
    let wynik = rysuj(dane);
    while (Buffer.byteLength(wynik) > LIMIT_WIDGETU) {
        const najdluzsza = l.filter(x => Math.min(x.max, x.wiersze.length) > 3)
            .sort((a, b) => Math.min(b.max, b.wiersze.length) - Math.min(a.max, a.wiersze.length))[0];
        if (!najdluzsza) break;
        najdluzsza.max = Math.min(najdluzsza.max, najdluzsza.wiersze.length) - 1;
        wynik = rysuj(dane);
    }
    return wynik;
}

/** Wypisuje fragment dla Claude, który przekazuje go bez zmian do show_widget. */
export function wypiszWidget(fragment) {
    const kb = (Buffer.byteLength(fragment) / 1024).toFixed(1);
    console.log(`\n<!-- WIDGET ${kb} KB: przekaż bez zmian do show_widget -->\n${fragment}\n<!-- /WIDGET -->`);
}

/** Koniec skryptu: widget (--widget), sam zapis (--nie-otwieraj) albo przeglądarka (domyślnie). */
export function pokazRaport(sciezka, fragment, args = {}) {
    if (args.widget) {
        if (fragment) wypiszWidget(fragment);
        return;
    }
    if (args['nie-otwieraj'] || args.nieOtwieraj) return;
    otworzRaport(sciezka);
}
