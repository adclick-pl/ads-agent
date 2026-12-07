---
name: gads-przeglad-slow-kluczowych
description: >
  Audyt SŁÓW KLUCZOWYCH dodanych do konta Google Ads (HTML). Same liczby, bez oceny AI.
  Trzy panele w dwóch częściach: OBRAZ KONTA (podsumowanie + rozkład typów dopasowania
  bez brandu, główne źródła konwersji) i CO CIĄĆ (kandydaci do wstrzymania, rozbici
  na kampanie, z podziałem „pewne" / „do sprawdzenia" oraz ochroną słów, które w którymś
  z okresów trzymają cel).
  USE WHEN użytkownik prosi o „audyt słów kluczowych", „przegląd słów kluczowych",
  „które słowa wstrzymać", „co przepala w słowach kluczowych",
  „słowa kluczowe na wszystkich kontach", „/gads-przeglad-slow-kluczowych".
  Jedno konto albo wszystkie naraz (--all: raport każdego konta + raport zbiorczy HTML).
  NIE używaj gdy użytkownik pyta o WYSZUKIWANE HASŁA / negatywy (→ `gads-wykluczenia-hasel`)
  ani o SZUKANIE NOWYCH słów kluczowych — inny proces.
  Triggers: „audyt słów kluczowych", „przegląd słów kluczowych", „które słowa wstrzymać",
  „/gads-przeglad-slow-kluczowych".
---

# Skill: gads-przeglad-slow-kluczowych

Audyt **słów kluczowych dodanych do konta** Google Ads. Output: raport HTML + CSV
z kluczami kryteriów kandydatów do wstrzymania (wejście dla `gads-connector`).

Obiektem analizy jest słowo kluczowe, które ktoś do konta **wpisał** — nie hasło, które
je wywołało. To rozróżnienie decyduje o wszystkim innym w tym skillu.

**Założenie: skoro ktoś dodał słowo kluczowe, jest ono zgodne z ofertą.** Dlatego skrypt
nie ocenia dopasowania tematycznego i **nie korzysta z modelu językowego** — ocenia
wyłącznie liczby. Jeden przebieg, ~15–30 s.

**Zasada porządkująca: każdy panel musi prowadzić do działania.** Skill świadomie NIE
pokazuje rzeczy ciekawych, ale bezczynnych — martwych słów (zwykle nic się z nimi nie
da zrobić) ani duplikatów między grupami (to problem struktury konta, nie słów). Przy
dokładaniu czegokolwiek do raportu pytanie brzmi „jaką decyzję z tego podejmę", a nie
„czy to ciekawe".

## Różnica vs `gads-wykluczenia-hasel`

Najczęstsza pomyłka: **„co wykluczyć" to `gads-wykluczenia-hasel`, nie ten skill.**
Wykluczenia dotyczą **haseł wyszukiwania**, które wywołały reklamę — użytkownicy je
wpisali. Tutaj chodzi o **słowa kluczowe**, które dodał operator konta — te się
wstrzymuje albo zawęża dopasowanie, a nie wyklucza.

## KROK 1 — Ustal konto

Konto: alias z `.claude/accounts.json`, nazwa konta z Google Ads albo 10-cyfrowy customer ID (bez listy kont skrypt szuka konta po nazwie).
„Wszystkie konta" → tryb
`--all` (KROK 2a) — wtedy KROK 1,5 i 1,7 pomijasz: konto bez `businessType` w configu
idzie jako leadgen, a raport zbiorczy to i tak tylko lista pewnych do wstrzymania.
Jeśli użytkownik nie podał konta — zapytaj: jedno konto (które?) czy wszystkie. Konta, które widzi login:

```bash
node .claude/skills/gads-connector/scripts/cli.js --action=list-accessible
```

## KROK 1,5 — Ustal typ konta (ecom / leadgen)

Cała ocena słów (poprzeczka: ROAS vs koszt konwersji) zależy od typu konta. Skrypt
przyjmuje go z `--typ` albo z `config.businessType` klienta; bez tego leci fallbackiem
na leadgen z ostrzeżeniem — nie licz na to. **Ustal typ, zanim wywołasz skrypt.**

Sprawdzaj po kolei, kończ na pierwszym pewnym sygnale:

**1,5a. Config klienta.** Jeśli `Konta Google Ads/<alias>/config.json` ma pole `businessType`
(`ecom` / `ecommerce` / `leadgen`) — użyj i idź do KROK 2. Nie sprawdzaj dalej.

**1,5b. Aktywne akcje konwersji na koncie.**

```bash
node .claude/skills/gads-connector/scripts/cli.js \
  --action=list-conversions --account={alias} --json
```

Klasyfikuj po polu `category`:

- **ecom**: `PURCHASE`, `ADD_TO_CART`, `BEGIN_CHECKOUT`, `SUBSCRIBE_PAID`, `STORE_SALE`, `STORE_VISIT`
- **leadgen**: `LEAD`, `SIGNUP`, `PHONE_CALL_LEAD`, `IMPORTED_LEAD`, `SUBMIT_LEAD_FORM`, `BOOK_APPOINTMENT`, `REQUEST_QUOTE`, `CONTACT`, `QUALIFIED_LEAD`, `CONVERTED_LEAD`, `GET_DIRECTIONS`
- **neutralne** (nie decydują): `DEFAULT`, `PAGE_VIEW`, `DOWNLOAD`, `OUTBOUND_CLICK`, `ENGAGEMENT`

Bierz pod uwagę tylko akcje `status=ENABLED` i **primary** (`primaryForGoal=true` jeśli
zwrócone). Jeśli wszystkie decydujące akcje należą do jednej kategorii → mamy typ,
idź do KROK 1,5e. Mieszanka ecom + leadgen albo same neutralne → nie decyduj z API,
idź dalej.

**1,5c. Strona WWW klienta.**

Znajdź URL. Kolejność źródeł:
1. `Konta Google Ads/<alias>/Kontekst/kontekst.md` — jeśli jest, zwykle ma domenę w treści.
2. Ostatecznie odpytaj konto o URL reklamowy:

   ```bash
   node .claude/skills/gads-connector/scripts/cli.js --action=raw-query --account={alias} --json \
     --query="SELECT ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group_ad.status='ENABLED' LIMIT 5"
   ```

WebFetch homepage. Sygnały:

- **ecom**: koszyk, „dodaj do koszyka", checkout, kategorie produktowe, cennik produktów, opcja wysyłki, integracje płatnicze
- **leadgen**: „zapytaj o wycenę", „skontaktuj się", formularz kontaktowy, oferta usługowa bez cen za sztukę, brak sklepu

Wyraźny sygnał w jedną stronę → mamy typ, idź do KROK 1,5e. Strona hybrydowa (sklep +
usługi B2B na osobnych podstronach) → nie decyduj, idź dalej.

**1,5d. Dopytaj użytkownika.** Jednym zdaniem, z podsumowaniem tego, co widziałeś
(„na koncie X akcji ecom / Y leadgen; strona wygląda na Z — ustawić `ecom` czy
`leadgen`?"). Użyj `AskUserQuestion`.

**1,5e. Zapisz typ automatycznie do configu klienta.**

Gdy typ ustaliłeś w tej sesji (nie odczytany z configu w 1,5a), zapisz go na stałe —
przy kolejnych uruchomieniach detekcja się nie powtórzy.

- Jeśli `Konta Google Ads/<alias>/config.json` istnieje: dopisz/nadpisz pole `businessType`.
- Jeśli config nie istnieje, ale folder klienta jest: utwórz `config.json`
  z `{ "businessType": "<typ>" }`.
- Jeśli folderu klienta w ogóle nie ma: utwórz `Konta Google Ads/<alias>/` i `config.json`
  w jednym ruchu.

Poinformuj usera jednym zdaniem, co zapisałeś („ustaliłem `businessType=ecom`
na podstawie X, dopisałem do `Konta Google Ads/<alias>/config.json`"). Nie pytaj o zgodę —
zapis jest bezpieczny (folder klienta i tak powstałby przy zapisie raportu w KROK 2,
a config jest edytowalny).

## KROK 1,7 — Gdy skrypt nie umie sam nazwać folderu

Skrypt sam próbuje kolejno: alias z rejestru → `customer.descriptive_name` → domenę
z `ad_group_ad.final_urls` → najczęstszy niebrandowy token ze słów kluczowych kampanii
Brand. Jeśli **wszystkie 4 źródła zawiodą**, wychodzi **exit code 78** i wypisuje
na stderr sygnały które widział (nazwa konta z API, URL reklam, najczęstsze słowa
w kampanii Brand). NIGDY nie tworzy folderu z surowych cyfr.

Gdy dostaniesz exit 78 — **zapytaj usera** (`AskUserQuestion`) jaką nazwę nadać
folderowi klienta, wklejając do pytania listę zebranych sygnałów jako podpowiedź.
Slug małymi literami, myślniki zamiast spacji, bez polskich znaków. Potem uruchom
ponownie z:

```bash
node .claude/skills/gads-przeglad-slow-kluczowych/scripts/przeglad-slow-kluczowych.js \
  --account={alias|ID} --out="Konta Google Ads/<slug>/Optymalizacja"
```

## KROK 2 — Uruchom

```bash
node .claude/skills/gads-przeglad-slow-kluczowych/scripts/przeglad-slow-kluczowych.js \
  --account={alias} --open
```

`--open` otwiera raport w przeglądarce. Raport otwierasz później tylko przez
`node .claude/skills/gads-przeglad-slow-kluczowych/scripts/otworz.js <plik>` ze **ścieżką wypisaną w logu** — nazwa
folderu klienta może różnić się od aliasu.

Konto bez słów kluczowych (same PMax / Shopping / DSA) kończy się komunikatem
„nie ma czego audytować" i nie generuje pustego raportu.

**Opcje kluczowe** (poza `--account` i `--open`):

- `--typ=ecom|leadgen` — nadpisuje `businessType` z `config.json`. Bez ustawienia
  (ani flagi, ani configu) skrypt wypisze WARN i zakłada leadgen — normalnie typ
  ustala KROK 1,5, zanim tu dojdziesz.
- `--cel-roas=3.5` (ecom) / `--cel-cpa=80` (leadgen) — nadpisuje `targetRoas`/`targetCpa`
  z `config.json`.
- `--out=<folder>` — inny folder zapisu (domyślnie: `Konta Google Ads/{alias}/Optymalizacja`).
- `--accounts-dir=<ścieżka>` — katalog, od którego szukamy `.claude/accounts.json`.

## KROK 2a — Wszystkie konta

```bash
node .claude/skills/gads-przeglad-slow-kluczowych/scripts/przeglad-slow-kluczowych.js --all --open
```

Bierze każde konto z `.claude/accounts.json` (bez konta menedżera), a bez listy kont —
wszystkie włączone konta loginu z Google Ads. Robi dla każdego
pełny raport i CSV jak w KROK 2, a na końcu **raport zbiorczy HTML**
`Konta Google Ads/_raporty/YYYY-MM-DD-slowa-kluczowe.html`. Raport zbiorczy jest
zawsze w HTML — nie składaj go ręcznie w innym formacie.

Raport zbiorczy pokazuje dane wprost, bez klikania w raporty kont: KPI (słowa do
wstrzymania, ich koszt z roku i z 30 dni), uwagi (konta bez propozycji, bez aktywnych
słów, z błędem), potem karta każdego konta z pewnymi kandydatami — kampania, tabela słów
(grupa, rok, 30 dni, powód) i polecenie wstrzymania do skopiowania. Na końcu 25
największych pozycji „do sprawdzenia" ze wszystkich kont w jednej tabeli, bez polecenia.

- `--konta-json=<plik>` — gotowa lista kont zamiast rejestru (`{konta: [{key, id, name,
  currency, loginId, timezone, config, raportyDir}], pominiete: []}`): dla instalacji,
  które trzymają klientów i cele gdzie indziej. `config` = pola z `config.json`,
  `raportyDir` = folder raportu konta.
- `--out=<plik.html>` — inna ścieżka raportu zbiorczego.
- `--connector-cli=<ścieżka>` — ścieżka CLI konektora w poleceniach wstrzymania
  (domyślnie `.claude/skills/gads-connector/scripts/cli.js`).
- `--verbose` — pełny log każdego konta zamiast jednej linii.

Referując wynik (KROK 3), podaj pewne ze wszystkich kont razem: konto, słowo, koszt
roczny, powód. Wstrzymanie (KROK 3,5) — osobno dla każdego konta, po potwierdzeniu.

## KROK 3 — Zreferuj wyniki

Skrypt wypisuje w logu liczniki wszystkich paneli. **Powiedz użytkownikowi, co wyszło,
zamiast odsyłać go do pliku** — zaczynając od tego, co wymaga decyzji.

Gdy konto ma mało ruchu w Search, panele decyzyjne wyjdą puste i **to jest prawidłowy
wynik** — nie ma tam czego optymalizować per słowo. Nie szukaj wtedy na siłę czegoś
do pokazania.

Raport jest dokumentem roboczym operatora. **Skrypt niczego nie modyfikuje w koncie** —
wstrzymania wykonuje w kroku 3,5 konektor `gads-connector`, po potwierdzeniu.

## KROK 3,5 — Zaproponuj wstrzymanie

Obok raportu leży `…-slowa-kluczowe-kandydaci.csv` z kluczami kryteriów
(`adGroupId~criterionId`) — bez nich konektor nie zidentyfikuje słowa.

1. **Zaproponuj listę „pewnych"** — po nazwach, z powodem, w kolejności kosztu rocznego.
   Przeszły twardy sygnał, więc idą do propozycji domyślnie.
2. **O „do sprawdzenia" zapytaj osobno** — czy dorzucić któreś z nich. Nigdy nie
   wciągaj ich do propozycji domyślnie: nazwa listy jest dosłowna, a decyzja wymaga
   kontekstu, którego skrypt nie ma.
3. **Czekaj na wskazanie.** Brak odpowiedzi nie jest zgodą, a „wstrzymaj wszystko"
   dotyczy tylko listy pewnych, chyba że operator powie inaczej.
4. Wstrzymaj potwierdzone — jedno wywołanie, kryteria po przecinku:

   ```bash
   node .claude/skills/gads-connector/scripts/cli.js \
     --action=update-keyword-status --account={alias} \
     --criterion=<adGroupId~criterionId>[,<...>] --status=PAUSED
   ```

   Powyżej kilkunastu pozycji: `--input=mapa.csv` (kolumny `criterion,status`).
   `--dry-run` pokazuje, co poszłoby do API, bez zmiany w koncie.
5. **Wstrzymanie, nie usunięcie.** `PAUSED` zostawia historię i wraca jednym
   `--status=ENABLED`. Usunięte kryterium traci ciągłość danych.
6. Przejdź do KROK 4 — zapis do `status-slowa-kluczowe.md` z liczbami z CSV.

## KROK 4 — Zapisz to, co wstrzymane

Wstrzymanie to jedyna informacja z tego audytu, która ma wartość **po** zamknięciu
raportu: przy rozszerzaniu kierowania trzeba wiedzieć, czego już próbowaliśmy. Konto
pamięta sam status `PAUSED` — nie pamięta liczb ani powodu.

Plik: `Konta Google Ads/{alias}/Optymalizacja/status-slowa-kluczowe.md`. Utwórz z szablonem,
jeśli go nie ma.

**Zapisuj wyłącznie słowa, które operator faktycznie wstrzymał w koncie** — nie
kandydatów z raportu. Plik niekompletny jest nieszkodliwy; plik z niewdrożonymi
wstrzymaniami kłamie. Gdy operator wdroży zmiany w innej sesji, dopisz je wtedy.

Format wpisu (jedna linia, grepowalna po frazie):

    - `[fraza]` · Kampania › Grupa · wstrzymane RRRR-MM-DD — rok: N kl., KOSZT, K konw. (WYNIK vs poprzeczka X) → powód

Dopasowanie w notacji Google Ads: `[ścisłe]`, `"do wyrażenia"`, przybliżone bez
znaczników — to samo słowo w dwóch dopasowaniach to dwie różne decyzje.

Liczby bierz **roczne**, nie z 30 dni — po pół roku miesięczna próbka nic nie mówi.
Powód przepisz z kolumny „Uwagi" raportu, skrócony do jednego zdania.

---

## Konfiguracja klienta

Ścieżka: `Konta Google Ads/{alias}/config.json`. Pole `businessType` ustalane jest przez
KROK 1,5 (przy pierwszym uruchomieniu — jeśli nie ma, skill je wykryje i zapisze).
Pozostałe pola są opcjonalne; poprzeczką bez celów są średnie roczne kampanii.

```json
{
  "businessType": "ecom",
  "targetRoas": 3.5,
  "industry": "sklep ogrodniczy"
}
```

- `businessType`: `ecom` / `ecommerce` / `leadgen`. Ustala go KROK 1,5 (na podstawie
  akcji konwersji + strony, w razie potrzeby pytając usera). Bez tego pola skrypt
  wypisze WARN i pojedzie leadgenem — traktuj to jak sygnał, że KROK 1,5 się nie
  wykonał.
- `targetRoas` (ecom): poprzeczka dla całego konta. Cel ustawiony **w kampanii**
  (tROAS/tCPA ze strategii licytacji) i tak bije cel z configu.
- `targetCpa` (leadgen): jak wyżej, tylko dla kosztu konwersji.
- `industry`: krótki opis do nagłówka raportu.

---

## Zakres danych — co wchodzi do analizy

Dwie reguły decydują o tym, co skrypt w ogóle uzna za materiał. Obie są nieoczywiste
i obie kiedyś dawały złe wyniki.

**1. „Aktywne" znaczy ENABLED na TRZECH poziomach** — słowa, grupy i kampanii. Sam
status słowa nie wystarcza: kryterium bywa ENABLED w kampanii wstrzymanej albo
usuniętej i wtedy nie może się wyświetlić, więc żadna decyzja z tego raportu go nie
dotyczy. Skala problemu bywa duża — na koncie z długą historią wstrzymane słowa
potrafią być **większością** listy.

Ale słowa z kampanii wstrzymanych **są pobierane** i liczą się do **rocznych średnich
kampanii** — to prawdziwy koszt konta i punkt odniesienia ma go uwzględniać. Odcięte
są wyłącznie od paneli proponujących działanie i od KPI panelu 1. W kodzie realizuje
to jedna flaga `kw.aktywne`, policzona raz przy budowie mapy; panele nie mają własnych
warunków statusu.

**2. Konwersje < 0,1 liczą się jako zero** (`PROG_KONWERSJI`). Google atrybuuje
ułamki, więc słowo z setną częścią konwersji pokazywało „0,0 konw." obok
**pięciocyfrowego kosztu konwersji** — liczba formalnie poprawna, w tabeli czytana
jak błąd skryptu. Zerowanie odpala właściwy sygnał („rok bez konwersji") zamiast
wariantu z absurdalną poprzeczką. **Wartość konwersji zostaje nietknięta** — to
realny przychód i jego sumy mają się zgadzać z interfejsem Google Ads.

---

## Co jest w raporcie

Trzy panele w dwóch częściach, każdy zwijany, plus pasek nawigacji z licznikami.
Wszystkie otwarte domyślnie.

**Raport pisany jest dla specjalisty Google Ads.** Nie tłumaczy pojęć branżowych
i nie uzasadnia metody — komentarz zostaje tylko wtedy, gdy niesie liczbę (ile
danych pominięto), zastrzeżenie do wiarygodności metryki albo wskazanie następnego
kroku.

### Obraz konta

**1. Podsumowanie.** Ile słów aktywnych (ENABLED na trzech poziomach), koszt i wynik
30 dni, jaki udział wydatku idzie w słowa bez konwersji. Do tego rozkład typów
dopasowania — liczba słów obok udziału w koszcie i wyniku.

**Dwa ostatnie kafelki to CEL i WYNIK ROCZNY, i stoją obok siebie celowo** — cel bez
wyniku jest deklaracją, wynik bez celu liczbą bez oceny. Gdy celu nie ma w configu,
kafelek mówi wprost, że poprzeczką będą średnie roczne. Wynik roczny to ROAS dla ecom,
koszt konwersji dla leadgen.

Wynik roczny liczony jest **ze słów kluczowych, nie z całego konta**, bo to dokładnie
ta liczba, która staje się poprzeczką przy braku celu. Różnica bywa wielokrotna:
konto leadgen potrafi raportować 1500+ konwersji rocznie, a jego słowa kluczowe 100 —
reszta to PMax i DSA. Dlatego podtytuł podaje wolumen, z którego średnia jest
policzona.

**Rozkład typów liczony jest BEZ KAMPANII BRANDOWYCH** (rozpoznawanych po słowie
„brand" w nazwie); notka nad tabelą mówi, ile słów i ile kosztu pominięto. Brand
siedzi prawie w całości w dopasowaniu ścisłym i ma nieporównywalnie wysoki wynik,
więc wciągnięty do tej tabeli odpowiada na złe pytanie. Tabela ma odpowiadać na
jedno pytanie: czy szersze dopasowania zarabiają na siebie **na ruchu niebrandowym**.

**2. Główne źródła konwersji.** Top 10 wg wyniku (ecom: wartość konwersji,
leadgen: konwersje), **bez kampanii brandowych**. Przed listami do cięcia — żeby
było widać, czego nie ruszać. Brand zawsze wygrywa ranking wyniku, bo to ruch od
ludzi, którzy już znają markę: wypełniłby listę i przykrył to, po co ona jest —
które słowa realnie **pozyskują nowych klientów**.

### Co ciąć

**3. Kandydaci do wstrzymania.** Główny panel. Ocena z **30 dni**, rok obok jako
kontekst.

Dwie listy — „pewne" i „do sprawdzenia" — obie **rozbite na kampanie**, bo decyzję
o wstrzymaniu podejmuje się w kontekście jednej kampanii: każda ma własny cel,
budżet i rolę. Nagłówek sekcji kampanii pokazuje wyłącznie **poprzeczkę tej kampanii
wraz ze źródłem**. Kampanie idą wg kosztu rocznego malejąco — najpierw te, gdzie
stawka jest największa.

| Sygnał | Poziom | Dlaczego |
|---|---|---|
| 30 dni bez konwersji, koszt ≥ 1,5× kosztu konwersji kampanii, min. 5 kliknięć | **do sprawdzenia**, **pewny** gdy rok potwierdza (też zero konwersji) | Miesiąc to za mało danych na samodzielną decyzję |
| Rok bez konwersji, koszt ≥ 3× rocznego kosztu konwersji | **pewny** | Systematyczne przepalanie, którego 30 dni nie zgłosi |
| Rok bez konwersji, koszt 2–3× | **do sprawdzenia** | Przy niskim koszcie konwersji taka kwota uzbiera się przez rok z samej wariancji |
| Konwersje są, ale roczny ROAS < 50% poprzeczki (leadgen: koszt konw. > 2×) | **do sprawdzenia** | Słabe, ale nie zerowe — decyzja zależy od roli słowa |

Słowo trafia do „pewnych", gdy ma **choć jeden pewny sygnał** — trzy niepewne
sygnały to nadal niepewność, więc heurystyki się nie sumują.

**„Pewny" wymaga próby i nie dotyczy brandu.** Pewny sygnał spada do „do sprawdzenia"
(z dopiskiem w powodzie), gdy słowo ma **mniej niż 20 kliknięć w roku**
(`MIN_KLIKNIEC_ROK`) albo jest w kampanii brandowej. Przy drogim kliknięciu słowo
z kilkunastoma kliknięciami przekracza 3× koszt konwersji kampanii, choć przy typowym
współczynniku konwersji brak sprzedaży w takiej próbce niczego nie dowodzi. Wstrzymanie
słowa brandowego to decyzja strategiczna, nie wniosek z liczb.

**Ochrona przez wynik — działa w obie strony i jest CICHYM FILTREM.** Słowo
trzymające cel w **którymkolwiek** okresie znika z list i nigdzie się w raporcie nie
pojawia (licznik zostaje tylko w logu). Każdy okres ma inną przewagę: rok ma więcej
danych, 30 dni ma świeższe.

| Okres broni gdy | Próg | Dlaczego taki |
|---|---|---|
| **rok** trzyma cel, miesiąc słaby | ROAS ≥ 75% poprzeczki · leadgen: koszt konw. ≤ 1,5× | Próbka duża, więc próg łagodny |
| **30 dni** trzyma cel, rok słaby | ROAS ≥ **pełna** poprzeczka · leadgen: koszt konw. ≤ poprzeczka · **min. 1 pełna konwersja** | Próbka mała, więc próg ostry — inaczej jedna szczęśliwa sprzedaż broniłaby słowa |

Kierunek „30 dni broni" chroni słowa, które **właśnie zaczęły dowozić** — bez niego
raport proponował wstrzymanie słów, w których większość rocznych konwersji siedziała
w ostatnich 30 dniach.

**Poprzeczka — hierarchia od najbardziej konkretnej:**

1. **cel ustawiony w kampanii** (tROAS / tCPA ze strategii licytacji),
2. cel konta z `config.json` klienta,
3. średnia roczna kampanii,
4. średnia roczna konta.

**Cel kampanii bije cel konta i to jest kluczowe.** Gdy konto ma jeden cel, a
kampanie własne i niższe, porównywanie słabszej kategorii do celu konta produkuje
listę „do sprawdzenia" złożoną z całej tej kategorii. Słaba kategoria jako całość
to inny problem (struktury konta / budżetów), nie audyt pojedynczych słów.

Raport pokazuje w kolumnie „Uwagi", której poprzeczki użył — `cel kampanii`,
`cel konta`, `śr. roczna kampanii` albo `śr. roczna konta`. Log wypisuje, ile
kampanii ma własny cel.

## Czego świadomie NIE ma

| Temat | Dlaczego wycięty |
|---|---|
| **Martwe słowa** (zero wyświetleń przez rok) | Najdłuższa lista i najmniej decyzyjna. Zwykle nic się z tym nie robi |
| **Duplikaty i kanibalizacja** | To problem **struktury konta**, nie słów kluczowych |
| **Wstrzymane słowa, które kiedyś zarabiały** | Ponowne włączanie to zwykle decyzja o przebudowie konta |
| **Tabela „bronione przez wynik"** | Lista słów, których **nie** wstrzymujemy — panel bez działania. Obrona została jako cichy filtr, licznik widać w logu |
| **Słowa z kampanii wstrzymanych/usuniętych** na listach działań | Nie mogą się wyświetlić, więc żadna decyzja ich nie dotyczy |
| **Quality Score** (alerty, histogram) | Nie odpowiada na pytanie „co zrobić ze słowem" — słowo z niskim QS zostaje w koncie, a pracy wymaga reklama, grupa albo strona docelowa |
| **Potencjał z niedowydanego budżetu** | Odpowiada na „gdzie dołożyć", nie na „co wstrzymać" — inna decyzja i inny moment pracy |
| **Wstrzymywanie hurtem bez potwierdzenia** (kolumna `status` w CSV, „do sprawdzenia" domyślnie) | Sygnały niepewne nie sumują się do decyzji, a wstrzymanie na ślepo cofa się drożej, niż kosztuje potwierdzenie |

## Architektura

- **Warstwa danych** → konektor `gads-connector` (obok tego skilla), przez
  `runRawQuery`. Słowa kluczowe istnieją tylko w kampaniach Search (i Display
  z kierowaniem na hasła), więc wystarczy jedno źródło metryk.
- **Warstwa zapisu** → ten sam konektor, akcja `update-keyword-status` (KROK 3,5).
  Skrypt zostaje bezstanowy i tylko czytający; mutacja jest osobnym, potwierdzonym
  wywołaniem.
- **Lista słów idzie z `ad_group_criterion`, metryki z `keyword_view`** (join po
  `adGroupId~criterionId`). To nie kosmetyka: **`keyword_view` zwraca RÓWNIEŻ
  WYKLUCZAJĄCE słowa kluczowe**. Gdyby lista szła stamtąd, negatywy trafiłyby do
  analizy jako słowa bez wyników — na koncie aktywnie wykluczającym potrafi to
  być znacząca część listy.
- **Cele kampanii** → osobne zapytanie `FROM campaign` o
  `maximize_conversion_value.target_roas`, `target_roas.target_roas`,
  `maximize_conversions.target_cpa_micros`, `target_cpa.target_cpa_micros`.
- **`search_budget_lost_impression_share` NIE ISTNIEJE na poziomie słowa
  kluczowego** — API odrzuca zapytanie (`query_error 49`). Dostępne są tylko
  `search_impression_share` i `search_rank_lost_impression_share`, więc utratę
  przez budżet liczymy jako resztę: `1 − udział − utrata przez ranking`.
- **Średnie kampanii liczone ze słów kluczowych tej kampanii**, nie z całej
  kampanii — dorzucanie ruchu z DSA czy z odbiorców zaburzyłoby punkt odniesienia.
  Fallback na średnią konta jest konieczny, bo kampania bez ani jednej konwersji
  nie ma własnego kosztu konwersji, a to właśnie kampanie przepalające budżet
  w całości.
- **Limit tabel** — 100 wierszy, z informacją o pominięciu i kryterium sortowania.
- **Tryb `--all`: pobieranie równoległe, ocena po kolei.** Waluta jest stanem modułu
  `format.js`, więc pobieranie (4 konta naraz) nie formatuje kwot, a ocena i raport
  konta ustawiają walutę i nie oddają sterowania — inne konto nie wejdzie im w środek.
  Kwoty z kont w różnych walutach raport zbiorczy sumuje osobno dla każdej waluty.
  Raport zbiorczy: `scripts/raport-zbiorczy.js`.
- **Kolor niesie informację, nie dekoruje.** Kolumna wyniku (ROAS / koszt konwersji)
  w panelu 3 jest tintowana względem poprzeczki **tej kampanii**: ≥ cel zielony,
  50–100% żółty, < 50% czerwony. Koszt dostaje pasek skali względem najdroższego
  słowa **całej sekcji** (nie kampanii — inaczej drobna kampania miałaby paski
  tak długie jak kilkanaście razy większa).

### Motyw ciemny — poziomy tła dobiera się jasnością L*, nie kontrastem

Przy ciemnych tłach stała `+0,05` we wzorze na kontrast WCAG zjada różnicę: każde
dwa sąsiednie odcienie wychodzą ~1,1:1, mimo że oko widzi je jako różne. Miernikiem
jest **jasność percepcyjna L\***, cel: **Δ ≈ 5 L\*** między poziomami (bg → karta
→ nagłówek tabeli → sekcja → obramowanie).

Dwie pułapki znalezione pomiarem:

- **Nagłówek raportu musi być JAŚNIEJSZY od tła** w dark (odwrotnie niż w light),
  inaczej znika.
- **`filter: brightness()` działa tylko w jedną stronę.** `brightness(0.97)` na
  hoverze przyciemniało wiersz w OBU motywach, więc w ciemnym podświetlenie gasło
  zamiast rozjaśniać. Zastąpione zmienną `--overlay` nakładaną przez
  `box-shadow: inset` — rgba czarna w light, biała w dark. **Nie wprowadzaj
  `filter: brightness()` z powrotem.**

## Output

- `Konta Google Ads/{alias}/Optymalizacja/YYYY-MM-DD-slowa-kluczowe.html` — raport.
- `Konta Google Ads/{alias}/Optymalizacja/YYYY-MM-DD-slowa-kluczowe-kandydaci.csv` — klucze
  kryteriów kandydatów (`criterion, slowo, dopasowanie, kampania, grupa, poziom,
  klikniecia_rok, koszt_rok, konw_rok, wynik_rok, powod`). Wejście dla KROK 3,5.
  `slowo` w notacji Google Ads (`[ścisłe]`, `"do wyrażenia"`, przybliżone bez
  znaczników).
- `Konta Google Ads/{alias}/Optymalizacja/status-slowa-kluczowe.md` — pamięć wstrzymań,
  pisana ręcznie w KROK 4. **Nieczytana przez skrypt.**

Folder wyjściowy można nadpisać flagą `--out=<folder>`.

Tryb `--all`: raporty kont jak wyżej (albo w `raportyDir` z `--konta-json`) i raport
zbiorczy `Konta Google Ads/_raporty/YYYY-MM-DD-slowa-kluczowe.html`.

## Powiązane

- Konektor danych i mutacji: skill `gads-connector` (obok).
- Wyszukiwane hasła i negatywy: skill `gads-wykluczenia-hasel` (obok) — inny
  obiekt (hasło vs słowo kluczowe).
