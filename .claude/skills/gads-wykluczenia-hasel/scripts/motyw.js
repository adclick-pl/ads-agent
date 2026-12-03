/**
 * motyw.js — jasny/ciemny motyw raportu HTML i przełącznik.
 *
 * Samodzielna kopia: identyczny plik leży w każdym skillu z raportem HTML — skill nie
 * importuje motywu z innego skilla (zasady: `.claude/rules/raporty-html.md` w repo Firma).
 * Domyślnie jasny; zmienna środowiskowa ADSAGENT_MOTYW=dark → ciemny. Wybór kliknięty
 * w raporcie przeglądarka pamięta pod jednym kluczem, wspólnym dla wszystkich raportów.
 *
 * Użycie w raporcie:
 *   <html lang="pl" data-theme="${motywDomyslny()}">
 *   <head> … ${motywHead()} <style>…</style> …
 *   w nagłówku: ${przyciskMotywu()}
 *   na końcu <body>: ${motywSkrypt()}
 * Kolory w zmiennych CSS: jasne na :root, ciemne pod [data-theme="dark"].
 */

const KLUCZ = 'adsagent-motyw';

export const motywDomyslny = () => (process.env.ADSAGENT_MOTYW === 'dark' ? 'dark' : 'light');

// <head>, przed <style>: motyw ustawiony, zanim strona się narysuje (bez mignięcia).
export const motywHead = () => `<script>(function(){var m='${motywDomyslny()}';try{m=localStorage.getItem('${KLUCZ}')||m}catch(e){}document.documentElement.dataset.theme=m})()</script>`;

// Przycisk w nagłówku raportu; podpis ustawia motywSkrypt().
export const przyciskMotywu = () => '<button type="button" class="theme-toggle" data-motyw>Motyw</button>';

// Koniec <body>: klik przełącza i zapisuje wybór; zdarzenie „storage” przełącza inne
// otwarte raporty (np. ramki panelu klienta) bez przeładowania.
export const motywSkrypt = () => `<script>(function(){var h=document.documentElement,K='${KLUCZ}';
function opisz(){document.querySelectorAll('[data-motyw]').forEach(function(b){b.textContent=h.dataset.theme==='dark'?'☀︎ Tryb jasny':'☾ Tryb ciemny'})}
document.addEventListener('click',function(e){if(!e.target.closest||!e.target.closest('[data-motyw]'))return;h.dataset.theme=h.dataset.theme==='dark'?'light':'dark';try{localStorage.setItem(K,h.dataset.theme)}catch(x){}opisz()});
window.addEventListener('storage',function(e){if(e.key===K&&e.newValue){h.dataset.theme=e.newValue;opisz()}});
opisz()})()</script>`;
