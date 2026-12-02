# ModelEval Arena — stan projektu

Stan roboczy na 2 grudnia 2026 r. Gałąź `modeleval-v2` była zgodna z GitHubem na commicie `ae4cb8d` przed rozpoczęciem sesji. Udostępniony czat potwierdził ten punkt oraz brak wcześniejszego wdrożenia renderera Markdown. Opisane poniżej zmiany są w lokalnym katalogu roboczym.

## Wymagania przedmiotu

- Działający prototyp porównuje modele na tym samym zadaniu albo wersje promptów na jednym modelu. Arena obsługuje losową kolejność, anonimowy głos, osobną rubrykę oraz ocenę AI.
- Benchmark obejmuje dziewięć wymaganych kategorii. Zawiera kryteria, opcjonalne odpowiedzi referencyjne i wersje zadań. Eksperyment zapisuje migawkę wybranego zbioru i identyfikuje wersje używanych szablonów.
- Dashboard obejmuje ranking Elo, wyniki wariantów, koszty, średnią i medianę czasu, liczby tokenów, błędy API, podejrzenia halucynacji i zgodność ocen.
- [README.md](README.md) opisuje odtworzenie eksperymentu oraz analizę ograniczeń metodologicznych, etycznych, prawnych i związanych z prywatnością. Do ukończenia raportu potrzebne są wyniki końcowego badania i zweryfikowane przykłady odpowiedzi.

## Etapy i weryfikacja

### Etapy 2, 3A i 3B — stan bazowy zweryfikowany

Istniejący klient API, Elo i pochodzenie danych były w `ae4cb8d`. Przed zmianami przeszły 23 testy, kompilacja, lint frontendu i kontrola typów backendu. Na tej podstawie rozpoczęto zmiany w istniejącym prototypie.

### Etap 4A — renderowanie odpowiedzi

- Pliki `client/src/components/ResponseMarkdown.tsx`, `client/src/index.css`, `client/src/pages/Arena.tsx`, `client/package.json` i `package-lock.json`. Renderer obsługuje Markdown GFM i LaTeX z KaTeX. Surowy HTML jest pomijany, a znaczniki obrazów są zastępowane opisem. Wzory mają ograniczenia ekspansji i rozmiaru. Kod występuje jako tekst.
- Testy renderowania sprawdziły nagłówki, listy, tabelę, kod, oba zestawy delimiterów matematycznych, niepoprawne wzory i niedozwolone elementy. W przeglądarce sprawdzono dwa wzory, tabelę oraz przewinięcie długiej odpowiedzi w obu motywach na osobnej kopii SQLite.
- Ręcznie przejdź do Areny na kopii bazy demonstracyjnej, otwórz dłuższą parę i przełącz jasny/ciemny motyw.

### Etap 4B — anonimowa ocena

- Pliki `server/src/db.ts`, `server/src/index.ts`, `server/src/services/pairFactory.ts`, `client/src/pages/Arena.tsx` i typy API. Backend zwraca odpowiedzi według losowej kolejności paneli. Dopiero zapis ludzkiego głosu udostępnia nazwę, koszt, czas, tokeny i metadane. Głos anonimowy jest zamykany po ujawnieniu. Ujawnione pary są źródłem szczegółów w dashboardzie. Automatyczna ocena na żywo w Eksperymentach oznacza tryb jawny.
- Testy sprawdziły wszystkie cztery głosy, rubrykę, odmowę ponownej zmiany głosu, brak ujawnienia przez katalog, eksport i analitykę oraz jedną i dwie awarie generacji. Samoidentyfikacja w treści i rozpoznawanie stylu są nadal możliwe.
- Ręcznie w zatwierdzonym przebiegu porównaj odpowiedź API dla pary przed głosem i po głosie.

### Etap 4C — warianty promptów

- Pliki `server/src/data/mockData.ts`, `server/src/services/pairFactory.ts`, `server/src/db.ts`, `server/src/index.ts`, `client/src/pages/Arena.tsx` i `client/src/pages/Experiments.tsx`. Warianty bazowe to A v3, B v6 i C v5. Migracja podnosi rewizje wyłącznie dla rozpoznanych domyślnych szablonów. Kryteria i odpowiedzi referencyjne trafiają do oceniających. Generacja używa treści wspólnego zadania, a wariant i wersja są zapisane przy odpowiedzi.
- Testy porównały treść wysłanych promptów, model, temperaturę i limit tokenów. Stare wyniki C mogą być obciążone przekazaniem kryteriów zawierających rozwiązanie.
- W Arenie wybierz **Jeden model · dwa warianty promptu**. W Eksperymentach wybierz jeden model oraz A/B/C, aby uzyskać plan wszystkich trzech par.

### Etap 5 — AI Judge

- Pliki `server/src/services/judge.ts`, `server/src/db.ts`, `server/src/index.ts`, `server/src/services/researchMetrics.ts`, `client/src/pages/Arena.tsx` i `client/src/components/ScoreRubric.tsx`. Sędzia ma odrębną historię z identyfikatorem modelu, wersją promptu, kosztem, czasem, uzasadnieniem poszczególnych kryteriów i zapisem kolejności. Błędna odpowiedź sędziego odrzuca ocenę. Wynik AI jest ukryty w anonimowej parze do oddania głosu.
- Testy sprawdziły błędny JSON i rubrykę, niezależność ludzkiego głosu od AI oraz przypisanie werdyktu przy zmianie kolejności. Dashboard pokazuje zgodność i częstości wraz z mianownikami. Efekty w rzeczywistym badaniu wymagają zatwierdzonej i zebranej próby.
- Po zatwierdzeniu wywołań sprawdź **Sędzia LLM** dla ocenionej pary. Dwa wywołania z różnym `firstPanel` odtwarzają kontrolę kolejności.

### Etap 6 — benchmark

- Pliki `server/src/services/benchmark.ts`, `server/src/data/mockData.ts`, `server/src/db.ts`, `server/src/index.ts`, `client/src/pages/Benchmark.tsx`, `client/src/data/labels.ts` i `client/src/utils/export.ts`. Import plików działa atomowo, historia przechowuje rewizje, a zapis pary zachowuje zakres danych dostępnych sędziemu w chwili generowania.
- Testy zweryfikowały zestaw kategorii, migawkę bez utraty istniejących par, wieloliniowy CSV, identyczny import, odrzucenie błędnego pakietu i rejestrowanie rewizji.
- Otwórz zakładkę **Benchmark**, pobierz plik i wybierz **Import CSV / JSON**. Zmień odpowiedź referencyjną na kopii bazy, aby zobaczyć zmianę wersji.

### Etap 7 — zarządzanie eksperymentami

- Pliki `server/src/services/experiments.ts`, `server/src/services/experimentRuns.ts`, `server/src/services/llm.ts`, `server/src/db.ts`, `server/src/index.ts` i `client/src/pages/Experiments.tsx`. Szkic i przebieg zapisują ustawienia, wersję benchmarku i plan. Historia przechowuje postęp, rozliczenie i informacje o błędach. Anulowanie zatrzymuje kolejne wywołania. Wznowienie korzysta z zapisanego planu i adresu dostawcy.
- Testy z symulowanym dostawcą potwierdziły prognozę bez wywołań, limit dwóch zapytań, ochronę przed równoległym startem, anulowanie i wznowienie bez powtórzenia skończonego kroku. Budżet USD opiera się na estymacji, a rozliczenie dostawcy może się różnić. Konfiguracja uruchomieniowa zakłada pojedynczą lokalną instancję API.
- W Eksperymentach przygotuj szkic i wybierz **Oszacuj**. Po zatwierdzeniu rzeczywistych wywołań sprawdź **Anuluj**, **Wznów** i **Historia i błędy**.

### Etap 8 — dashboard

- Pliki `server/src/services/researchMetrics.ts`, `server/src/services/analytics.ts`, `server/src/index.ts`, `client/src/pages/Dashboard.tsx` i `client/src/api/client.ts`. Filtry obejmują pochodzenie, typ oceny, model, wariant, kategorię zadania i eksperyment. Raport pokazuje próbę, rozbieżności, brakujące odczyty i zmiany werdyktu sędziego przy odwróceniu kolejności.
- Testy sprawdziły oddzielenie ocen ludzkich i AI, liczbę odpowiedzi zweryfikowanych, znane koszty i brakujące pomiary. W przeglądarce otwarto ranking historyczny snapshotu demonstracyjnego i zweryfikowano dane w tabeli.
- W Dashboardzie użyj **Snapshot demo** do kontroli wyświetlania. Wybierz **Nowe badania** i identyfikator eksperymentu do analizy własnych danych.

### Etap 9 — gotowość techniczna i badanie

- Testy to `server/src/arena.test.ts`, `server/src/services/*.test.ts` i `client/test/ResponseMarkdown.test.tsx`. Weryfikacja obejmuje testy jednostkowe, integracyjne, migrację na kopii SQLite, kontrolę typów, lint, kompilację i próbę uruchomienia lokalnego.
- Końcowy wynik `npm test` to 38 pozycji po stronie backendu i 4 po stronie renderowania React. Kontrola typów backendu, lint i kompilacja frontendu zakończyły się powodzeniem.
- Vite zgłasza znane ostrzeżenie o rozmiarze głównego pakietu JS. Kompilacja kończy się powodzeniem.
- Następne zadanie to ustalenie modeli, zatwierdzenie kosztów i wykonanie badania z [planu A/B/C](README.md#plan-końcowego-eksperymentu-abc). Po badaniu uzupełnij wyniki, przypadki błędów, rzeczywiste ograniczenia odtwarzalności i sprawozdanie PDF. Wyniki testów z symulowanym dostawcą służą wyłącznie do weryfikacji kodu.
