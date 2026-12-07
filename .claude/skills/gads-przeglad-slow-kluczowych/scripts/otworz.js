/**
 * otworz.js — otwiera raport HTML w przeglądarce (macOS, Windows, Linux).
 *
 * Samodzielna kopia: identyczny plik leży w każdym skillu z raportem HTML — skill nie
 * importuje go z innego skilla (zasady: `.claude/rules/raporty-html.md` w repo Firma).
 *
 * Windows: przeglądarka domyślna z rejestru (wybór użytkownika dla http), a nie program
 * skojarzony z `.html` — tym bywa Notatnik. Gdy rejestru nie da się odczytać → Edge.
 *
 * W skrypcie:   import { otworzRaport } from './otworz.js';  otworzRaport(sciezka);
 * Z terminala:  node .claude/skills/<skill>/scripts/otworz.js <plik albo adres http>
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// Wartość z rejestru Windows (`reg query`); bez nazwy wartości — wartość domyślna klucza.
function rejestr(klucz, nazwa) {
    try {
        const wynik = execFileSync('reg', ['query', klucz, ...(nazwa ? ['/v', nazwa] : ['/ve'])],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        const m = wynik.match(/REG_(?:EXPAND_)?SZ\s+(.+)/);
        return m ? m[1].trim().replace(/%([^%]+)%/g, (c, z) => process.env[z] ?? c) : null;
    } catch { return null; }
}

// Plik .exe przeglądarki domyślnej, np. ...\chrome.exe; null, gdy nie da się ustalić.
function przegladarkaWindows() {
    const progId = rejestr('HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice', 'ProgId');
    const komenda = progId && rejestr(`HKCR\\${progId}\\shell\\open\\command`);
    const m = komenda && komenda.match(/^"([^"]+)"|^(\S+)/);
    const exe = m && (m[1] || m[2]);
    return exe && /\.exe$/i.test(exe) && existsSync(exe) ? exe : null;
}

function uruchom(cmd, argv) {
    const p = spawn(cmd, argv, { detached: true, stdio: 'ignore', windowsHide: true });
    p.on('error', () => console.log(`   (nie udało się otworzyć automatycznie — otwórz w przeglądarce: ${argv.at(-1)})`));
    p.unref();
}

/** Otwiera plik HTML (ścieżka) albo adres http(s) w przeglądarce. */
export function otworzRaport(cel) {
    const adres = /^https?:\/\//i.test(cel) ? cel : pathToFileURL(resolve(String(cel))).href;
    if (process.platform === 'darwin') return uruchom('open', [adres]);
    if (process.platform === 'win32') {
        const exe = przegladarkaWindows();
        // explorer + protokół microsoft-edge: działa na każdym Windows 10/11 i omija cmd,
        // więc znaki w ścieżce nie są interpretowane.
        return exe ? uruchom(exe, [adres]) : uruchom('explorer.exe', [`microsoft-edge:${adres}`]);
    }
    return uruchom('xdg-open', [adres]);
}

// Uruchomiony wprost: node otworz.js <plik>
const tenPlik = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(resolve(process.argv[1])) === realpathSync(tenPlik)) {
    const cel = process.argv[2];
    if (!cel) { console.error('Użycie: node otworz.js <plik.html albo adres http>'); process.exit(1); }
    if (!/^https?:\/\//i.test(cel) && !existsSync(cel)) { console.error(`Nie ma pliku: ${cel}`); process.exit(1); }
    otworzRaport(cel);
}
