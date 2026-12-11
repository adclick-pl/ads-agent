---
name: google-auth
description: >
  Wspólne logowanie do Google dla wszystkich konektorów paczki (Google Ads, GA4,
  Search Console, Merchant Center, Tag Manager, Gmail, Kalendarz, Arkusze). Jeden
  token na konto Google, nazwany e-mailem, którym faktycznie się zalogowano — kilka
  kont Google działa obok siebie i nic się nie nadpisuje. USE WHEN konektor zgłasza
  brak zgody, `invalid_grant`, „nie jest autoryzowane”, trzeba dodać drugie konto
  Google, dołożyć usługę do konta albo sprawdzić, które konta są podłączone.
  Triggers: "google-auth", "autoryzacja Google", "invalid_grant", "token wygasł",
  "dodaj konto Google", "drugie konto Google", "jakie konta są podłączone".
---

# google-auth

Jeden magazyn tokenów dla wszystkich konektorów. `CLI=.claude/skills/google-auth/scripts/cli.js`
(ścieżka względem katalogu paczki).

## Jak to działa

- **Jeden token na konto Google**: `~/.ads-agent/google/<email>.json`. E-mail pochodzi
  z odpowiedzi Google (`id_token`), nie z tego, kim „miałeś” się zalogować — zalogowanie
  się innym kontem tworzy drugi plik, a nie nadpisuje pierwszego.
- **Usługi dokłada się do tokena**: link dla znanego konta prosi o jego dotychczasowe
  usługi plus nową, więc zgoda na GA4 dla konta, które ma już Ads, daje jeden token z oboma
  (samo `include_granted_scopes` Google nie zawsze dokłada wcześniejsze zgody). Gdyby nowa
  zgoda obejmowała mniej usług niż dotychczasowy token, stary zostaje.
- **Wybór konta przy zapytaniu**: jawne `--account`/`--profile` (e-mail albo etykieta)
  → `GOOGLE_ACCOUNT` w `.env` → jedyne konto z daną usługą → konto domyślne (★).
  W `.claude/accounts.json` klient może mieć `googleAccount` (wszystkie usługi) albo
  `ga4Profile` / `gscProfile` (tylko ta usługa).
- **Klient OAuth**: `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` → `GADS_CLIENT_ID`/`GADS_CLIENT_SECRET`
  (`.env`) → `~/google-ads.yaml`. Jeden klient na instalację.
- **Eksporty**: kopie tokena dla narzędzi, które czytają plik same (np. `~/google-ads.yaml`
  dla biblioteki python google-ads). Odświeżane po każdej autoryzacji. Bez konfiguracji —
  tylko `~/google-ads.yaml`, jeśli istnieje. Lista w `~/.ads-agent/google/_config.json`
  → `exports` (typy `google-ads-yaml`, `oauth-token-json`).

## Autoryzacja (agent prowadzi, użytkownik tylko klika)

```bash
node "$CLI" --action=listen --timeout=900          # NAJPIERW, W TLE (musi przeżyć turę)
node "$CLI" --action=auth --services=all           # link dla użytkownika
node "$CLI" --action=auth --services=ga4 --account=ktos@example.com   # dołóż usługę do konta
```

Usługi: `ads, ga4, gsc, gmc, gtm, gmail, calendar, sheets, docs` albo `all`. Poza `all` jest
`gsc-write` (zgłaszanie map witryny w Search Console) — dokładasz ją jawnie, np.
`--services=gsc-write --account=ktos@example.com`. Jeden nasłuch obsłuży
każdy link; drugi `listen`, gdy pierwszy działa, tylko to zgłosi. Po kliknięciu nasłuch
wypisze konto, usługi i eksporty.

Na ekranie „Google nie zweryfikował tej aplikacji” → **Zaawansowane → Przejdź do…**, potem
zaznacz wszystkie checkboxy.

## Stan i porządki

```bash
node "$CLI" --action=status --check                # konta, usługi, czy tokeny działają
node "$CLI" --action=set-default --account=<email> # konto domyślne (★)
node "$CLI" --action=label --account=<email> --label=<nazwa>
node "$CLI" --action=test --service=ga4 [--account=…]
node "$CLI" --action=sync-exports
```

## Tokeny wygasające co 7 dni

Jeśli `status` pokazuje „token wygaśnie …”, aplikacja OAuth jest w trybie „Testing”
(odbiorcy External). Tak zostaje — aplikacji nie publikujemy, bo publikacja wymaga strony
głównej i polityki prywatności. Aplikacja Internal (konto Google Workspace) tokenów nie wygasza.

Po wygaśnięciu konektor (np. `gads-connector`) zgłasza `INVALID_GRANT` z komunikatem
„Logowanie konta Google … wygasło i wystarczy je odnowić” i gotową komendą
`--action=auth … --account=<email>`. To rutynowe odnowienie, nie awaria. Wtedy:

1. Powiedz użytkownikowi jednym zdaniem, że logowanie do Google wygasło i trzeba je odnowić.
2. Od razu uruchom `listen` w tle, potem komendę `auth` z komunikatu, i podaj link.
3. Przypomnij: na ekranie zgód zaznacz wszystkie pola (Google bywa, że zostawia je odznaczone).
4. Po kliknięciu wróć do przerwanego zadania.

Nie opisuj tego jako błędu ani awarii i nie szukaj obejść innym połączeniem (np. innym
serwerem MCP Google Ads) — jedyną drogą jest odnowienie logowania.

Tak samo postępujesz, gdy token unieważni zmiana hasła (tokeny z Gmailem), cofnięcie dostępu
albo 6 miesięcy bez użycia.

## Użycie w kodzie

```js
import { getAccessToken, getCredentials } from '../../google-auth/scripts/tokens.js';
const { accessToken, email } = await getAccessToken('ga4', account);      // REST + fetch
const { clientId, clientSecret, refreshToken } = getCredentials('ads');   // biblioteki
```

CommonJS (Node 22+): `require('<ścieżka>/tokens.js')`. Błędy mają `code`: `NO_ACCOUNT`,
`NO_SCOPE`, `AMBIGUOUS`, `INVALID_GRANT`, `CLIENT_MISMATCH`, `CONFIG`.
