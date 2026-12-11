/**
 * odpowiedz.js — odpowiedź skilla w czacie: tabele markdown z kandydatami i rekomendacjami.
 *
 * Raport HTML (raport-html.js) rekomendacji nie pokazuje — to osobne wyjście. Rekomendacje
 * Claude zapisuje przed drugim przebiegiem w `-negatives.json`, pole `rekomendacje`:
 *   [{ term, kampania?, decyzja: "Wyklucz"|"Zostaw"|"Do decyzji", negatyw?, uzasadnienie }]
 */

import { fmtMoney } from './format.js';

const DECYZJE = { wyklucz: 'Wyklucz', zostaw: 'Zostaw', 'do decyzji': 'Do decyzji' };
const SLOWO_KLUCZOWE = 'Hasło jest słowem kluczowym tej kampanii — wykluczenie je zabije; decyzja należy do człowieka';

/**
 * Dokleja do kandydatów rekomendację Claude (`c.rekomendacja`). Wpis z `kampania` wygrywa
 * z wpisem bez niej. Hasło z werdyktem AI („negative”) bez osobnej rekomendacji dostaje „Wyklucz”.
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

const opisRekomendacji = (r) => `${r.decyzja}${r.decyzja === 'Wyklucz' ? ` ${r.negatyw || 'w dopasowaniu ścisłym'}` : ''}`;

// Jedno zdanie przy decyzji: uzasadnienie rekomendacji, a bez niego powody ze skryptu.
function zdanie(c) {
    if (c.rekomendacja?.uzasadnienie) return c.rekomendacja.uzasadnienie;
    return [...(c.jestSlowemKluczowym ? [SLOWO_KLUCZOWE] : []), ...c.reasons.map(r => r.text)].join('; ');
}

// Komórka tabeli markdown: `|` i nowe linie rozbiłyby wiersz.
const komorka = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

const powod = (c) => (c.rekomendacja ? `${opisRekomendacji(c.rekomendacja)} — ` : '') + zdanie(c);

/**
 * „Pewne”, potem „Do sprawdzenia”, w każdej części podnagłówek na kampanię (kampanie
 * z kandydatami, jak w raporcie) i tabela: słowo kluczowe | koszt 30 dni | powód.
 * Wszystkie hasła, bez przycinania; kampania bez haseł w danej części — „brak”.
 */
export function odpowiedzMarkdown({ kampanie }) {
    const zKandydatami = kampanie.filter(k => k.pewne.length || k.doSprawdzenia.length);
    if (!zKandydatami.length) return 'Żadna kampania nie ma kandydatów do wykluczenia.\n';
    const czesc = (tytul, pole) => [`## ${tytul}`, '', ...zKandydatami.flatMap(k => [
        `### ${komorka(k.camp)}`, '',
        ...(k[pole].length
            ? ['| Słowo kluczowe | Koszt (30 dni) | Powód |', '|---|---:|---|',
                ...k[pole].map(c => `| ${komorka(c.row.term)} | ${fmtMoney(c.row.cost)} | ${komorka(powod(c))} |`)]
            : ['brak']),
        '',
    ])];
    return [...czesc('Pewne', 'pewne'), ...czesc('Do sprawdzenia', 'doSprawdzenia')].join('\n').trimEnd() + '\n';
}
