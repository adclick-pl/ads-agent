---
name: gads-wykluczenia-hasel
description: >
  Znajduje wykluczające słowa kluczowe (negatywy) dla konta Google Ads. Raport HTML
  z dwiema listami: „Pewne — do wykluczenia" i „Do sprawdzenia", oba ze statystykami
  z 30 dni i kontekstem rocznym, plus lista gotowa do wklejenia w Google Ads. Łączy
  sygnały liczbowe (koszt bez konwersji, rok bez konwersji, dopasowanie do słów
  kluczowych) z oceną AI, która zna ofertę klienta.
  USE WHEN użytkownik prosi o "wykluczenia", "negatywy", "wykluczające słowa kluczowe",
  "co wykluczyć", "hasła do wykluczenia", "negative keywords", "na czym przepalam budżet",
  "/gads-wykluczenia-hasel", albo podaje konto i prosi o listę negatywów.
  NIE używaj gdy użytkownik chce ogólny przegląd skuteczności konta, raport dla klienta
  ani wykluczeń miejsc docelowych — ten skill robi wyłącznie listę wykluczających
  słów kluczowych.
  Triggers: "wykluczenia", "negatywy", "wykluczające słowa kluczowe", "co wykluczyć",
  "negative keywords", "/gads-wykluczenia-hasel"
---

# Skill: gads-wykluczenia-hasel

Jedno zadanie: **powiedzieć, które wyszukiwane hasła wykluczyć z konta Google Ads** —
i pokazać, na jakiej podstawie. Output: raport HTML z dwiema listami + lista do
skopiowania. Skrypt **tylko czyta** konto; wykluczenia dodaje człowiek.

Wersja publiczna (lead magnet) przeglądu haseł. Świadomie **nie ma tu**: TOP-ów haseł
konta i kampanii, paneli „wszystkie hasła", motywów n-gramowych, propozycji nowych
słów kluczowych ani miejsc docelowych. Kto potrzebuje pełnego przeglądu — patrz
tabela niżej.

## Co robi, a czego nie

**Robi:** znajduje wyszukiwane hasła, na które konto przepala budżet, i dzieli je na te
z twardym dowodem i te wymagające decyzji człowieka. Do każdego podaje powód i liczby.

**Nie robi:** nie pokazuje TOP-ów haseł, motywów, propozycji nowych słów kluczowych ani
wykluczeń miejsc docelowych. Nie zmienia niczego na koncie — wykluczenia dodajesz sam.

---

## KROK 1 — Ustal konto

Jeśli użytkownik nie podał, zapytaj. Konto: alias z `.claude/accounts.json`, nazwa konta z Google Ads albo 10-cyfrowy customer ID
(bez listy kont skrypt szuka konta po nazwie).

```bash
node ".claude/skills/gads-wykluczenia-hasel/scripts/wykluczenia-hasel.js" --account=1234567890
```

Masz narzędzie `show_widget` (aplikacja Claude na komputer, claude.ai)? Dodaj `--widget` —
w obu przebiegach (patrz „Pokaż raport” w KROK 3).

Uruchamiaj z korzenia pakietu (tam, gdzie `package.json`) — wtedy skrypt sam znajdzie
`.claude/accounts.json`. Raport trafia do `Konta Google Ads/{alias}/Optymalizacja/`, opis oferty
czytany jest z `Konta Google Ads/{alias}/Kontekst/kontekst.md`, a cele z `Konta Google Ads/{alias}/config.json`.
Obie ścieżki zmieniają flagi `--out` i `--kontekst`; pełna lista flag jest na końcu.

Skrypt **tylko czyta** konto — nie potrzebuje uprawnień do zmian i niczego nie modyfikuje.

## KROK 1,5 — Ustal typ konta (ecom / leadgen)

Poprzeczka oceny haseł zależy od typu: ecom → ROAS, leadgen → koszt konwersji. Skrypt
przyjmuje typ z `--typ` albo `config.businessType` klienta; bez tego leci fallbackiem
na leadgen z WARN — nie licz na to. **Ustal typ, zanim wywołasz skrypt.**

Sprawdzaj po kolei, kończ na pierwszym pewnym sygnale:

**1,5a. Config klienta.** Jeśli `Konta Google Ads/<alias>/config.json` ma pole `businessType`
(`ecom` / `ecommerce` / `leadgen`) — użyj i idź do KROK 2.

**1,5b. Aktywne akcje konwersji na koncie.**

```bash
node .claude/skills/gads-connector/scripts/cli.js \
  --action=list-conversions --account={alias} --json
```

Klasyfikuj po polu `category` (tylko akcje `status=ENABLED` i primary):

- **ecom**: `PURCHASE`, `ADD_TO_CART`, `BEGIN_CHECKOUT`, `SUBSCRIBE_PAID`, `STORE_SALE`, `STORE_VISIT`
- **leadgen**: `LEAD`, `SIGNUP`, `PHONE_CALL_LEAD`, `IMPORTED_LEAD`, `SUBMIT_LEAD_FORM`, `BOOK_APPOINTMENT`, `REQUEST_QUOTE`, `CONTACT`, `QUALIFIED_LEAD`, `CONVERTED_LEAD`, `GET_DIRECTIONS`
- **neutralne** (nie decydują): `DEFAULT`, `PAGE_VIEW`, `DOWNLOAD`, `OUTBOUND_CLICK`, `ENGAGEMENT`

Wszystkie decydujące akcje w jednej kategorii → mamy typ, idź do 1,5e. Mieszanka albo
same neutralne → dalej.

**1,5c. Strona WWW klienta.** URL bierz z `Konta Google Ads/<alias>/Kontekst/kontekst.md`, a jak
nie ma:

```bash
node .claude/skills/gads-connector/scripts/cli.js --action=raw-query --account={alias} --json \
  --query="SELECT ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group_ad.status='ENABLED' LIMIT 5"
```

WebFetch homepage. Ecom: koszyk, checkout, kategorie produktowe, „dodaj do koszyka".
Leadgen: „zapytaj o wycenę", formularz kontaktowy, oferta usługowa, brak sklepu.
Jasny sygnał → mamy typ. Hybryda → dalej.

**1,5d. Dopytaj usera** (AskUserQuestion) jednym zdaniem z podsumowaniem tego,
co widziałeś na koncie i stronie.

**1,5e. Zapisz typ automatycznie do configu.** Gdy ustaliłeś typ w tej sesji
(nie odczytany w 1,5a), zapisz go na stałe do `Konta Google Ads/<alias>/config.json`
(pole `businessType`). Utwórz plik i folder klienta, jeśli nie istnieją. Bez pytania
o zgodę — zapis jest bezpieczny, a przy kolejnym uruchomieniu detekcja się nie
powtórzy. Poinformuj usera jednym zdaniem, co zapisałeś.

## KROK 1,7 — Gdy skrypt nie umie sam nazwać folderu

Skrypt sam próbuje kolejno: alias z rejestru → `customer.descriptive_name` → domenę
z `ad_group_ad.final_urls` → najczęstszy niebrandowy token ze słów kluczowych kampanii
Brand. Jeśli **wszystkie 4 źródła zawiodą**, wychodzi **exit code 78** i wypisuje
na stderr sygnały które widział. NIGDY nie tworzy folderu z surowych cyfr.

Gdy dostaniesz exit 78 — **zapytaj usera** (`AskUserQuestion`) jaką nazwę nadać
folderowi klienta, wklejając do pytania listę zebranych sygnałów jako podpowiedź.
Slug małymi literami, myślniki zamiast spacji, bez polskich znaków. Potem uruchom
ponownie z `--out="Konta Google Ads/<slug>/Optymalizacja"`.

## KROK 2 — Przepływ (dwuprzebiegowy)

Ocena haseł niepewnych (warstwa 3b) **nie idzie przez płatne API**. Skrypt zapisuje je
do pliku, **oceniasz je Ty w głównym wątku**, drugi przebieg wciąga wynik.

**Podział pracy**

| Zadanie | Kto |
|---|---|
| Ocena haseł, decyzja o wykluczeniu, `pewnosc`, zapis `-negatives.json` | **główny wątek** |
| Aktualizacja `status-kierowanie.md` i `kontekst.md` | **główny wątek** |
| SERP-check 50 najdroższych haseł (`serpCheck: true`) | **5 subagentów po 10 haseł, równolegle** |
| Sprawdzenie, co klient ma w ofercie (drzewo kategorii sklepu) | **1 subagent, w tej samej wiadomości** |

Do subagentów idzie **wyłącznie zbieranie materiału** — SERP-check i przegląd oferty.
Jedno i drugie to kilkadziesiąt tysięcy tokenów jednorazowych wyników, bezwartościowych
po podjęciu decyzji. Decyzja zostaje w głównym wątku, bo tam jest rozmowa z użytkownikiem
(ustalenia, których nie ma w `kontekst.md`), tam widać rozumowanie i tam można je
zakwestionować, zanim hasło trafi na listę wykluczeń.

Wszystkie 6 subagentów spawnuj **w jednej wiadomości** — całość zajmuje wtedy tyle, co
najwolniejszy z nich (~2 min), zamiast sumy.

### Przebieg 1 — uruchom skrypt

Skrypt generuje raport (na razie z samych sygnałów liczbowych) i zapisuje w folderze
raportu:

| Plik | Co to |
|---|---|
| `{data}-wykluczenia.html` | raport |
| `{data}-wykluczenia-uncertain.json` | hasła do oceny + cały kontekst potrzebny do decyzji |
| `kontekst.md` | opis oferty (szablon przy pierwszym uruchomieniu) |
| `status-kierowanie.md` | pamięć między rundami (szablon przy pierwszym uruchomieniu) |

**Jeśli `kontekst.md` powstał pusty — zatrzymaj się i uzupełnij go**, zanim zaczniesz
oceniać hasła. To jedna rzecz, która najmocniej decyduje o jakości wyniku: bez opisu
oferty ocena jest zgadywaniem z nazwy konta. Zbierz treść z rozmowy z użytkownikiem
i z `WebFetch` strony klienta, wypełnij sekcje, pokaż użytkownikowi do potwierdzenia,
dopiero potem oceniaj. Frontmatter (`typ`, `celRoas`, `branza`) też wypełnij —
`typ` decyduje, czy ocena idzie po ROAS, czy po koszcie konwersji.

### Ocena — jeśli `terms` niepuste

Plik `-uncertain.json` zawiera wszystko, czego potrzebujesz: **cały `kontekst.md`**,
**`statusKierowania`** (pamięć z poprzednich rund), pole `instrukcja` oraz listę `terms`
posortowaną **wg kosztu malejąco** — każde hasło z `kampanie`, `impressions`, `clicks`,
`cost`, flagą `serpCheck` i ewentualnym `znaneZeStatusu`.

Hasło występuje w pliku **raz**, a metryki są **zsumowane po wszystkich jego kampaniach**
— to koszt decyduje o kolejności i o przydziale sprawdzeń SERP. Pole `kampanie` mówi,
gdzie hasło się pokazało: oceniaj je wobec celu tej kampanii, jeśli kontekst go opisuje,
a nie tylko wobec całej oferty.

1. **Przeczytaj** `{data}-wykluczenia-uncertain.json` razem z `kontekst` i `statusKierowania`.

2. **Sprawdź, co klient FAKTYCZNIE ma w ofercie** — jednym subagentem, równolegle z SERP-checkiem
   (poniżej). Zadanie: `WebFetch` strony klienta, wypisz drzewo kategorii i rozstrzygnij
   `jest` / `nie ma` / `nie ustalono` dla konkretnych rzeczy, które pojawiły się w hasłach
   spoza rdzenia oferty. Wynik dopisz do `kontekst.md` i do „Ustalenia o ofercie".

   **SERP tego nie zastąpi.** SERP mówi, czego szuka użytkownik; oferta mówi, czy to masz —
   i to drugie rozstrzyga. Realny przypadek (sklep z odzieżą dziecięcą): SERP dla `karuzela
   do łóżeczka` (5 wariantów hasła, 83 zł/mies.) i `torebka dla dziewczynki` (5,66 zł)
   pokazywał wyłącznie sklepy z zabawkami, więc dwa niezależne SERP-checki orzekły „nie
   pasuje do oferty" — a sklep ma jedno i drugie w kategorii Akcesoria. Bez sprawdzenia
   oferty wyleciałoby ~89 zł/mies. trafionego ruchu. Odwrotnie też: „przebranie lwa dla
   dziecka" wygląda na temat dziecięcy, a sklep ma tylko dwa kostiumy halloweenowe —
   i to dopiero sprawdzenie oferty uczyniło z tego hasła pewny negatyw.

   Uwaga: sprawdzenie oferty **nie rozstrzyga wszystkiego**. „cute pluszaki" zostało na
   liście mimo że pluszaki są w ofercie — bo problemem jest intencja (Pinterest, Etsy,
   inspiracje), a nie brak produktu. Oferta odpowiada na „czy to mam", SERP na „po co
   ktoś to wpisuje"; potrzebujesz obu.

3. **SERP-check → 5 subagentów równolegle.** 50 najdroższych haseł ma `"serpCheck": true`
   (mniej, gdy lista jest krótsza). Podziel je na **paczki po 10** i spawnuj **5 subagentów**
   (`Agent`, `subagent_type: general-purpose`) — wszystkie **w jednej wiadomości**, żeby
   ruszyły równolegle; sekwencyjnie trwałoby to 5× dłużej. Każdemu przekaż **tylko jego
   10 haseł** (wypisz je w promptcie — subagent nie musi czytać pliku) plus 2–3 zdania
   o tym, co klient sprzedaje. Zadanie: dla każdego hasła `WebSearch` i **zwięzłe
   streszczenie, nie werdykt**:

   | Pole | Co ma zawierać |
   |---|---|
   | `term` | hasło |
   | `intencja` | dominująca intencja wyników: zakupowa / informacyjna / lokalna / praca / inna — jednym słowem + krótkie doprecyzowanie |
   | `ktoSieWyswietla` | jakiego typu strony i oferty są w wynikach (2–3 kategorie, bez wklejania całych SERP-ów) |
   | `pasujeDoOferty` | `tak` / `nie` / `czesciowo` + jedno zdanie dlaczego |

   Powiedz każdemu **wprost, żeby nie rekomendował wykluczeń** i nie zapisywał żadnych
   plików — ma zwrócić wyłącznie tę tabelę w odpowiedzi. To ~10 wyszukiwań na subagenta,
   ~30–60 s; równolegle całe 50 zajmuje tyle, co wcześniej 10.
   Ograniczenie: WebSearch zwraca wyniki organiczne, nie reklamy — sygnał pomocniczy,
   nie dowód.

4. **Oceń hasła, daj rekomendacje i zapisz** `{data}-wykluczenia-negatives.json` w folderze raportu:

   ```json
   {"negative": [{"term": "…", "powod": "krótko dlaczego", "serp": true, "pewnosc": 85}],
    "rekomendacje": [{"term": "…", "kampania": "…", "decyzja": "Wyklucz", "negatyw": "[hasło]",
                      "uzasadnienie": "jedno krótkie zdanie"}]}
   ```

   `powod` trafia wprost do kolumny „Uwagi", `serp` decyduje o podpisie („ocena AI" vs
   „ocena AI + SERP"), a **`pewnosc` rozstrzyga, czy hasło trafi do „pewnych" (≥ 80),
   czy do „do sprawdzenia"**. Prostszy format `{"negative": ["hasło"]}` też działa —
   takie hasła lądują w „do sprawdzenia", bo nie deklarują pewności.

   **`rekomendacje` — dla KAŻDEGO hasła z `doRekomendacji`** (kandydaci, którzy będą w raporcie)
   **i każdego, które wpisujesz do `negative`.** `decyzja`: `Wyklucz` / `Zostaw` / `Do decyzji`;
   `uzasadnienie` — jedno zdanie dla właściciela konta (co to za ruch i dlaczego tak), bez
   powtarzania liczb z `powod`, które raport pokazuje obok. Przy `Wyklucz` pole `negatyw` to
   dokładnie to, co trafi do listy do wklejenia: domyślnie ścisłe `[hasło]`; do wyrażenia —
   gdy hasło to marka konkurencji albo temat zupełnie spoza oferty — skrócone do rdzenia, który
   niesie znaczenie (`"nazwakonkurenta"`, a nie `"nazwakonkurenta pl"`), i tylko gdy rdzeń nie
   wytnie trafionych zapytań. `Zostaw` i `Do decyzji` nie trafiają do listy do wklejenia.
   Ten sam tekst pokazuje się w widgecie i w pełnym raporcie — rekomendacji nie piszesz drugi
   raz w czacie.

5. **Konserwatywnie.** Wyrzucenie dobrego hasła kosztuje klienta po cichu, zostawienie
   słabego kosztuje kilka złotych. Przy braku pewności — nie wykluczaj i nie zawyżaj
   `pewnosc`.

6. **Uwzględnij ustalenia z tej rozmowy.** Jeśli użytkownik powiedział coś, czego nie ma
   w `kontekst.md` („właśnie wchodzimy w kategorię ogrodową, nie wycinaj tego") — to ma
   pierwszeństwo przed plikiem. To główny powód, dla którego ocena została w tym wątku.
   Trwałe ustalenia dopisz do `kontekst.md`, jednorazowe — do `status-kierowanie.md`.

7. **Zaktualizuj `status-kierowanie.md`** (ścieżka w polu `statusPlik`): nowe ustalenia
   o ofercie, sprawdzone hasła które zostawiasz (z powodem i datą), rekomendowane
   wykluczenia i linia w „Historia rund". Hasła **w grawisach, jako wpisy listy** —
   inaczej następna runda ich nie rozpozna i zmarnuje na nie budżet SERP.

### Przebieg 2 — uruchom skrypt ponownie

Ta sama komenda. Teraz skrypt wczyta `-negatives.json` → ocenione hasła trafią do list
jako sygnał „ocena AI". Raport pokazuje się dopiero w tym przebiegu (KROK 3).

Czas: ~20–60 s na przebieg + SERP-check subagentów (~30–60 s, bo równolegle) + Twoja ocena.
Jeśli `terms` i `doRekomendacji` są puste — pomiń ocenę, przebieg 1 to już finalny raport.

## KROK 3 — Pokaż raport i podaj wynik

**Pokaż raport** — sposób zależy od tego, jakie masz narzędzia:
- **Masz `show_widget`** (aplikacja Claude na komputer, claude.ai): uruchom skrypt z `--widget` (w obu
  przebiegach) — nie otwiera przeglądarki, tylko wypisuje raport w rozmowie między `<!-- WIDGET … -->`
  a `<!-- /WIDGET -->`: ten sam układ co plik (podsumowanie, kampanie, obie tabele, listy do wklejenia),
  każde hasło z powodem i rekomendacją. To mały szablon i dane JSON — przed pierwszym widgetem w sesji
  wywołaj `read_me` tego narzędzia, a fragment przekaż **bez zmian** jako kod widgetu. Pełny raport
  w przeglądarce tylko na prośbę: `node .claude/skills/gads-wykluczenia-hasel/scripts/otworz.js <plik>`.
- **Nie masz `show_widget`** (terminal, VS Code): bez flag skrypt sam otwiera raport w przeglądarce.
- **Inne środowisko:** pokaż raport tak, jak pozwalają Twoje narzędzia.
- **Zawsze** podaj ścieżkę pliku z linii `✅ Raport zapisany: …`.

**Tekst w czacie nie dubluje raportu.** Po widgecie (albo otwartym raporcie) napisz krótko tylko:
co użytkownik ma zrobić dalej (wkleić listę w kampanii X, rozstrzygnąć hasła „Do decyzji”)
i co zapisałeś w folderze klienta (`status-kierowanie.md`, `kontekst.md`). Bez tabeli haseł,
bez powtarzania rekomendacji — są w raporcie. Przypomnij, że wykluczenia dodaje sam — skrypt
niczego nie zmienia na koncie.

---

## Co jest w raporcie

**Podsumowanie konta:** ile haseł przeanalizowano i za ile, ile pewnych i do sprawdzenia
(z kosztem), jaki to udział w koszcie konta, ile haseł obronił wynik roczny, stan oceny AI.

**Sekcja per kampania** (zwijana, kampanie z największym kosztem kandydatów na górze),
a w każdej **dwie tabele**:

1. **Pewne — do wykluczenia** — sygnał potwierdzony danymi
2. **Do sprawdzenia — decyduje człowiek** — sygnał niepotwierdzony

Obie posortowane wg kosztu i z pełnymi metrykami: blok **30 dni** (Wyśw. · Kliknięcia ·
Koszt · CTR · Konw. · [ecom: Wart. konw. + ROAS | leadgen: Koszt konw.] · Wsp. konw.),
blok **roczny** (metryki wynikowe) i kolumna **„Uwagi"** z powodami — czerwone = sygnał
pewny, szare = do sprawdzenia; na górze „Uwag” rekomendacja z oceny AI (decyzja, negatyw, jedno zdanie). Maksymalnie 100 wierszy na tabelę; ucięcie zawsze opisane.

Podział na kampanie jest i w analizie, i w prezentacji, bo wykluczające dodaje się
w koncie per kampania, a benchmark („drogo") jest lokalny dla kampanii. Nagłówek sekcji
pokazuje typ kampanii, liczbę haseł, koszt i licznik kandydatów. **Kampanie z pewnymi
kandydatami startują rozwinięte**, reszta zwinięta (przycisk „Rozwiń wszystkie" przełącza
wszystkie); kampanie bez żadnych kandydatów nie dostają sekcji — są wymienione jedną
linią pod spodem.

**Listy do skopiowania** — hasła „pewne" w dopasowaniu z rekomendacji (domyślnie ścisłe `[hasło]`, bez haseł z rekomendacją „Zostaw” i „Do decyzji”), gotowe do
wklejenia w Google Ads: jedna w każdej sekcji kampanii, a przy koncie z kilkoma
kampaniami dodatkowo jedna zbiorcza (tylko dla wspólnej listy wykluczających na poziomie
konta).

## Skąd biorą się kandydaci

| Sygnał | Poziom | Dlaczego |
|---|---|---|
| Wydajność z 30 dni (koszt > 2× CPA bez konwersji · ROAS < 50% celu przy koszcie > 2× kosztu konwersji) | **pewny**, gdy potwierdza to rok: cały rok kosztów bez konwersji | Bez danych rocznych to 30 dni przy progu 5 kliknięć — za cienko na decyzję |
| **Wydajność roczna** (osobny sygnał) | 0 konwersji przez rok: **pewny** od 3× rocznego kosztu konwersji kampanii, **do sprawdzenia** od 2×. Konwersje są, ale wynik roczny mocno pod celem → **do sprawdzenia** | Łapie hasła, których 30 dni nie zgłosi (za mało kliknięć), a które systematycznie przepalają budżet. Między 2× a 3× decyduje człowiek — przy niskim CPA taki koszt uzbiera się w rok z samej wariancji |
| Dopasowanie semantyczne do słów kluczowych grupy | zawsze **do sprawdzenia** | Próg podobieństwa nie zna specyfiki tematu |
| Ocena AI (warstwa 3b) | **pewny** od `pewnosc ≥ 80`, niżej do sprawdzenia | Pewność deklarowana przy zapisie oceny |

**Hasła już wykluczone na koncie** (negatyw kampanii, lista wspólna podpięta do kampanii
albo lista konta) skrypt pomija sam — nie trafiają ani do list, ani do oceny AI; w
podsumowaniu raportu zostaje po nich licznik. Nie sprawdzaj tego ręcznie.

Hasło trafia do „pewnych", gdy ma **choć jeden pewny sygnał** — chyba że jest słowem
kluczowym kampanii (patrz „Ochrona przez słowo kluczowe" niżej). Trzy niepewne sygnały to
nadal niepewność — sumowanie heurystyk niczego nie promuje.

**Ochrona przez historię.** Hasło słabe w 30 dniach, ale trzymające cel w skali roku
(ecom: ROAS ≥ 75% benchmarku rocznego · leadgen: CPA ≤ 1,5× rocznego CPA kampanii)
**wypada z obu list** — zostaje po nim licznik w podsumowaniu. Świadomie liczy się tylko
wynik: pojedyncza stara konwersja nie chroni hasła. Miernikiem jest średnia kampanii
**z tego samego roku** — porównywanie roku hasła do średniej z 30 dni to błąd
systematyczny: po dobrym miesiącu poprzeczka rośnie i produkuje fałszywe „pewne",
po słabym wszystko ląduje w „bronione".

**Ocena AI nie dotyka haseł, które sprzedają.** Hasło z **co najmniej 1 konwersją w skali
roku** nie trafia do pliku `-uncertain.json` (nie ma go po co oceniać), a gdyby werdykt
został z wcześniejszej rundy — nie robi z hasła „pewnego", tylko schodzi do „do sprawdzenia".
Ta zasada obowiązywała od początku dla 30 dni (`collectUncertainTerms` pomija hasło
z konwersją); warstwa roczna powstała później i dopiero teraz zasada działa na pełnych
danych. Bez tego ocena jakościowa przebijała twardy wynik: realny przypadek z konta
klienta to hasło brandowe konkurencji z pewnością 92% („nie mamy tej marki w feedzie")
i 9,5 konwersji w roku — wykluczenie zabiłoby sprzedaż. Próg jest na **całej** konwersji:
ułamek z atrybucji to udział w sprzedaży, nie sprzedaż.

Dlatego pula haseł do oceny jest dwa razy większa niż budżet pliku wymiany: część odpada
na filtrze rocznym, a bez zapasu oddawalibyśmy do oceny mniej haseł, niż budżet pozwala.

**Ochrona przez słowo kluczowe.** Hasło, które **jest słowem kluczowym tej kampanii**,
nigdy nie trafia do „pewnych" — schodzi do „do sprawdzenia" z adnotacją wyjaśniającą
degradację, a same sygnały zostają widoczne. Nie dlatego, że sygnał się myli: rok bez
konwersji przy 3× koszcie konwersji to realny sygnał także tutaj. Zmienia się **koszt
błędu** — wycięcie hasła z długiego ogona kosztuje kilka złotych, a wykluczenie własnego
słowa kluczowego zabija je w koncie (negatyw ma pierwszeństwo) i wyłącza segment kupowany
świadomie. Taką decyzję podejmuje człowiek.

Porównanie idzie do słów kluczowych **całej kampanii**, nie grupy reklam — wykluczające
dodaje się per kampania. Liczy się **tożsamość** haseł (te same znaczące słowa, z tolerancją
polskiej fleksji), a nie objęcie dopasowaniem: słowo kluczowe do wyrażenia `naprawa rowerów`
pokrywa też „naprawa rowerów kraków", które chcemy móc wyciąć. Ograniczenie tolerancji:
przy krótkich słowach w silnej odmianie („katowicach" wobec „katowice") podobieństwo
3-gramowe nie łapie progu i degradacja nie zadziała — skutkiem jest wtedy zachowanie sprzed
tej reguły, nic gorszego.

**Reguł słownikowych nie ma.** Listy „praca / za darmo / jak…" pisane pod ogół zderzają
się z branżą klienta i mylą się częściej, niż trafiają: u sklepu ogrodniczego
„stanowisko" to miejsce nasadzenia, nie oferta pracy. Ocenę intencji robi wyłącznie
warstwa 3b, która ma kontekst. Bez zamiennika — celowo.

**Kampanie produktowe (PMax, Shopping) mają próg 5 kliknięć** — kandydatem może być
tylko hasło z realnym ruchem w 30 dniach. Nie mają słów kluczowych, generują dziesiątki
tysięcy haseł z długim ogonem, a wyklucza się w nich rzadko i tylko to, co wyraźnie szkodzi.

## Pamięć klienta — `status-kierowanie.md`

W folderze raportu leży `status-kierowanie.md` — pamięć **między rundami**. Skrypt
tworzy go z szablonem przy pierwszym uruchomieniu i wkłada jego treść do
`-uncertain.json`; czytasz go na starcie razem z `kontekst.md` i **aktualizujesz po
rundzie**.

| Sekcja | Co trzyma |
|---|---|
| Ustalenia o ofercie i kierowaniu | Trwałe fakty zmieniające ocenę (np. „mamy raty 0%", „celowo licytujemy konkurencję", zasięg geograficzny) |
| Hasła sprawdzone — zostawiamy | Fałszywe alarmy z uzasadnieniem i datą |
| Zarekomendowane do wykluczenia | Co poszło do użytkownika |
| Wdrożone wykluczenia | Co faktycznie dodano w koncie |
| Historia rund | Po jednej linii na rundę |

**Dlaczego to oszczędza sprawdzenia SERP:** skrypt parsuje hasła w `grawisach` z wpisów
listy (linie od `-`) i **pomija je przy rozdzielaniu flag `serpCheck`** — budżet
50 sprawdzeń idzie na tematy jeszcze niezbadane, zamiast co rundę rozstrzygać to samo.
Dlatego hasła muszą być w grawisach i w wpisach listy.

Rozpoznawanie działa **na słowach i rozmyto**, nie na całym napisie: wpis `fotel biurowy`
pokrywa też „fotele biurowe opinie" (polska fleksja). Cały klaster zapisuje się jednym
wpisem z **wieloznacznikiem w klamrach** — `serwis {miejscowość}` pokrywa „serwis kraków"
i „serwis laptopów gdańsk", ale nie samo „serwis". Wpis **jednowyrazowy** (`nazwa-marki`)
musi trafić w całe hasło: inaczej wpis `serwis` oznaczałby jako zbadane praktycznie
każde hasło na koncie usługowym.

Jeśli po odsianiu tematów zbadanych budżet sprawdzeń zostaje, **dobija się go najdroższymi
hasłami znanymi** — odświeżenie najkosztowniejszego założenia jest warte więcej niż
niewykorzystane sprawdzenia. Im dłuższa sekcja „Hasła sprawdzone", tym więcej sprawdzeń
zostaje na nowe tematy.

---

## Opcje skryptu

| Flaga | Znaczenie |
|---|---|
| `--account` | alias z `.claude/accounts.json`, nazwa konta z Google Ads albo 10-cyfrowy customer ID (wymagane) |
| `--accounts-dir` | katalog, od którego szukamy `.claude/accounts.json` (domyślnie: bieżący) |
| `--out` | folder raportu (domyślnie `Konta Google Ads/{alias}/Optymalizacja`) |
| `--kontekst` | ścieżka do `kontekst.md` (domyślnie `Konta Google Ads/{alias}/Kontekst/kontekst.md`) |
| `--typ` | `ecom` \| `leadgen` — nadpisuje `config.json`. Bez ustawienia skrypt wypisze WARN i zakłada leadgen — normalnie typ ustala KROK 1,5. |
| `--cel-roas` | docelowy ROAS (ecom) — nadpisuje `targetRoas` z `config.json` |
| `--widget` | nie otwieraj przeglądarki; wypisz raport dla `show_widget` (KROK 3) |
| `--nie-otwieraj` | tylko zapisz raport; później: `node .claude/skills/gads-wykluczenia-hasel/scripts/otworz.js <plik>` |

Bez tych flag raport otwiera się w przeglądarce sam — dopiero w przebiegu z oceną AI.

**Typ konta** ustala się w kolejności: flaga → `config.json` (`businessType`) →
frontmatter `kontekst.md` (`typ:`). Bez żadnego z tych źródeł skrypt idzie leadgenem
z WARN — detekcja (akcje konwersji + strona + dopytanie + auto-zapis do configu)
należy do KROK 1,5, wykonywanego przed uruchomieniem skryptu.

**Skąd brany jest `config.json`.** Skrypt szuka go **obok pliku wskazanego przez
`--kontekst`**, potem **piętro wyżej**, a na końcu w domyślnym `Konta Google Ads/<alias>/`.
Domyślny układ pakietu trafia w drugie miejsce (`Konta Google Ads/<alias>/Kontekst/kontekst.md`
→ `Konta Google Ads/<alias>/config.json`); pierwsze obsługuje układy, w których config leży
w jednym folderze z kontekstem. Dzięki temu skill działa też poza pakietem, bez
przepisywania ścieżek.

**Cel ROAS** (z `config.json` albo frontmattera) wygrywa ze średnią własnej kampanii przy ocenie haseł. Powód:
przy porównaniu do średniej **własnej** kampanii połowa haseł jest poniżej niej
z definicji, więc w kampanii brandowej sygnał nic nie znaczy — hasło z ROAS 6,3 przy
celu 3,5 lądowało wśród kandydatów tylko dlatego, że Brand ma średnią 9.

## Architektura

| Plik | Odpowiada za |
|---|---|
| `scripts/wykluczenia-hasel.js` | CLI, pobranie danych, orkiestracja, pliki wymiany |
| `scripts/analiza.js` | logika sygnałów — czyste funkcje, zero I/O |
| `scripts/raport-html.js` | raport HTML (tabele, lista do skopiowania), rekomendacje i ten sam raport jako widget (dane + szablon) |
| `scripts/motyw.js` | motyw jasny/ciemny i przełącznik (samodzielna kopia, wspólna dla raportów) |
| `scripts/widget.js` | fragment dla `show_widget` (style, dane JSON, szablon) i koniec skryptu: widget, przeglądarka albo sam zapis (samodzielna kopia) |
| `scripts/otworz.js` | otwieranie raportu w przeglądarce domyślnej, także na Windows (samodzielna kopia) |
| `scripts/format.js` | formatery pl-PL, waluta konta, okna czasowe |
| `scripts/connector.js` | **jedyne** miejsce ze ścieżką do konektora `gads-connector` |

**Pokrycie typów kampanii** — hasła składane z TRZECH źródeł, bo żadne nie pokrywa wszystkiego:

| Źródło | Co obejmuje |
|---|---|
| `search_term_view` + segment `segments.keyword.info.text` | Search ze słowami kluczowymi |
| `search_term_view` bez segmentu | **DSA, AI Max, Shopping** — segment słowa kluczowego wycina te kampanie do zera |
| `campaign_search_term_view` (filtr `clicks > 0`) | **Performance Max** — w `search_term_view` nie występuje w ogóle |

Z drugiego źródła dokładane są tylko kampanie nieobecne w pierwszym, więc metryki nie
liczą się podwójnie.

**Dane roczne** pobierane WYŁĄCZNIE dla haseł, które trafiają do analizy (kandydaci +
skan roczny) — filtr `IN` po stronie GAQL, w paczkach po 1000, z obu widoków. Klucz mapy
rocznej to para **(kampania, hasło)**: to samo zapytanie bywa obsługiwane przez kilka
kampanii i rok jednej podszywałby się pod drugą.

**Skan roczny** obejmuje **każde hasło kampanii z kosztem w ostatnich 30 dniach**, ponad
progiem kliknięć tej kampanii (produktowe: 5 kliknięć); cap bezpieczeństwa to 1000
najdroższych haseł na kampanię, a ucięcie widać w logu. Wcześniej brał top 30 wg wyświetleń
+ top 30 wg kosztu, czyli ranking zamiast kryterium — a sygnał roczny z definicji celuje
w OGON: w hasło, którego 30 dni nie zgłosi, bo ma za mało kliknięć w miesiącu. Zmierzone
pominięcie: **31% kosztu haseł** na koncie Search i **112 ze 147 haseł kwalifikowalnych**
w kampanii PMax. Hasła z samymi wyświetleniami (koszt 0) zostają poza skanem — dziś nic
nie kosztują, a jest ich dziesiątki tysięcy.

## Powiązane

- Konektor danych: skill `gads-connector` (`.claude/skills/gads-connector/`) — stamtąd
  bierze się logowanie do Google Ads API i wykonanie zapytań GAQL. Jeśli skrypt nie
  łączy się z kontem, zacznij od `npm run connector:test`.
