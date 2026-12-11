#!/usr/bin/env node
/**
 * Zgłoszenie błędu albo pomysłu do autorów Ads-Agent. Uruchamiany z korzenia projektu.
 *
 *   node .claude/skills/adsagent-feedback/scripts/feedback.js --action=podglad --wejscie=feedback-wejscie.json
 *   node .claude/skills/adsagent-feedback/scripts/feedback.js --action=wyslij --plik=<ścieżka z podglądu>
 *   node .claude/skills/adsagent-feedback/scripts/feedback.js --action=moje      (tylko Pro: status własnych zgłoszeń)
 *
 * `podglad` czyta JSON { rodzaj, skill, opis, kontekst, mail } z pliku --wejscie (i usuwa ten plik)
 * albo ze standardowego wejścia,
 * sprawdza go, dokłada wersję paczki, system i Node, zapisuje gotowe zgłoszenie w folderze
 * tymczasowym i wypisuje je w całości — to dokładnie to, co poleci. `wyslij` wysyła ten plik
 * bez zmian i go usuwa. Nic nie wychodzi z komputera przed `wyslij`.
 *
 * Adsagent Pro: klucz ADS_AGENT_PRO_KEY z `.env` idzie w nagłówku Authorization (serwer
 * rozpoznaje po nim kupującego), więc mail do odpowiedzi nie jest potrzebny i nie jest wysyłany.
 * Po tym samym kluczu `moje` zwraca status zgłoszeń wysłanych z tej licencji.
 * Klucza skrypt nie wypisuje. Wynik zawsze jako JSON na stdout.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const URL_FEEDBACK = 'https://adsagent.pl/pro-api/feedback.php';
const URL_STATUS = 'https://adsagent.pl/pro-api/feedback-status.php';
// Te same limity sprawdza serwer — tu tylko po to, żeby powiedzieć o nich przed wysłaniem.
const LIMITY = { skill: 80, opis: 5000, kontekst: 1000000, mail: 200 };
const MAKS_BAJTOW = { pro: 1024 * 1024, free: 50 * 1024 };
const RODZAJE = ['blad', 'pomysl'];

const argumenty = Object.fromEntries(
  process.argv.slice(2).map((x) => x.match(/^--([^=]+)(?:=(.*))?$/s)).filter(Boolean).map((m) => [m[1], m[2] ?? true]),
);
const wypisz = (dane) => console.log(JSON.stringify(dane, null, 2));
const root = process.cwd();

function czytajPlik(sciezka) {
  try {
    return fs.readFileSync(path.join(root, sciezka), 'utf8');
  } catch {
    return null;
  }
}

function kluczPro() {
  const m = (czytajPlik('.env') || '').match(/^\s*ADS_AGENT_PRO_KEY\s*=\s*["']?([^"'\s#]+)/m);
  return m ? m[1] : null;
}

function wersjaPaczki() {
  let wersja = 'nieznana';
  try {
    wersja = JSON.parse(czytajPlik('package.json')).version || wersja;
  } catch {}
  try {
    // Pro: wersja z PAKIET.json zainstalowanej paczki (wersja Free + skrót treści).
    const pro = JSON.parse(czytajPlik('.adsagent-pro/pakiet.json'));
    if (pro.wersja) return `${pro.wersja} (Pro)`;
  } catch {}
  return wersja;
}


/** Zwraca gotowe zgłoszenie albo rzuca błąd z komunikatem dla użytkownika. */
export function zbudujZgloszenie(wejscie, { pro }) {
  if (!wejscie || typeof wejscie !== 'object' || Array.isArray(wejscie)) throw new Error('Wejście musi być obiektem JSON.');
  const tekst = (v) => (v == null ? '' : String(v).replace(/\r\n?/g, '\n').trim());
  const z = {
    rodzaj: tekst(wejscie.rodzaj),
    skill: tekst(wejscie.skill),
    opis: tekst(wejscie.opis),
    kontekst: tekst(wejscie.kontekst),
    wersja: wersjaPaczki(),
    system: `${process.platform} ${os.release()} ${process.arch}`, // darwin = macOS, win32 = Windows
    node: process.version,
  };
  if (!RODZAJE.includes(z.rodzaj)) throw new Error('Pole "rodzaj" musi mieć wartość "blad" albo "pomysl".');
  if (!z.opis) throw new Error('Pole "opis" jest puste.');
  if (z.skill && !/^[a-z0-9-]+$/.test(z.skill)) throw new Error('Pole "skill" to sama nazwa skilla, np. gads-connector.');
  // Mail tylko w wersji darmowej — kupującego Pro serwer rozpoznaje po kluczu.
  const mail = tekst(wejscie.mail);
  if (mail && !pro) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) throw new Error('Adres e-mail wygląda na błędny.');
    z.mail = mail;
  }
  for (const [pole, maks] of Object.entries(LIMITY)) {
    if ((z[pole] || '').length > maks) throw new Error(`Pole "${pole}" jest za długie (${z[pole].length} znaków, limit ${maks}). Skróć je.`);
  }
  const maks = pro ? MAKS_BAJTOW.pro : MAKS_BAJTOW.free;
  if (Buffer.byteLength(JSON.stringify(z)) > maks) throw new Error(`Zgłoszenie jest za duże (limit ${pro ? '1 MB' : '50 KB'}). Skróć opis albo kontekst.`);
  return z;
}

async function podglad() {
  // Zgłoszenie z pliku (--wejscie), bo długi heredoc nie mieści się w linii poleceń Windows.
  // Bez --wejscie — ze stdin (składane w całości, żeby nie rozciąć znaków UTF-8 na granicy kawałków).
  let dane;
  if (argumenty.wejscie) {
    if (!fs.existsSync(argumenty.wejscie)) return wypisz({ stan: 'blad', komunikat: `Nie ma pliku ${argumenty.wejscie}.` });
    dane = fs.readFileSync(argumenty.wejscie, 'utf8');
  } else {
    const kawalki = [];
    for await (const kawalek of process.stdin) kawalki.push(Buffer.from(kawalek));
    dane = Buffer.concat(kawalki).toString('utf8');
  }
  let wejscie;
  try {
    wejscie = JSON.parse(dane.replace(/^\uFEFF/, ''));
  } catch {
    return wypisz({ stan: 'blad', komunikat: 'Na wejściu nie ma poprawnego JSON-a.' });
  }
  const pro = Boolean(kluczPro());
  let zgloszenie;
  try {
    zgloszenie = zbudujZgloszenie(wejscie, { pro });
  } catch (e) {
    return wypisz({ stan: 'blad', komunikat: e.message });
  }
  const plik = path.join(os.tmpdir(), `adsagent-feedback-${crypto.randomBytes(4).toString('hex')}.json`);
  fs.writeFileSync(plik, JSON.stringify(zgloszenie, null, 2));
  // Wejście jest już w pliku podglądu; przy błędzie zostaje, żeby je poprawić i powtórzyć.
  if (argumenty.wejscie) fs.rmSync(argumenty.wejscie, { force: true });
  wypisz({ stan: 'podglad', pro, plik, zgloszenie });
}

async function wyslij() {
  const plik = argumenty.plik;
  if (!plik || !fs.existsSync(plik)) return wypisz({ stan: 'blad', komunikat: 'Brak pliku z podglądu — zrób najpierw --action=podglad.' });
  const tresc = fs.readFileSync(plik, 'utf8');
  const klucz = kluczPro();
  const naglowki = { 'Content-Type': 'application/json' };
  if (klucz) naglowki.Authorization = `Bearer ${klucz}`;
  let odp;
  try {
    odp = await fetch(URL_FEEDBACK, { method: 'POST', headers: naglowki, body: tresc });
  } catch (e) {
    return wypisz({ stan: 'blad-sieci', komunikat: `Nie udało się połączyć z serwerem (${e.cause?.code || e.message}). Spróbuj za kilka minut.` });
  }
  let wynik = {};
  try {
    wynik = await odp.json();
  } catch {}
  if (!odp.ok) return wypisz({ stan: 'blad-serwera', kod: odp.status, komunikat: wynik.komunikat || `HTTP ${odp.status}` });
  fs.rmSync(plik, { force: true });
  wypisz({ stan: 'wyslane', numer: wynik.numer });
}

async function moje() {
  const klucz = kluczPro();
  if (!klucz) return wypisz({ stan: 'brak-pro', komunikat: 'Status zgłoszeń jest dostępny w Adsagent Pro (brak ADS_AGENT_PRO_KEY w .env).' });
  let odp;
  try {
    odp = await fetch(URL_STATUS, { method: 'POST', headers: { Authorization: `Bearer ${klucz}` } });
  } catch (e) {
    return wypisz({ stan: 'blad-sieci', komunikat: `Nie udało się połączyć z serwerem (${e.cause?.code || e.message}). Spróbuj za kilka minut.` });
  }
  let wynik = {};
  try {
    wynik = await odp.json();
  } catch {}
  if (!odp.ok) return wypisz({ stan: 'blad-serwera', kod: odp.status, komunikat: wynik.komunikat || `HTTP ${odp.status}` });
  wypisz({ stan: 'ok', zgloszenia: wynik.zgloszenia || [] });
}

// Uruchomiony jako skrypt (test importuje tylko zbudujZgloszenie).
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const akcje = { podglad, wyslij, moje };
  const akcja = akcje[argumenty.action];
  if (!akcja) {
    wypisz({ stan: 'blad', komunikat: 'Użycie: --action=podglad --wejscie=<plik JSON>, --action=wyslij --plik=<ścieżka> albo --action=moje.' });
    process.exitCode = 1;
  } else {
    await akcja();
  }
}
