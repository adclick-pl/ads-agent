/**
 * widget.js — raport HTML pokazany w rozmowie (show_widget) i koniec skryptu:
 * widget, przeglądarka albo sam zapis.
 *
 * Samodzielna kopia: identyczny plik leży w każdym skillu z raportem HTML — skill nie
 * importuje go z innego skilla (zasady: `.claude/rules/raporty-html.md` w repo Firma).
 *
 * Widget ma UKŁAD PEŁNEGO RAPORTU (te same sekcje, kolumny, kolejność), a nie własny skrót.
 * Claude przepisuje fragment jako parametr narzędzia, więc fragment to mały szablon i dane:
 *   <div class="aw"><style>…</style><div id="aw-r"></div>
 *   <script type="application/json" id="aw-d">{…dane…}</script>
 *   <script>…szablon: rysuje sekcje i wiersze z danych…</script></div>
 * Szablon to stała, niewielka część; reszta to same dane (liczby i teksty), bez
 * powtarzanego HTML-a w każdym wierszu. Widget pokazuje WSZYSTKIE pozycje, które są
 * w pełnym raporcie — rozmiar ogranicza forma (dane + szablon), nigdy treść. Kolory tylko ze zmiennych CSS hosta
 * (--text-primary, --border…), więc widget sam przełącza się z motywem aplikacji.
 * Ograniczenia widgetu: bez <details>, display:none, position:fixed i zasobów
 * zewnętrznych, font-weight 400/500.
 *
 * Użycie w skrypcie:
 *   import { fragmentWidgetu, pokazRaport } from './widget.js';
 *   const widget = fragmentWidgetu({ dane, styl: '…css skilla…', rysuj: '…js skilla…' });
 *   po zapisie raportu: pokazRaport(sciezka, widget, args)
 *     --widget        wypisz fragment dla show_widget, nie otwieraj przeglądarki
 *     --nie-otwieraj  tylko zapis (np. rutyna albo wiele raportów naraz)
 *     domyślnie       otwórz raport w przeglądarce (otworz.js)
 *
 * W szablonie skilla dostępne: D (dane), R (kontener), h(tekst) — escapowanie,
 * f(liczba, miejsca), m(kwota w walucie D.waluta), pr(procent, miejsca).
 */

import { otworzRaport } from './otworz.js';

const bajty = (s) => Buffer.byteLength(s);

// Wspólne style: kafelki, tabele, plakietki. Klasy krótkie, bo to też przepisuje Claude.
const STYL = `.aw{color:var(--text-primary);font-size:14px;line-height:1.45}
.aw h2{font-size:16px;font-weight:500;margin:0 0 2px}
.aw h3{font-size:14px;font-weight:500;margin:16px 0 6px}
.aw .s{color:var(--text-secondary);font-size:12px;margin:0 0 12px}
.aw .m{color:var(--text-muted);font-size:12px;margin:4px 0}
.aw .k{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin:0 0 8px}
.aw .k>div{background:var(--bg-neutral);border-radius:var(--radius);padding:10px 12px}
.aw .k b{display:block;font-size:20px;font-weight:500}
.aw .k span{display:block;color:var(--text-secondary);font-size:12px}
.aw .k .z b{color:var(--text-danger)}.aw .k .o b{color:var(--text-warning)}.aw .k .d b{color:var(--text-success)}
.aw .t{overflow-x:auto;margin:0 0 8px}
.aw table{border-collapse:collapse;font-size:12px;min-width:100%}
.aw th{font-weight:500;color:var(--text-secondary);text-align:left;padding:4px 6px;border-bottom:1px solid var(--border-strong);white-space:nowrap}
.aw td{padding:4px 6px;border-bottom:1px solid var(--border);vertical-align:top}
.aw .r{text-align:right;white-space:nowrap}
.aw .sub{display:block;color:var(--text-muted);font-size:12px}
.aw .p{border-radius:4px;padding:1px 6px;font-size:12px;white-space:nowrap;background:var(--surface-2)}
.aw .p.z{background:var(--bg-danger);color:var(--text-danger)}.aw .p.o{background:var(--bg-warning);color:var(--text-warning)}.aw .p.d{background:var(--bg-success);color:var(--text-success)}
.aw b{font-weight:500}
.aw pre{white-space:pre-wrap;background:var(--surface-2);border-radius:var(--radius);padding:8px;font-size:12px;margin:4px 0 8px}`;

// Wspólne pomocnicze funkcje szablonu (formatowanie jak w pełnym raporcie: pl-PL).
const JS = `var D=JSON.parse(document.getElementById('aw-d').textContent),R=document.getElementById('aw-r');
function h(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function f(n,d){return n==null||isNaN(n)?'–':n.toLocaleString('pl-PL',{minimumFractionDigits:d||0,maximumFractionDigits:d||0})}
function m(n){return n==null||isNaN(n)?'–':n.toLocaleString('pl-PL',{style:'currency',currency:D.waluta||'PLN',minimumFractionDigits:2,maximumFractionDigits:2})}
function pr(n,d){return n==null||isNaN(n)?'–':f(n,d)+'%'}`;

/** Fragment dla show_widget: wspólne style + style skilla, dane JSON, szablon skilla. */
export function fragmentWidgetu({ dane, styl = '', rysuj }) {
    // `<` w JSON-ie zamieniony, żeby tekst z danych nie zamknął znacznika <script>.
    const json = JSON.stringify(dane).replace(/</g, '\\u003c');
    const przed = `<div class="aw"><style>${STYL}${styl}</style><div id="aw-r"></div><script type="application/json" id="aw-d">`;
    const po = `</script><script>(function(){${JS}\n${rysuj}\n})()</script></div>`;
    return { html: przed + json + po, dane: bajty(json), szablon: bajty(przed) + bajty(po) };
}

const kb = (n) => (n / 1024).toFixed(1);

/** Wypisuje fragment dla Claude, który przekazuje go bez zmian do show_widget. */
export function wypiszWidget(widget) {
    const razem = bajty(widget.html);
    console.log(`\n<!-- WIDGET ${kb(razem)} KB (dane ${kb(widget.dane)} KB + szablon ${kb(widget.szablon)} KB): przekaż bez zmian do show_widget -->\n${widget.html}\n<!-- /WIDGET -->`);
}

/** Koniec skryptu: widget (--widget), sam zapis (--nie-otwieraj) albo przeglądarka (domyślnie). */
export function pokazRaport(sciezka, widget, args = {}) {
    if (args.widget) {
        if (widget) wypiszWidget(widget);
        return;
    }
    if (args['nie-otwieraj'] || args.nieOtwieraj) return;
    otworzRaport(sciezka);
}
