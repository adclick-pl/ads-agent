/**
 * raport-zbiorczy.js — raport HTML trybu --all: propozycja wstrzymań na wszystkich kontach.
 *
 * Dane są na stronie, nie za odnośnikami: kto otwiera raport zbiorczy, ma z niego od razu
 * zdecydować, co wstrzymać. Układ:
 *  - KPI (ile słów, ich koszt z roku i z 30 dni, ile kont),
 *  - uwagi: konta bez propozycji, bez słów kluczowych, z błędem,
 *  - „Pewne — do wstrzymania": karta konta → kampania → tabela słów z liczbami z roku
 *    i 30 dni oraz powodem, pod tabelą polecenie wstrzymania do skopiowania,
 *  - „Do sprawdzenia": największe pozycje ze wszystkich kont w jednej tabeli — decyzja
 *    operatora, więc bez polecenia; pełne listy w raportach kont.
 */

import { relative, dirname, sep } from 'path';

import { fmt, fmtMoney, fmtPeriod, setCurrency } from './format.js';
import { esc, odmien } from './raport-html.js';
import { motywDomyslny, motywHead, przyciskMotywu, motywSkrypt } from './motyw.js';

// Ile pozycji „do sprawdzenia" pokazujemy zbiorczo (wg kosztu rocznego, ze wszystkich kont).
const TOP_SPRAWDZ = 25;

const CSS = `
:root{--bg:#fff;--fg:#1a1a1a;--muted:#666;--line:#e3e3e3;--card:#f7f7f8;--red:#b91c1c;--accent:#1d4ed8}
[data-theme="dark"]{--bg:#111;--fg:#eee;--muted:#aaa;--line:#333;--card:#1b1b1d;--red:#f87171;--accent:#60a5fa}
body{font-family:-apple-system,system-ui,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg);margin:0;padding:24px 16px;max-width:1200px;margin-inline:auto;line-height:1.45}
h1{font-size:1.5em;margin:0 0 4px} .sub{color:var(--muted);margin-bottom:20px}
.kpi{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:16px 0}
.kpi div{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px} .kpi b{font-size:1.5em;display:block} .kpi .red b{color:var(--red)}
.konto{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0} .konto h3{margin:0 0 4px} .meta{color:var(--muted);font-weight:400;font-size:.85em}
.link{margin:0 0 8px;font-size:.9em} a{color:var(--accent)}
h4{margin:14px 0 6px;font-size:.95em;color:var(--muted)}
.tw{overflow-x:auto} table{width:100%;border-collapse:collapse;font-size:.92em} th,td{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:.85em;color:var(--muted);font-weight:600} .r{text-align:right;white-space:nowrap} .term{font-weight:600} .pow{color:var(--muted);font-size:.92em}
code{font-family:ui-monospace,Menlo,monospace;font-size:.9em}
.copy{display:flex;gap:8px;margin-top:8px} textarea{flex:1;font-family:ui-monospace,Menlo,monospace;font-size:.8em;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:8px;resize:vertical}
button{border:1px solid var(--line);background:var(--bg);color:var(--fg);border-radius:8px;padding:6px 12px;cursor:pointer;align-self:flex-start}
h2{font-size:1.15em;margin:28px 0 8px} ul{padding-left:20px} li{margin:4px 0}
.zero{color:var(--red);font-weight:600}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
`;

// Odnośnik względny — raport zbiorczy i raporty kont przenoszą się razem z folderem projektu.
function link(outputPath, cel) {
    return relative(dirname(outputPath), cel).split(sep).map(encodeURIComponent).join('/');
}

// Kwoty z różnych kont sumujemy tylko w obrębie jednej waluty.
function sumyWalut(pozycje) {
    const m = new Map();
    pozycje.forEach(([waluta, kwota]) => m.set(waluta, (m.get(waluta) || 0) + kwota));
    if (!m.size) return '–';
    return [...m.entries()].map(([waluta, kwota]) => { setCurrency(waluta); return fmtMoney(kwota); }).join(' + ');
}

const suma = (lista, okno) => lista.reduce((s, p) => s + p[okno].cost, 0);
const konw = n => n > 0 ? fmt(n, 1) : '<span class="zero">0</span>';

let licznikPol = 0;
function poleKopiuj(tekst) {
    const id = `c${licznikPol++}`;
    return `<div class="copy"><textarea id="${id}" rows="2" readonly>${esc(tekst)}</textarea><button onclick="cp('${id}',this)">Kopiuj</button></div>`;
}

function kartaKonta(w, outputPath, cli) {
    setCurrency(w.currency);
    const kampanie = new Map();
    w.pewne.forEach(p => { if (!kampanie.has(p.campaign)) kampanie.set(p.campaign, []); kampanie.get(p.campaign).push(p); });
    const tabele = [...kampanie.entries()]
        .sort((a, b) => suma(b[1], 'rok') - suma(a[1], 'rok'))
        .map(([kampania, lista]) => `<h4>${esc(kampania)}</h4><div class="tw"><table>
<tr><th>Słowo kluczowe</th><th>Grupa reklam</th><th class="r">Klik. rok</th><th class="r">Koszt rok</th><th class="r">Konw. rok</th><th class="r">Klik. 30d</th><th class="r">Koszt 30d</th><th>Powód</th></tr>
${lista.map(p => `<tr><td class="term"><code>${esc(p.slowo)}</code></td><td>${esc(p.adGroup)}</td>
<td class="r">${fmt(p.rok.clicks)}</td><td class="r">${fmtMoney(p.rok.cost)}</td><td class="r">${konw(p.rok.conv)}</td>
<td class="r">${fmt(p.d30.clicks)}</td><td class="r">${fmtMoney(p.d30.cost)}</td><td class="pow">${esc(p.powod)}</td></tr>`).join('\n')}
</table></div>`).join('\n');
    const polecenie = `node ${cli} --action=update-keyword-status --account=${w.key} `
        + `--criterion=${w.pewne.map(p => p.criterion).join(',')} --status=PAUSED --commit`;
    return `<section class="konto"><h3>${esc(w.name)} <span class="meta">${fmt(w.pewne.length)} ${odmien(w.pewne.length, 'słowo', 'słowa', 'słów')}`
        + ` · ${fmtMoney(suma(w.pewne, 'rok'))} / rok · ${fmtMoney(suma(w.pewne, 'd30'))} / 30 dni</span></h3>
<p class="link"><a href="${link(outputPath, w.raport)}">Pełny raport konta →</a></p>
${tabele}
<h4>Wstrzymanie (bez <code>--commit</code> — tylko symulacja)</h4>${poleKopiuj(polecenie)}
</section>`;
}

function tabelaDoSprawdzenia(ok) {
    const wszystkie = ok.flatMap(w => (w.doSprawdzenia || []).map(p => ({ ...p, konto: w.name, currency: w.currency })))
        .sort((a, b) => b.rok.cost - a.rok.cost);
    if (!wszystkie.length) return '<p class="sub">Brak.</p>';
    const wiersze = wszystkie.slice(0, TOP_SPRAWDZ).map(p => {
        setCurrency(p.currency);
        return `<tr><td>${esc(p.konto)}</td><td class="term"><code>${esc(p.slowo)}</code><div class="pow">${esc(p.campaign)} › ${esc(p.adGroup)}</div></td>
<td class="r">${fmt(p.rok.clicks)}</td><td class="r">${fmtMoney(p.rok.cost)}</td><td class="r">${konw(p.rok.conv)}</td>
<td class="r">${fmt(p.d30.clicks)}</td><td class="r">${fmtMoney(p.d30.cost)}</td><td class="pow">${esc(p.powod)}</td></tr>`;
    }).join('\n');
    return `<p class="sub">${fmt(Math.min(TOP_SPRAWDZ, wszystkie.length))} największych z ${fmt(wszystkie.length)} wg kosztu rocznego. Sygnał niepewny — decyzja wymaga kontekstu konta, więc bez polecenia wstrzymania. Pełne listy w raportach kont.</p>
<div class="tw"><table>
<tr><th>Konto</th><th>Słowo kluczowe</th><th class="r">Klik. rok</th><th class="r">Koszt rok</th><th class="r">Konw. rok</th><th class="r">Klik. 30d</th><th class="r">Koszt 30d</th><th>Powód</th></tr>
${wiersze}
</table></div>`;
}

export function buildZbiorczy({ wyniki, pominiete = [], outputPath, cli = '.claude/skills/gads-connector/scripts/cli.js' }) {
    licznikPol = 0;
    // Konto ze słowami tylko w kampaniach wstrzymanych nie ma czego wstrzymywać — dla raportu
    // to to samo co konto bez słów kluczowych.
    const ok = wyniki.filter(w => w.status === 'ok' && w.aktywne);
    const bezSlow = wyniki.filter(w => w.status === 'brak-slow' || (w.status === 'ok' && !w.aktywne));
    const zPewnymi = ok.filter(w => w.pewne.length).sort((a, b) => suma(b.pewne, 'rok') - suma(a.pewne, 'rok'));
    const pewne = zPewnymi.flatMap(w => w.pewne.map(p => ({ ...p, currency: w.currency })));
    const bledy = wyniki.filter(w => w.status === 'blad');
    const okres = ok[0]?.dates;
    const nazwy = lista => lista.map(w => esc(w.name)).sort((a, b) => a.localeCompare(b, 'pl')).join(', ');

    const uwagi = [
        ok.filter(w => !w.pewne.length).length
            && `<li><strong>Bez pewnych do wstrzymania:</strong> ${nazwy(ok.filter(w => !w.pewne.length))}.</li>`,
        bezSlow.length
            && `<li><strong>Bez aktywnych słów kluczowych</strong> (PMax / Shopping / DSA albo kampanie Search wstrzymane): ${nazwy(bezSlow)}.</li>`,
        ...bledy.map(w => `<li><strong>${esc(w.name)}</strong> — błąd pobierania: ${esc(w.blad)}</li>`),
        pominiete.length && `<li><strong>Pominięte:</strong> ${esc(pominiete.join(', '))}.</li>`,
    ].filter(Boolean).join('\n');

    const body = `<div class="top"><h1>Słowa kluczowe — propozycja wstrzymań</h1>${przyciskMotywu()}</div>
<div class="sub">${new Date().toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' })}`
        + `${okres ? ` · rok: ${fmtPeriod(okres.days365.start, okres.days365.end)} · 30 dni: ${fmtPeriod(okres.days30.start, okres.days30.end)}` : ''}`
        + ` · ${fmt(wyniki.length)} ${odmien(wyniki.length, 'konto', 'konta', 'kont')} · <strong>nic nie wstrzymane — czeka na akceptację</strong></div>
<div class="kpi">
<div class="red"><b>${fmt(pewne.length)}</b>${odmien(pewne.length, 'słowo', 'słowa', 'słów')} do wstrzymania</div>
<div><b>${sumyWalut(pewne.map(p => [p.currency, p.rok.cost]))}</b>ich koszt z roku (bez konwersji)</div>
<div><b>${sumyWalut(pewne.map(p => [p.currency, p.d30.cost]))}</b>ich koszt z 30 dni</div>
<div><b>${fmt(zPewnymi.length)}</b>${odmien(zPewnymi.length, 'konto', 'konta', 'kont')} z propozycjami</div>
<div><b>${fmt(ok.reduce((s, w) => s + w.aktywne, 0))}</b>aktywnych słów sprawdzonych</div>
<div><b>${fmt(ok.reduce((s, w) => s + w.sprawdz, 0))}</b>do sprawdzenia</div>
</div>
${uwagi ? `<h2>Uwagi</h2><ul>${uwagi}</ul>` : ''}
<h2>Pewne — do wstrzymania</h2>
${zPewnymi.length ? zPewnymi.map(w => kartaKonta(w, outputPath, cli)).join('\n') : '<p class="sub">Na żadnym koncie nie ma pewnych kandydatów do wstrzymania.</p>'}
<h2>Do sprawdzenia — największe pozycje</h2>
${tabelaDoSprawdzenia(ok)}
<p class="sub" style="margin-top:28px">Wygenerowano ${new Date().toLocaleString('pl-PL')} · skill <code>gads-przeglad-slow-kluczowych</code> (--all) · dane: Google Ads API</p>`;

    return `<!doctype html><html lang="pl" data-theme="${motywDomyslny()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${motywHead()}
<title>Słowa kluczowe — zbiorczo</title>
<style>${CSS}</style></head>
<body>${body}
<script>
function cp(id, btn) {
  const t = document.getElementById(id); t.select();
  navigator.clipboard.writeText(t.value).then(() => { btn.textContent = 'Skopiowano'; setTimeout(() => btn.textContent = 'Kopiuj', 1500); });
}
</script>
${motywSkrypt()}
</body></html>`;
}
