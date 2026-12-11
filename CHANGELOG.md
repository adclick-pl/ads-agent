# Changelog

Zmiany w pakiecie Ads-Agent. Najnowsze na górze.

Po `git pull` **zrestartuj Claude Code** — nowe skille pojawiają się dopiero po
restarcie sesji. Szczegóły każdego skilla: `.claude/skills/<skill>/SKILL.md`.

---

## 2026-12-11

### Zmiany

- **Raport wykluczeń haseł w rozmowie** (`gads-wykluczenia-hasel`). W aplikacji Claude na
  komputer i na claude.ai agent pokazuje cały raport prosto w rozmowie, w kolorach aplikacji
  (jasny i ciemny motyw): te same liczby, kampanie, tabele i listy do wklejenia co w pliku.
  Każde hasło to nazwa, rekomendacja agenta — Wyklucz (z dopasowaniem), Zostaw albo Do decyzji —
  z jednym zdaniem uzasadnienia i dwie krótkie linie liczb (30 dni i rok) zamiast szerokiej tabeli;
  bez opisów sekcji. Rekomendacja jest ta sama w rozmowie i w pliku, a lista do wklejenia ją uwzględnia. Plik raportu zostaje, a agent zawsze podaje ścieżkę. W terminalu i w VS Code
  raport sam otwiera się w przeglądarce domyślnej (także na Windows, gdzie kliknięcie pliku
  `.html` potrafi otworzyć Notatnik). Raport pokazuje się dopiero po ocenie AI, czyli w drugim przebiegu.

- **Wygasłe logowanie Google to teraz zwykłe odnowienie** (`gads-connector`, `google-auth`).
  Gdy logowanie wygaśnie (przy aplikacji OAuth w trybie „Testing” co 7 dni), konektor
  Google Ads nie zwraca już gołego `Google Ads query failed: invalid_grant`, tylko
  przekazuje sprawę do `google-auth`: komunikat „Logowanie konta Google … wygasło
  i wystarczy je odnowić” z gotową komendą logowania. Tak samo w zapytaniach, zmianach
  na koncie, liście kont, w wierszu poleceń i w serwerze MCP. Agent od razu podaje link
  do logowania i przypomina, żeby zaznaczyć wszystkie pola zgody.

- **Zgłoszenia wysyłasz teraz poleceniem `/adsagent-feedback`** (`adsagent-feedback`, wcześniej
  `feedback`). `/feedback` to wbudowane polecenie Claude Code i przejmowało wywołanie, więc
  zgłoszenie nie trafiało do autorów paczki. Działają też zwykłe prośby: „zgłoś błąd”,
  „wyślij feedback”, „status zgłoszenia”.

## 2026-12-10

### Nowe

- **Wykluczenia na liście wspólnej** (`gads-connector`). `add-negatives` przyjmuje
  `--shared-list=<ID>` — fraza trafia na wspólną listę wykluczeń i działa we wszystkich
  kampaniach, do których lista jest podpięta. Symulacja podaje nazwę listy i liczbę
  kampanii, które ją używają; lista miejsc docelowych zostaje odrzucona. Usuwanie
  z list wspólnych zostaje w panelu.

## 2026-12-09

### Nowe

- **Kopia kampanii Search na inny obszar** (`gads-connector`). Dwie rzeczy, których
  brakowało, żeby skopiować kampanię przez API zamiast w panelu:
  - `create-campaigns` przyjmuje kolumnę `excluded_geo_targets` — wykluczone lokalizacje,
    np. „Polska bez dużych miast”.
  - Nowa akcja `--action=link-assets` podpina istniejące komponenty (linki do podstron,
    objaśnienia, obrazy, logo, nazwę firmy, nagłówki kampanii) do innej kampanii albo
    grupy reklam, bez tworzenia ich od nowa. Komponenty utworzone automatycznie przez
    Google pomija, bo Google i tak nie pozwala ich podpiąć i tworzy takie sam.

## 2026-12-08

### Nowe

- **Harmonogram reklam kampanii** (`gads-connector`, `--action=set-ad-schedule`).
  Zastępuje cały harmonogram kampanii nowym, np. `--schedule="pn-pt 00:00-24:00"`.
  Google nie pozwala dodać godzin, które nachodzą na już ustawione („Czasy nie mogą się
  pokrywać”), więc akcja usuwa stare wpisy i tworzy nowe w jednym żądaniu. Symulacja
  pokazuje harmonogram przed i po — także wpisy, których panel czasem nie wyświetla —
  oraz korekty stawek, które przepadną. `always` zdejmuje harmonogram.

- **Usuwanie listy ID produktów z grupy plików PMax** (`gads-connector`,
  `--action=remove-item-ids`). Grupa budowana kiedyś produkt po produkcie trzyma listę
  ID nawet wtedy, gdy te same produkty łapie już typ produktu — a nowe produkty trzeba
  wtedy dopisywać ręcznie. Akcja usuwa wskazane ID z drzewa filtrów. Produkty nie
  znikają z kampanii: symulacja pokazuje przy każdym ID, czy dalej wejdzie przez typ
  produktu. Usuwa tylko pojedyncze ID, nigdy całe gałęzie; przed zapisem robi kopię drzewa.

- **AI Max w kampaniach Search** (`gads-connector`, `--action=update-ai-max`). Włącza
  albo wyłącza AI Max w kampanii i dopasowanie wyszukiwanych haseł w grupach reklam.
  Można zostawić AI Max włączony w kampanii, a wyłączyć dopasowanie we wszystkich
  grupach ze słowami kluczowymi — wtedy w praktyce nie działa, a kampania jest gotowa,
  żeby AI Max zastąpił reklamy dynamiczne (DSA). Jak każdy zapis: najpierw symulacja.

## 2026-12-04

### Zmiany

- **Skill pyta, czy przejrzeć jedno konto, czy wszystkie** (`gads-przeglad-slow-kluczowych`),
  gdy nie wskażesz konta.
- **Konta jednej marki na kilku rynkach dostają osobne foldery** (`gads-connector`,
  `--action=init-accounts` i skille bez listy kont). „Zielony Ogród.pl” i „Zielony
  Ogród.es” trafiały pod jeden klucz, więc oba konta wypadały z listy z prośbą o ręczne
  nazwanie. Teraz dostają rynek z nazwy: `zielonyogrodpl` i `zielonyogrodes`. Konta
  o tej samej nazwie bez domeny dostają cztery ostatnie cyfry ID.
  Konto bez nazwy w Google Ads nie wypada już z listy: folder dostaje nazwę od domeny,
  na którą kierują jego reklamy (także w Performance Max), a gdy jej nie ma —
  `konto` i cztery ostatnie cyfry ID.
- **Skille działają od pierwszego uruchomienia, bez listy kont** (`gads-connector`,
  `gads-wykluczenia-hasel`, `gads-przeglad-slow-kluczowych`). Wystarczy napisać nazwę
  konta tak, jak jest w Google Ads (np. „Zielony Ogród”, wielkość liter i polskie znaki
  bez znaczenia). Gdy konta nie ma na liście `.claude/accounts.json` albo listy jeszcze
  nie ma, skill sam znajdzie je wśród kont Twojego loginu, łącznie z kontem menedżera
  (MCC) i walutą. Gdy nazwa pasuje do kilku kont, Claude pokaże je i zapyta, o które
  chodzi. Po przebiegu zaproponuje założenie listy kont — wtedy wystarczy krótka nazwa.
  Tryb „wszystkie konta” (`gads-przeglad-slow-kluczowych --all`) bez listy kont bierze
  wszystkie włączone konta Twojego loginu.
- **Instalacja nie każe już publikować aplikacji OAuth** (`ONBOARDING.md`, `google-auth`).
  Publikacja wymagała strony głównej i polityki prywatności, więc instalacja na niej stawała.
  Aplikacja zostaje w trybie testowym. Konto Google z własną domeną (Google Workspace)
  wybiera typ „Wewnętrzni” i logowanie nie wygasa. Przy koncie Gmail logowanie wygasa
  co 7 dni: Claude poda wtedy link do ponownego zalogowania, wystarczy jedno kliknięcie.
  Instrukcja ekranu zgody ma też polskie nazwy przycisków.
- **Claude przy instalacji częściej proponuje pomoc** (`ONBOARDING.md`). Po każdym kroku
  w panelu Google przypomina, że wystarczy wkleić zrzut ekranu, a pokaże, gdzie kliknąć.
  Prowadzi po jednym ekranie naraz, z bezpośrednim linkiem i polskimi nazwami przycisków.

### Poprawki

- **Konta udostępnione bezpośrednio działają obok konta menedżera** (`gads-connector`).
  Gdy masz konto menedżera (MCC) i do tego konto, do którego klient dodał Cię wprost,
  zapytania o to konto kończyły się błędem „User doesn't have permission”. Lista kont
  z `--action=list-accessible` i `init-accounts` wpisuje takiemu kontu jego własne ID
  jako `login_customer_id`. Wpis zrobiony wcześniej bez tego pola: dopisz je ręcznie
  albo poproś Claude'a.
- **Logowanie do Google na Windows nie kończy się już awarią** (`google-auth`). Po
  zatwierdzeniu zgody proces kończył się błędem `Assertion failed … async.c` (kod 127),
  choć token był zapisany — wyglądało to na nieudaną instalację. Dotyczy logowania do
  wszystkich usług (Google Ads, GA4, Search Console i pozostałych).
- **Krok z poziomem dostępu do Google Ads API pasuje do obecnego panelu** (`ONBOARDING.md`).
  Poziom dostępu i wniosek o wyższy są teraz pod przyciskiem „Zarządzaj” w ramce
  „Poziomy dostępu”; instrukcja ma polskie i angielskie nazwy.
- **`/feedback` na Windows przyjmuje długie zgłoszenia, także całą rozmowę** (`feedback`).
  Zgłoszenie trafia do skryptu z pliku zamiast z terminala, gdzie długi tekst kończył się
  błędem „Na wejściu nie ma poprawnego JSON-a”.
- **Raporty HTML otwierają się w przeglądarce także na Windows** (`gads-przeglad-slow-kluczowych`,
  `gads-wykluczenia-hasel`). Opcja `--open` działała tylko na macOS, a raport otwierany
  inaczej trafiał czasem do Notatnika. Teraz raport otwiera się w przeglądarce domyślnej
  na macOS, Windows i Linuksie.

---

## 2026-12-03

### Zmiany

- **Raporty otwierają się w jasnym motywie, a przełącznik jest w każdym raporcie**
  (`gads-przeglad-slow-kluczowych`, także raport zbiorczy, `gads-wykluczenia-hasel`).
  Przycisk „☾ Tryb ciemny” / „☀︎ Tryb jasny” w nagłówku zmienia motyw, a przeglądarka
  zapamiętuje wybór dla wszystkich raportów naraz. Wolisz ciemny od startu? Dodaj w
  `.claude/settings.json` sekcję `"env": { "ADSAGENT_MOTYW": "dark" }`. Wybór zapisany
  wcześniej w poszczególnych raportach nie przechodzi — wystarczy raz kliknąć przycisk.

### Poprawki

- **Porównanie okresów w GA4 liczy dni poprawnie** (`ga4-connector`, `--compare` bez
  `--from`/`--to`). Nagłówek pokazywał „dni: 0 vs 30”, a przy okresach różnej długości
  procent zmiany nie był przeliczany na dzień.

---

## 2026-12-01

### Poprawki

- **Zmiana strategii ustalania stawek nie udaje już zmiany eCPC** (`gads-connector`,
  `--action=get-change-history`). Przejście np. z ręcznego CPC na Maksymalizację konwersji
  i z powrotem Google zapisuje w historii zmian tylko jako pole
  `manual_cpc.enhanced_cpc_enabled`, więc wyglądało jak włączenie eCPC. Teraz taki wpis
  ma opis `bidding strategy: MANUAL_CPC → …` i pola `oldBidding` / `newBidding`.
  Strategię bez parametrów (Maksymalizacja konwersji bez docelowego CPA, Maksymalizacja
  wartości konwersji bez docelowego ROAS, Maksymalizacja kliknięć) Google zapisuje bez
  nazwy — wtedy konektor bierze ją z obecnego ustawienia kampanii, a gdy kampania już
  na niej nie jest, podaje „strategia bez parametrów”. Samo dodanie lub usunięcie
  docelowego CPA/ROAS nie jest liczone jako zmiana strategii.
- **Historia zmian pokazuje stary i nowy status grup reklam i reklam** (`gads-connector`,
  `--action=get-change-history`). Wcześniej tylko kampanie miały opis
  `status: ENABLED → PAUSED`; wstrzymanie grupy reklam albo reklamy było widać tylko jako
  pole `status`.

---

## 2026-11-30

### Nowości

- **Przegląd słów kluczowych na wszystkich kontach** (`gads-przeglad-slow-kluczowych`,
  opcja `--all`). Jedno uruchomienie robi raport każdego konta z `.claude/accounts.json`
  i do tego raport zbiorczy HTML w `Konta Google Ads/_raporty/`: dla każdego konta
  z propozycjami tabela słów do wstrzymania z kosztem z roku i z 30 dni, powodem i gotowym
  poleceniem do skopiowania, a na końcu największe pozycje „do sprawdzenia” ze wszystkich
  kont. Opcja `--konta-json` pozwala
  podać własną listę kont z celami i folderami raportów.

### Zmiany

- **Mniej fałszywych „pewnych” w przeglądzie słów kluczowych.** Słowo trafia do „pewnych”
  dopiero przy co najmniej 20 kliknięciach w roku i nigdy z kampanii brandowej — takie
  słowa zostają „do sprawdzenia”, a powód mówi dlaczego. Wcześniej słowo z kilkunastoma
  drogimi kliknięciami bez konwersji potrafiło trafić do „pewnych”, choć tak mała próba
  niczego nie dowodzi.

- **Reguły zdarzeń w GA4** (`ga4-connector`, akcja `event-rules`). Pokazuje, jakie
  zdarzenia GA4 tworzy albo zmienia regułami w strumieniu danych („Utwórz zdarzenie” /
  „Zmień zdarzenie”) — po jednej tabeli na strumień, z warunkami w jednej linii, np.
  `event_name = page_view AND page_location ~ /dziekujemy/`. Przydaje się, gdy kluczowe
  zdarzenie przestało się liczyć po zmianie adresów na stronie: od razu widać, która
  reguła przestała pasować. Tylko odczyt.

---

## 2026-11-26

### Zmiany

- **Zmiana nazwy odbiorców grupy Demand Gen** (`gads-connector`, akcja
  `update-ad-group-audience`, nowa opcja `--name`). Po podmianie list remarketingowych
  możesz od razu nadać odbiorcom nazwę zgodną z tym, co zawierają (np. „Oglądający produkt
  30 dni”), żeby stara nazwa nie wprowadzała w błąd. Działa też sama, bez zmiany list.
  Nazwa zajęta przez innych odbiorców wychodzi już w symulacji.
- **Czytelniejsze błędy z Google Ads** (`gads-connector`). Gdy Google odrzucał zmianę
  (np. zajęta nazwa, niedozwolona wartość), komunikat zaczynał się od „spróbuj ponownie”,
  a właściwy powód był dopiero niżej. Teraz pierwsza linia mówi, dlaczego zmiana nie
  przeszła. „Spróbuj ponownie” zostaje tylko przy pustej odpowiedzi Google.

---

## 2026-11-24

### Nowości

- **Grupa plików tylko z feedem w istniejącej kampanii PMax** (`gads-connector`, akcja
  `create-asset-group`). Dokłada do działającej kampanii Performance Max nową grupę bez
  tekstów, grafik i filmów — razem z filtrem produktów: kategoria (np. „ogród > meble
  ogrodowe"), produkty dołączone albo wycięte po ID i wykluczona etykieta. Przydaje się,
  gdy małą kategorię przenosisz do większej kampanii: wyniki kategorii dalej widać osobno,
  a brak materiałów reklamowych trzyma ją z dala od Discover, Gmaila i YouTube. Jak każdy
  zapis — najpierw symulacja sprawdzana przez Google, zmiana dopiero z `--commit`.

---

## 2026-11-23

### Poprawki

- **Dopasowanie wykluczenia dobierane do hasła** (`gads-wykluczenia-hasel`). Domyślnie
  ścisłe; marki konkurencji i tematy zupełnie spoza oferty skill proponuje do wyrażenia,
  skrócone do rdzenia nazwy — wtedy jedno wykluczenie łapie też warianty zapytania.
  Przy każdym proponowanym haśle widać, w jakim dopasowaniu go dodać.

- **Raport wykluczeń haseł pomija hasła już wykluczone na koncie** (`gads-wykluczenia-hasel`).
  Skrypt sam sprawdza wykluczenia kampanii, listy wykluczeń podpięte do kampanii i listy
  wykluczeń całego konta. Hasło, które już blokujesz, nie wraca jako kandydat ani do oceny —
  jego koszt z 30 dni zwykle pochodzi sprzed dodania wykluczenia. W podsumowaniu raportu
  widać, ile takich haseł pominięto.

---

## 2026-11-17

### Nowe

- **Wykluczanie aplikacji mobilnych na poziomie konta** (`add-negative-mobile-apps` w konektorze).
  Gdy przez wykluczone kategorie aplikacji przecieka konkretna aplikacja, wykluczysz ją jednym
  poleceniem — po ID z raportu miejsc docelowych albo po linku do Google Play / App Store.
  Działa na wszystkie kampanie konta, także Performance Max i Demand Gen. Powtórzenie niczego
  nie duplikuje. Kategorii „All Apps” nie da się dodać na poziomie konta — Google jej nie przyjmuje.

---

## 2026-11-13

### Nowe

- **Usuwane pliki trafiają do Kosza.** Claude nie usuwa już plików na stałe poleceniem `rm` —
  przenosi je do Kosza systemowego (macOS, Windows, Linux), skąd przywrócisz je jednym
  kliknięciem. Zabezpieczenie działa samo po `git pull` i restarcie Claude Code.

---

## 2026-11-12

### Nowe

- **Zmiana kanałów w istniejącej grupie Demand Gen** (`update-demand-gen-channels`). Np. dołączasz
  reklamy przed filmami YouTube (in-stream) do grupy, która wyświetlała się tylko w feedzie —
  bez zakładania grupy od nowa. Podajesz pełną listę kanałów: te spoza listy zostają wyłączone.
  Symulacja pokazuje kanały każdej grupy przed i po zmianie i jest sprawdzana przez Google.

---

## 2026-11-11

### Nowe

- **`/feedback` — zgłoś błąd albo pomysł.** Napisz np. „/feedback konektor nie widzi konta” albo
  opisz swój pomysł. Claude dopyta o brakujące szczegóły, sam zbierze z rozmowy kontekst
  (skill, komenda, treść błędu), pokaże dokładnie, co wyśle, i wyśle dopiero po Twojej zgodzie.
  Dane klientów — nazwy, ID kont, domeny, kwoty — nie trafiają do zgłoszenia.
  Możesz podać e-mail, na który odpowiemy (nie musisz).

### Zmiany

- **Folder z danymi kont nazywa się teraz `Konta Google Ads/`** (wcześniej `Klienci/`).
  Jeśli masz już foldery kont w `Klienci/`, nic nie musisz robić — skille dalej z nich
  korzystają. Chcesz nowej nazwy? Przenieś foldery kont z `Klienci/` do
  `Konta Google Ads/` — zawartość zostaje bez zmian, skille same zaczną używać nowego miejsca.

---

## 2026-11-05

### Nowe

- **Cele konwersji w `gads-connector`.** `list-goals` pokazuje, na co każda kampania
  realnie licytuje: czy korzysta z celów konta, czy z własnych, i które kategorie konwersji
  są w nich aktywne. Akcja główna liczy się do stawek tylko wtedy, gdy jej cel jest aktywny,
  a samo `list-conversions` tego nie pokazuje. `update-goals` ustawia cele konta
  (`--account-goals=SUBMIT_LEAD_FORM,CONTACT`, czyli pełna lista) i przełącza kampanie na
  cele konta (`--campaigns=all --level=account`). Symulacja pokazuje cele każdej kampanii
  przed i po zmianie i blokuje zmianę, po której kampania na Smart Bidding zostałaby bez celu.

---

## 2026-11-03

### Nowe

- **Automatyzacje kampanii w `gads-connector`.** Nowa akcja `update-asset-automation`
  włącza i wyłącza to, co Google generuje sam w kampanii (głównie Performance Max):
  rozwijanie końcowego URL, automatyczne teksty, wyciąganie i ulepszanie grafik, filmy.
  Przydaje się przy PMax tylko z feedem, który ma wyświetlać same produkty — bez
  kierowania ruchu na inne podstrony i bez tekstów pisanych przez Google:
  `--campaign=<ID> --off=url-expansion,text,image-extraction`.
- **`create-pmax` zakłada PMax bez automatyzacji i bez TV.** Nowa kampania tylko z feedem
  ma od razu wyłączone wszystkie automatyzacje komponentów (rozwijanie URL, teksty,
  grafiki, filmy) i reklamy w sieci Google TV — domyślne ustawienie dla e-commerce.
  Pojedyncze przełączniki włączysz potem przez `update-asset-automation --on=…`.

---

## 2026-10-26

### Nowe

- **Stawka CPC przy zakładaniu grup reklam w `gads-connector`.** `create-ad-groups`
  przyjmuje opcjonalną kolumnę `cpc_bid` (maks. CPC grupy w walucie konta, np. `5.30`).
  Przydaje się w kampaniach na ręcznym CPC; przy Smart Bidding Google stawkę grupy ignoruje.

---

## 2026-10-22

### Nowe

- **Dokumenty Google w `google-auth`.** Nowa usługa `docs` (czytanie i edycja Dokumentów
  Google). Dokładasz ją do konta jak każdą inną:
  `--action=auth --services=docs --account=<e-mail>`.
- **Odbiorcy grup Demand Gen w `gads-connector`.** Nowa akcja `update-ad-group-audience`
  dodaje i usuwa listy remarketingowe w odbiorcach grupy Demand Gen, a z `--all-ages`
  zdejmuje ograniczenie wieku. Usuwa też listy, których konto już nie widzi (np. po
  poprzedniej agencji) — przez takie listy grupa potrafi nie wyświetlać się wcale.
- **Języki kampanii w `gads-connector`.** Nowa akcja `add-languages` dodaje języki do
  istniejących kampanii: `--campaign=<ID,ID> --languages=ru,uk`. Kampanię kierowaną na
  wszystkie języki pomija, bo dodanie języka by ją zawęziło.

---

## 2026-10-16

### Nowe

- **Jedno logowanie do Google dla wszystkich konektorów (`google-auth`).** Ads, GA4,
  Search Console, Merchant Center, Tag Manager, Gmail, Kalendarz i Arkusze korzystają
  teraz z jednego magazynu tokenów: jeden token na konto Google, zapisany pod e-mailem,
  którym faktycznie się zalogowałeś. Zalogowanie się drugim kontem dodaje je obok
  pierwszego, zamiast nadpisać. Kolejną usługę dokładasz do tego samego tokena jednym
  kliknięciem, a wcześniejsze usługi zostają. `--action=status --check` pokazuje, które
  konta są podłączone, do czego i czy tokeny działają.
- **Kilka kont Google w każdym konektorze.** W `.claude/accounts.json` klient może mieć
  pole `googleAccount` (e-mail logowania, które go widzi); `ga4Profile` i `gscProfile`
  dalej działają i przyjmują e-mail. `--profile=` w GA4 i Search Console przyjmuje e-mail.
- **Jeden nasłuch autoryzacji dla wszystkich usług.** Koniec z „Port 3000 jest zajęty”
  przy dwóch autoryzacjach naraz — jeden nasłuch przyjmie każdy link.

### Zmiany

- **Tokeny wygasające co 7 dni.** Jeśli `status` ostrzega „token wygaśnie …”, Twoja
  aplikacja OAuth w Google Cloud jest w trybie „Testing” — instrukcja przełączenia na
  produkcję jest w `.claude/skills/google-auth/SKILL.md`. Po przełączeniu wystarczy
  jedna, ostatnia autoryzacja.
- **Po aktualizacji autoryzuj się raz od nowa:**
  `node .claude/skills/google-auth/scripts/cli.js --action=listen` (w tle), potem
  `--action=auth --services=all`. Do tego czasu GA4 i Search Console czytają stare tokeny,
  a Google Ads — `~/google-ads.yaml`. Plik `~/google-ads.yaml` dostaje potem refresh token
  automatycznie, więc narzędzia, które go czytają, działają bez zmian.

---

## 2026-10-15

### Nowe

- **Kampanie Performance Max tylko z feedem (`create-pmax`).** Konektor zakłada PMax
  dla wybranych typów produktów z feedu: budżet, kampanię, grupę plików i filtr
  produktów (wskazane typy włączone, reszta wykluczona) w jednym atomowym zapisie.
  Typowy przypadek: wydzielenie kategorii z kampanii zbiorczej z osobnym budżetem.
  Kampania powstaje wstrzymana, bez tekstów i grafik (działa głównie jako reklamy
  produktowe), ze strategią maks. wartości konwersji i opcjonalnym docelowym ROAS.
  Symulację sprawdza Google przed zapisem, a ponowne uruchomienie nie tworzy duplikatu.

### Poprawki

- **Czytelny komunikat przy chwilowym błędzie Google.** Gdy Google Ads zwracał pusty
  błąd (zdarza się chwilowo, np. przy pobieraniu haseł z Performance Max), konektor
  wypisywał samo „Unknown error occurred.” i wyglądało to na błąd w zapytaniu. Teraz
  komunikat mówi, że to zwykle chwilowy problem po stronie Google, podaje `request_id`
  i podpowiada, żeby powtórzyć wywołanie.

---

## 2026-10-09

### Nowe

- **Usuwanie wykluczających słów z kampanii (`remove-negatives`).** Gdy wykluczenie
  okazało się błędem i blokuje dobry ruch, konektor zdejmie je z kampanii. Rusza tylko
  wykluczenie o tym samym tekście i typie dopasowania, symulację sprawdza Google, a wynik
  podaje gotową komendę `add-negatives`, która przywraca stan sprzed zmiany. To jedyne
  usuwanie słów w konektorze — dozwolone, bo w całości odwracalne.

---

## 2026-09-30

### Nowe

- **Rozszerzenia połączeń (`add-call-assets`).** Konektor dodaje numer telefonu przy
  reklamie — na poziomie konta, kampanii lub grupy reklam. Opcjonalnie z harmonogramem
  (np. `MON-FRI 09:00-17:00` albo `pn-pt 9:00-17:00`), żeby numer nie zapraszał do
  dzwonienia poza godzinami pracy, i z raportowaniem połączeń jako konwersji. Symulacja
  sprawdzana przez Google przed zapisem. Jeśli na tym samym poziomie jest już aktywny
  inny numer, konektor go wskaże — do wstrzymania przez `pause-assets`.
- **Konwersja „Połączenia z reklam” (`create-conversions`, typ `AD_CALL`)** z nową kolumną
  `call_duration_seconds` — minimalna długość rozmowy, która się liczy.

### Poprawione

- **`update-bidding --strategy=MAXIMIZE_CLICKS` bez `--cpc-bid-ceiling`** przestał się
  wywracać błędem `TOO_LOW`. Przełączenie istniejącej kampanii na „Maksymalizację liczby
  kliknięć" bez limitu stawki działa.

### Zmienione

- Symulacja `create-conversions` jest teraz sprawdzana przez Google (`validate_only`).
- **Z paczki usunięto testy offline** (`npm run connector:smoke`, `ga4:smoke`, `gsc:smoke`).
  To narzędzie do pracy nad kodem paczki, nie do jej używania. Czy instalacja działa,
  potwierdza test połączenia: `npm run connector:test`.

## 2026-09-25

### Zmienione

- **Konektor nie używa już developer tokena.** Google przeniósł poziomy dostępu do
  Google Ads API z developer tokenów na **projekty Google Cloud** — dostęp ma projekt,
  w którym jest klient OAuth, a nagłówek `developer-token` jest ignorowany (wersje API
  z 1. połowy 2027 w ogóle go nie przyjmą). `developer_token` / `GADS_DEVELOPER_TOKEN`
  nie jest już wymagany ani wysyłany; jeśli masz go w `~/google-ads.yaml` lub `.env`,
  możesz go zostawić albo usunąć — nic się nie zmieni.
- **Onboarding (krok 3.5–3.6):** dostęp do API zdobywa się na stronie **Google Ads API
  Overview** w Google Cloud Console, a nie w „Centrum interfejsu API" na koncie Google
  Ads (wnioski składane tam nie są już rozpatrywane). Konto menedżera (MCC) nie jest
  już wymagane — przy jednym koncie wystarczy `default_customer_id`.
- Nowy błąd w tabeli problemów: `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION` — projekt
  Cloud ma tylko dostęp „Test".

---

## 2026-09-22

### Dodane

- **Odczyt strategii licytacji: `--action=get-bidding`.** `getCampaignBiddingInfo()`
  istniała w `queries.js` od dawna, ale nie była wystawiona w CLI — widział ją wyłącznie
  `update-bidding` jako własny pre-check. Skutek: jedyną drogą do pytania „na czym
  licytuje ta kampania" było `raw-query`, które zwraca `bidding_strategy_type` jako
  **surową liczbę**. Numeracja enumów nie jest stabilna między wersjami API, więc
  dopisanie do niej nazwy z pamięci kończy się odwrotnym wnioskiem: kod `10` wygląda
  na `TARGET_SPEND` z jednej tabeli, a jest `MAXIMIZE_CONVERSIONS`.

  ```bash
  node ".claude/skills/gads-connector/scripts/cli.js" --action=get-bidding \
    --account=zielonyogrod --campaign=1234567890
  ```

  Zwraca nazwę strategii, tCPA/tROAS, flagę strategii portfelowej i surowy kod enuma.
  Akcja jest w `READ_ONLY_ACTIONS`, więc nie dokleja stopki o symulacji.

### Zmienione

- **`getCampaignBiddingInfo()` nazywa strategię (`typeName`).** Dotąd świadomie tego nie
  robiła, w obawie przed złą etykietą — ale odpowiadała wtedy tylko przez `strategyField`,
  wnioskowany z obecności **celu**. Kampania na Maksymalizacji konwersji **bez tCPA** —
  układ domyślny i najczęstszy — wychodziła więc jako nierozpoznana. Nazwa idzie teraz
  z `enums.BiddingStrategyType` biblioteki `google-ads-api`, czyli z tego samego pakietu
  co klient API: numeracja nie ma jak się rozjechać, inaczej niż przy mapie pisanej ręcznie.

  `strategyField` zostaje i odpowiada na węższe pytanie — do którego pola `oneof` **pisać**
  przy zmianie strategii, a nie co jest ustawione. Rozróżnienie opisane w docblocku.

- **`gads-wykluczenia-hasel`: ocena AI nie wyklucza hasła, które sprzedało.** Hasło
  z co najmniej 1 konwersją w skali roku nie trafia już do pliku oceny, a werdykt
  z wcześniejszej rundy nie robi z niego „pewnego" — schodzi do „do sprawdzenia".
  Bez tego ocena jakościowa przebijała twardy wynik: hasło brandowe konkurencji
  z pewnością 92% („nie mamy tej marki w feedzie") i 9,5 konwersji w roku szło na listę
  pewnych, a wykluczenie zabiłoby sprzedaż. Próg jest na **całej** konwersji — ułamek
  z atrybucji to udział w sprzedaży, nie sprzedaż. Pula haseł do oceny jest teraz dwa
  razy większa niż budżet pliku wymiany, bo część odpada na filtrze rocznym.

- **`gads-wykluczenia-hasel`: skan roczny bierze kryterium, nie ranking.** Obejmuje
  **każde** hasło kampanii z kosztem w 30 dniach ponad progiem kliknięć (cap 1000
  najdroższych na kampanię, ucięcie widać w logu). Wcześniej brał top 30 wg wyświetleń
  + top 30 wg kosztu — a sygnał roczny z definicji celuje w OGON, czyli w hasło,
  którego 30 dni nie zgłosi, bo ma za mało kliknięć w miesiącu. Zmierzone pominięcie:
  31% kosztu haseł na koncie Search i 112 ze 147 haseł kwalifikowalnych w kampanii PMax.

- **`gads-wykluczenia-hasel`: `config.json` szukany niezależnie od układu katalogów.**
  `loadClientConfig()` sprawdza kolejno katalog pliku z `--kontekst`, katalog wyżej
  i domyślny `Klienci/<alias>/`. Wcześniej ścieżka była sztywna, więc skill uruchomiony
  spoza pakietu nie widział `businessType` klienta i szedł fallbackiem na leadgen,
  mimo że config stał obok pliku kontekstu.

- **`get-campaigns` pokazuje nazwy zamiast kodów.** Kolumny `Status` i `Typ` wypisywały
  `2` i `14` zamiast `ENABLED` i `DEMAND_GEN`.

  `getCampaigns()` zwraca teraz dodatkowo `statusName` i `typeName`, dekodowane przez
  `enums.CampaignStatus` i `enums.AdvertisingChannelType`. **Pola `status` i `type`
  zostały surowe** — kod raportowy konsumuje je jako liczby i kluczuje po nich własne
  tabele kanałów, więc podmiana w miejscu wyczyściłaby te kolumny po cichu. Nowe pola
  stoją obok starych, kontrakt bez zmian.

## 2026-09-10

### Dodane

- **Reklamy produktowe Demand Gen: `--action=add-demand-gen-product-ads`.**
  Konektor umiał w kampanii DemGen wszystko poza jedną rzeczą, która decyduje o tym,
  czy remarketing jest *dynamiczny*: reklamę produktową. `add-demand-gen-ads` tworzy
  wariant wideo/multi-asset, a ten pokazuje tę samą kreację całej grupie odbiorców.
  Produkty z feedu renderuje dopiero `DEMAND_GEN_PRODUCT_AD` — i tego typu nie dało
  się dotąd utworzyć inaczej niż w panelu. Oba typy mogą stać w jednej grupie.

  ```bash
  # symulacja — Google sprawdza strukturę przez validate_only
  node ".claude/skills/gads-connector/scripts/cli.js" --action=add-demand-gen-product-ads \
    --account=zielonyogrod --input=produktowe.csv --domain=zielonyogrod.example

  # zapis
  node ".claude/skills/gads-connector/scripts/cli.js" --action=add-demand-gen-product-ads \
    --account=zielonyogrod --input=produktowe.csv --domain=zielonyogrod.example --commit
  ```

  CSV: `ad_group_id,final_url,headline,description,logo_asset_id,business_name`
  plus opcjonalne `cta,breadcrumb1,breadcrumb2,status,name`.

  Reklama produktowa ma **jeden** nagłówek i **jeden** tekst (wideo bierze listy do
  pięciu), a pole CTA jest w liczbie pojedynczej — `call_to_action`, nie
  `call_to_actions`. To dwie pułapki, przez które przepisanie kodu z wariantu wideo
  kończy się odrzuceniem przez API. Limity znaków te same co dla wideo, plus 15 na
  każdy opcjonalny breadcrumb (`DEMAND_GEN_LIMITS.breadcrumbChars`); walidację
  tekstu robi ta sama `checkDemandGenAdTexts()`, wywołana na jednoelementowych
  listach — jeden zestaw reguł dla obu typów reklam.

  Akcja odmawia w dwóch sytuacjach, zamiast pozwolić API zwrócić surowy błąd albo —
  co gorsza — utworzyć reklamę, która nic nie wyświetli:
  grupa leży w kampanii, która nie jest Demand Gen, oraz grupa nie ma jeszcze kanału
  produktowego (→ najpierw `add-listing-groups`). Idempotentna po
  (grupa + nagłówek + Final URL), więc ponowne uruchomienie nie mnoży reklam.

  Do sprawdzania duplikatów doszło osobne zapytanie `getExistingDemandGenProductAds()`,
  zamiast rozszerzania `getExistingDemandGenAds()`: oba typy mają inną tożsamość —
  reklamę wideo identyfikuje zasób filmu, produktową nagłówek. Jedno zapytanie na
  oba kształty zwracałoby wiersz z połową pól pustych i zgadywanie po stronie
  wywołującego.

- **Zmiana strategii licytacji istniejącej kampanii: `--action=update-bidding`.**
  Konektor umiał ustawić strategię tylko przy zakładaniu kampanii
  (`create-campaigns`) — mapowanie było wpisane na sztywno w środku tej akcji, więc
  przestawienie żywej kampanii trzeba było klikać w panelu. Teraz jest osobna akcja,
  a samo mapowanie żyje we wspólnej funkcji `setBiddingStrategy()`, z której
  korzystają obie ścieżki.

  ```bash
  # symulacja: pokazuje plan from→to i ostrzeżenia
  node ".claude/skills/gads-connector/scripts/cli.js" --action=update-bidding \
    --account=zielonyogrod --campaign=987654321 --strategy=MAXIMIZE_CONVERSION_VALUE

  # zapis, z celem ROAS 650%
  node ".claude/skills/gads-connector/scripts/cli.js" --action=update-bidding \
    --account=zielonyogrod --campaign=987654321 --strategy=MAXIMIZE_CONVERSION_VALUE \
    --target-roas=6.5 --commit
  ```

  Strategie: `MAXIMIZE_CLICKS`, `MAXIMIZE_CONVERSIONS`, `MAXIMIZE_CONVERSION_VALUE`,
  `MANUAL_CPC`. Cel (`--target-cpa`, `--target-roas`, `--cpc-bid-ceiling`) jest
  opcjonalny i **pominięcie go znaczy „bez celu"** — to właściwy start dla kampanii,
  która ma za mało danych, by w cokolwiek celować. Symulacja wypisuje obecną
  strategię obok nowej i dwa ostrzeżenia, gdy są na miejscu: że przełączenie
  restartuje fazę uczenia i że zdjęcie celu przestaje ograniczać wydatek.

  Akcja odmawia w dwóch sytuacjach, zamiast pozwolić API zwrócić surowy błąd:
  kampania podpięta pod strategię **portfolio** (trzeba ją najpierw odpiąć w panelu)
  oraz kampania robocza/eksperymentalna (Google i tak odrzuca takie zmiany przez
  `CANNOT_MODIFY_FOR_TRIAL_CAMPAIGN`).

- **Zmiana nazwy kampanii: `--action=rename-campaign`.** Drobiazg, którego dotąd nie
  dało się zrobić z konektora, a wraca za każdym razem, gdy kampania przestaje robić
  to, co zapowiada jej nazwa — na przykład gdy nazwa niesie strategię licytacji, która
  już nie obowiązuje, albo typ kampanii, który jest dziś tylko jej częścią.

  ```bash
  node ".claude/skills/gads-connector/scripts/cli.js" --action=rename-campaign \
    --account=zielonyogrod --campaign=987654321 --name="[Search]" --commit
  ```

  Symulacja pokazuje starą nazwę obok nowej. Akcja odmawia, gdy nazwa jest już zajęta
  przez inną kampanię — Google wymaga unikalnych nazw wśród nieusuniętych — i nie robi
  nic, gdy nazwa się nie zmienia.

### Naprawione

- **`create` i `update` wymagają różnego zapisu „brak celu".** Przy zakładaniu
  kampanii pusty obiekt (`maximize_conversion_value: {}`) jest poprawny, ale przy
  aktualizacji klient buduje maskę pól z wysyłanego obiektu i taka maska wskazuje na
  pole, które ma podpola — API odrzuca to jako `FIELD_HAS_SUBFIELDS`. Na ścieżce
  aktualizacji podpole jest więc nazwane wprost i ustawione na 0
  (`{ target_roas: 0 }`), co jest sposobem API na wyrażenie „bez celu".
  `setBiddingStrategy()` przyjmuje `{ forUpdate: true }` i rozróżnia oba przypadki.

- **Testy asynchroniczne w `smoke-test.js` przechodziły zawsze.** `check()` wywołuje
  ciało testu, ale nie czeka na obietnicę, więc test z `async` kończył się zielonym
  ptaszkiem niezależnie od asercji w środku. Doszło `checkAsync()` — używaj go
  (z `await`) wszędzie tam, gdzie ciało testu jest asynchroniczne.

---

## 2026-09-08

### Dodane

- **Nowy skill `gads-przeglad-slow-kluczowych`** — audyt **słów kluczowych dodanych
  do konta** (nie wyszukiwanych haseł — od tego jest `gads-wykluczenia-hasel`). Raport
  HTML z kandydatami do wstrzymania, rozbitymi na kampanie, w dwóch listach: „pewne"
  (rok bez konwersji przy koszcie ≥ 3× rocznego kosztu konwersji kampanii, albo słaby
  miesiąc potwierdzony słabym rokiem) i „do sprawdzenia" (konwersje są, ale wynik
  wyraźnie poniżej celu). Przy każdym słowie liczby z 30 dni i z roku, powód oraz
  poprzeczka, do której zostało porównane. Same liczby, bez modelu językowego —
  jeden przebieg trwa kilkanaście–kilkadziesiąt sekund.

  ```bash
  node ".claude/skills/gads-przeglad-slow-kluczowych/scripts/przeglad-slow-kluczowych.js" --account=zielonyogrod --open
  ```

  Poprzeczka od najbardziej konkretnej: cel ustawiony w kampanii (tROAS/tCPA ze
  strategii licytacji) → cel konta z `Klienci/<alias>/config.json` → średnia roczna
  kampanii → średnia roczna konta. **Ochrona przez wynik działa w obie strony**: słowo
  trzymające cel w skali roku nie trafia na listę mimo słabego miesiąca, a słowo, które
  w ostatnich 30 dniach zaczęło dowozić (min. 1 pełna konwersja, pełna poprzeczka), jest
  chronione mimo słabego roku. Przed listami do cięcia raport pokazuje obraz konta
  (udział wydatku w słowa bez konwersji, rozkład typów dopasowania bez brandu, cel obok
  wyniku rocznego) i 10 głównych źródeł konwersji poza kampaniami brandowymi.

  Sam skrypt niczego nie zmienia na koncie. Obok raportu powstaje
  `…-kandydaci.csv` z kluczami kryteriów — Claude proponuje wstrzymanie listy „pewnych",
  o „do sprawdzenia" pyta osobno i wstrzymuje tylko potwierdzone, przez
  `update-keyword-status` w konektorze (`PAUSED`, odwracalne — nigdy usunięcie).
  Wstrzymane słowa zapisuje w `Klienci/<alias>/Optymalizacja/status-slowa-kluczowe.md`.
  Wymaga skonfigurowanego `gads-connector`.

- **Typ konta (ecom / leadgen) ustalany przez Claude'a, nie zgadywany z danych.**
  Od typu zależy cała ocena (ROAS vs koszt konwersji). Skill sprawdza po kolei:
  `businessType` w `Klienci/<alias>/config.json` → kategorie aktywnych akcji konwersji
  (`list-conversions` w konektorze: zakup/koszyk = ecom, lead/formularz/telefon = leadgen)
  → stronę WWW klienta → w razie wątpliwości pyta. Ustalony typ zapisuje do `config.json`,
  więc przy kolejnym uruchomieniu nie powtarza detekcji. Nadpisanie ręczne: `--typ=ecom|leadgen`.

- **Rejestr kont zakłada się sam: `--action=init-accounts`.** Rejestr
  `.claude/accounts.json`, który do tej pory wypełniało się ręcznie, konektor potrafi
  teraz zbudować sam — przy kilkudziesięciu kontach pod MCC to różnica między minutą
  a popołudniem. Akcja czyta wszystkie konta widoczne dla loginu, buduje klucz
  z nazwy konta i uzupełnia `id`, `login_customer_id`, `currency` oraz `timezone`.

  ```bash
  node ".claude/skills/gads-connector/scripts/cli.js" --action=init-accounts           # symulacja
  node ".claude/skills/gads-connector/scripts/cli.js" --action=init-accounts --commit  # zapis
  ```

  Jak każda akcja zapisująca domyślnie **symuluje** — bez `--commit` tylko pokazuje, co
  zapisze. Pomija konta managerskie, nieaktywne i te już obecne w rejestrze, każde
  z podanym powodem. **Istniejących wpisów nie nadpisuje**, więc bezpiecznie odpalić
  ponownie po dostaniu dostępu do nowych kont.

  Dwie rzeczy zostawia człowiekowi. Nie nadaje **aliasów** — alias trafia do narzędzia,
  które zmienia budżety, więc powinien przejść przez człowieka — ani flagi `default`.
  Gdy dwa konta dają ten sam klucz albo z nazwy nie da się zbudować czytelnego,
  **pomija oba i mówi dlaczego**, zamiast dorabiać końcówkę w rodzaju `klient2`.

  Konektor sam o tym przypomina: gdy rejestru nie ma, `test-connection`
  i `list-accessible` kończą się podpowiedzią z gotową komendą.

- **Kontrola rejestru: `--action=check-accounts`.** Wypisuje powtórzone klucze, ID
  i aliasy, aliasy zasłonięte cudzym kluczem lub nazwą oraz kilka kont z flagą `default`.
  Kod wyjścia 1, gdy coś znajdzie.

### Zmienione

- **Niejednoznaczny selektor konta zatrzymuje wywołanie.** Gdy `--account` pasuje do
  dwóch wpisów rejestru (ten sam klucz, alias albo ID) lub gdy bez `--account` kilka
  kont ma flagę `default`, konektor kończy błędem i wypisuje kolidujące wpisy, zamiast
  brać pierwsze trafienie z pliku. Takie wpisy wyłapuje z wyprzedzeniem
  `--action=check-accounts`.

- **Nazwa folderu klienta: małe litery bez separatorów.** Klucz rejestru i nazwa folderu
  w `Klienci/` liczone są teraz jedną funkcją w konektorze, w konwencji zgodnej z tą,
  którą proponują konektory GA4 i Search Console (`zielonyogrod`). Wcześniej skille
  budowały nazwę z myślnikami, a konektory bez, więc dopisanie konta do rejestru
  przemianowywało folder. Formy prawne i końcówki domenowe są wycinane, żeby sklejona
  nazwa dała się przeczytać: „Nowak i Syn sp. z o.o." daje `nowakisyn`, nie
  `nowakisynspzoo`. **Konto, które nie jest w rejestrze i miało już raporty, dostanie
  przy następnym uruchomieniu folder o nowej nazwie** — stare raporty zostają
  w poprzednim, przenieś je ręcznie albo dopisz konto do rejestru.

- **`list-accessible` zwraca strefę czasową i walutę** (`customer.time_zone`,
  `customer_client.currency_code`). Strefa jest polem nośnym: okna `--days` liczone są
  w strefie konta, więc rejestr bez niej rozjeżdża się o dzień dla kont spoza strefy
  operatora.

### Naprawione

- **`gads-wykluczenia-hasel` oceniał konta leadowe ROAS-em.** Typ konta był zgadywany
  z wartości konwersji (`> 0` = ecom), więc konto leadgen ze sztywno przypisaną wartością
  leada (np. „formularz = 200 zł") było traktowane jak sklep. Heurystyka usunięta; bez
  `businessType` w configu i bez `--typ` skrypt przyjmuje leadgen i wypisuje ostrzeżenie,
  a typ ustala Claude tą samą drogą co w nowym skillu.

---

## 2026-08-26

### Dodane

- **Nowy skill `gsc-connector`** — dane z Google Search Console, **tylko do odczytu**.
  Zakres OAuth to `webmasters.readonly`, więc konektor nie jest w stanie zgłosić
  sitemapy, poprosić o indeksowanie ani niczego zmienić w property klienta.

  Dane z wyszukiwarki: `query` — kliknięcia, wyświetlenia, CTR i pozycja w dowolnym
  przekroju (fraza, strona, kraj, urządzenie, data, wygląd w wynikach), z filtrami
  i eksportem do CSV. Indeksowanie: `inspect` (pojedynczy URL — czy w indeksie, jaki
  canonical wybrał Google, skąd zna ten adres), `inspect-batch` (próbka URL-i z pliku)
  oraz `sitemaps`. Do tego `diagnose` — sitemapy, ruch i werdykt strony głównej w jednym
  wywołaniu, i `sites`, które wypisuje wszystkie property widoczne dla loginu.

  ```bash
  npm run gsc:auth                                  # autoryzacja (patrz ONBOARDING krok 7)
  node ".claude/skills/gsc-connector/scripts/cli.js" --action=sites
  node ".claude/skills/gsc-connector/scripts/cli.js" --action=query --site=zielonyogrod --days=90 --dimensions=page
  ```

  **Bez zależności npm** — działa na wbudowanym `fetch` (Node 18+). Klienta OAuth bierze
  z konektora Google Ads, więc cała konfiguracja to włączenie **jednego** API w tym samym
  projekcie GCP i jedna zgoda. Token trzyma osobno (`~/.ads-agent/gsc-token.json`).

  Dwie rzeczy, które konektor robi za Ciebie, bo bez nich Search Console myli:

  - **`sc-domain:example.com` i `https://example.com/` to dwa różne obiekty.** O formę,
    której konto nie posiada, Google pyta się **403** — jak o brak uprawnień. Przy 403/404
    konektor dopytuje API i wypisuje, co ten login naprawdę ma dla tej domeny.
  - **Dane ostateczne są opóźnione o 2–3 dni.** Świeży zakres bywa pusty i wygląda jak
    spadek ruchu; przy zerze wierszy konektor mówi to wprost i podpowiada `--data-state=all`.

  Property wskazujesz aliasem konta z `.claude/accounts.json` (nowe pola `gscSite`
  i `gscProfile`), więc `--site=zielonyogrod` celuje w tego samego klienta co
  `--account=zielonyogrod` w Adsach i `--property=zielonyogrod` w GA4. Gdy property są
  rozrzucone po kilku loginach Google, każdy login autoryzujesz jako osobny profil tokena;
  przy jednym loginie widzącym wszystko profile są zbędne.

---

## 2026-08-18

### Dodane

- **Nowy skill `ga4-connector`** — dane z Google Analytics 4 i konfiguracja usługi,
  **tylko do odczytu**. Zakres OAuth to `analytics.readonly`, więc konektor nie jest
  w stanie niczego zmienić w usłudze klienta.

  Raporty: `traffic` (kanały), `sources`, `campaigns`, `landing-pages`, `ecommerce`
  (produkty), `cohort` (kohorty miesięczne), `realtime` (ostatnie 30 minut) oraz
  `report` — dowolne zestawienie wymiarów i metryk z filtrami i sortowaniem.

  Konfiguracja usługi: `properties` (wszystkie usługi widoczne dla konta razem z ID),
  `streams` (strumienie + measurement ID), `key-events`, `custom-dimensions`,
  `attribution` (model i okna konwersji), `ads-links` (czy usługa jest spięta z kontem
  Google Ads), `metadata`. Do tego `diagnose` — strumienie, połączenie z Ads, atrybucja
  i udział ruchu Direct w jednym wywołaniu, pod pytanie „dlaczego GA4 nie zgadza się
  z Adsami".

  ```bash
  npm run ga4:auth                                  # autoryzacja (patrz ONBOARDING krok 6)
  node ".claude/skills/ga4-connector/scripts/cli.js" --action=properties
  node ".claude/skills/ga4-connector/scripts/cli.js" --action=traffic --property=123456789 --days=30
  ```

  **Bez zależności npm** — działa na wbudowanym `fetch` (Node 18+), `npm install` nie jest
  potrzebny. Klienta OAuth bierze z konektora Google Ads (`~/google-ads.yaml`), więc cała
  konfiguracja to włączenie dwóch API w tym samym projekcie GCP i jedna zgoda. Token trzyma
  osobno (`~/.ads-agent/ga4-token.json`) — zakresy Adsów i GA4 są różne i nie wolno ich
  mieszać.

- **Kilka kont Google jednocześnie.** Jeden login rzadko widzi wszystkie usługi klientów.
  Profil = nazwany plik tokena, więc loginy nie nadpisują się nawzajem:

  ```bash
  node ".claude/skills/ga4-connector/scripts/auth.js" --step=url --profile=firma2
  node ".claude/skills/ga4-connector/scripts/cli.js" --action=profiles
  ```

  Autoryzacja bez `--profile` ostrzega, zanim nadpisze token domyślny.

- **Rejestr kont obsługuje GA4.** W `.claude/accounts.json` doszły dwa opcjonalne pola:
  `ga4PropertyId` (usługa GA4 klienta) i `ga4Profile` (login, który ją widzi). Dzięki temu
  `--property=<alias>` w GA4 wskazuje tego samego klienta co `--account=<alias>` w Adsach,
  a właściwy token dobiera się sam. **Istniejące rejestry działają bez zmian** — oba pola
  są opcjonalne, a `gads-connector` je ignoruje.

### Zmienione

- `references/accounts.example.json` (`gads-connector`) — opis nowych pól `ga4PropertyId`
  i `ga4Profile`.

---

## 2026-07-27

### Dodane

- **Nowy skill `gads-wykluczenia-hasel`** — znajduje wyszukiwane hasła przepalające
  budżet i generuje raport HTML z dwiema listami per kampania („Pewne — do wykluczenia"
  i „Do sprawdzenia") oraz listami gotowymi do wklejenia w Google Ads. Łączy cztery
  sygnały: wydajność z 30 dni, rok bez konwersji, dopasowanie do słów kluczowych
  i ocenę AI znającą ofertę klienta. Obejmuje Search, DSA, AI Max, Shopping i PMax.
  Tylko odczyt — niczego nie zmienia na koncie. Wymaga skonfigurowanego `gads-connector`.

  ```bash
  node ".claude/skills/gads-wykluczenia-hasel/scripts/wykluczenia-hasel.js" --account=1234567890 --open
  ```

  Przepływ jest **dwuprzebiegowy**: pierwszy przebieg zapisuje hasła do oceny, Claude je
  ocenia znając ofertę, drugi przebieg wciąga werdykty. W folderze raportu powstają
  `kontekst.md` (opis oferty — wypełnij, to najmocniej podnosi jakość) i
  `status-kierowanie.md` (pamięć między rundami). Test offline, bez API:
  `node ".claude/skills/gads-wykluczenia-hasel/scripts/smoke-test.js"`.

- **`CHANGELOG.md`** — ten plik.

### Zmienione

- `README.md` — skill dopisany do drzewa katalogów i tabeli Skills.
