# ModelEval Arena

Ocena i porównywanie odpowiedzi prawdziwych modeli językowych AI (inspiracja: LMSYS Chatbot Arena).

```
ModelEval/
├── client/   # React + Vite + Tailwind (Interfejs Areny, Ustawienia, Benchmark, Dashboard)
└── server/   # Express + SQLite + Uniwersalny klient LLM (OpenRouter / OpenAI-compatible API)
```

## Konfiguracja API modeli (OpenRouter / OpenAI)

Aplikacja pobiera nowe odpowiedzi od skonfigurowanego dostawcy. Pierwsze uruchomienie może wczytać archiwalne dane demonstracyjne z dołączonej bazy SQLite. Klucz API można ustawić w interfejsie albo w pliku `.env`.

### 1. W interfejsie aplikacji (zalecane)
Kliknij przycisk **„Ustawienia API ⚙️”** w menu bocznym lub na pasku Areny. Możesz tam:
- Wkleić klucz API dostawcy. Interfejs zapamiętuje go w `localStorage` danego profilu przeglądarki.
- Zmienić **Base URL** (domyślnie `https://openrouter.ai/api/v1`, ale możesz podać oficjalne OpenAI `https://api.openai.com/v1`, Groq `https://api.groq.com/openai/v1` czy lokalną Ollamę `http://localhost:11434/v1`).
- Wybrać domyślne modele do pojedynków (np. `google/gemma-4-31b-it:free`, `openai/gpt-4o-mini`, `anthropic/claude-sonnet-4.5`).
- Przetestować połączenie przyciskiem **„Testuj połączenie”**.

### 2. Za pomocą pliku `.env`
Skopiuj plik `.env.example` do `.env`:
```bash
cp .env.example .env
```
I uzupełnij klucz:
```env
OPENROUTER_API_KEY=sk-or-v1-twoj-klucz-openrouter
OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
DEFAULT_MODEL_A=google/gemini-2.5-flash
DEFAULT_MODEL_B=openai/gpt-4o-mini
```

---

## Uruchomienie aplikacji

Z katalogu głównego projektu:

```bash
npm ci
npm run dev
```

- **Aplikacja Webowa:** [http://localhost:5173](http://localhost:5173)  
- **Backend API:** [http://localhost:3001](http://localhost:3001)  

Uruchomienie osobno:

```bash
npm run dev:web   # uruchamia tylko frontend (Vite)
npm run dev:api   # uruchamia tylko backend (Express + TSX)
npm run db:reset     # usuwa lokalną bazę (przy starcie API wczyta snapshot demo)
npm run db:snapshot  # odświeża server/data/demo.sqlite z bieżących wyników (do commit)
```

Lokalna baza (`server/data/modeleval.sqlite`) jest w `.gitignore`. W repo jest snapshot **`server/data/demo.sqlite`** (ranking + ocenione pary) — przy pierwszym starcie API, gdy brakuje lokalnej bazy, jest z niego kopiowany.

Zweryfikowane środowisko tej wersji to Node.js 26.1.0 i npm 11.13.0. Plik blokady zawiera zależności obu workspace’ów. API nasłuchuje na interfejsie lokalnym, a Vite przekazuje żądania z prefiksem `/api` do Express.

## Sprawdzenie lokalne

```bash
npm test
npx tsc -p server/tsconfig.json
npm run lint -w modeleval-client
npm run build
```

Testy backendu używają kopii demonstracyjnej w katalogu tymczasowym i symulowanego klienta dostawcy. Testy renderowania sprawdzają typową i niepoprawną składnię Markdown oraz LaTeX.

- **Arena.** Na danych demonstracyjnych przełącz motyw i przejrzyj długą odpowiedź. Aplikacja obsługuje tabele GFM, kod oraz matematykę w delimitrach Markdown i LaTeX. Na zatwierdzonym przebiegu otwórz nową parę, zapisz głos i porównaj dane przed oraz po głosie. Rubryka jest opcjonalna. Po otwarciu rubryki ustaw oceny obu odpowiedzi przed zapisaniem głosu.
- **Benchmark.** Wyeksportuj JSON lub CSV i zaimportuj plik ponownie. Identyczne zadania zostaną pominięte. Zmień treść lub referencję zadania i sprawdź numer rewizji oraz skrót wersji kolekcji. W CSV `expectedElements` jest tablicą JSON. Eksport CSV zabezpiecza komórki interpretowane przez arkusze jako formuły. JSON jest formatem do wiernego przenoszenia danych i odtwarzania badań.
- **Eksperymenty.** Utwórz szkic i wybierz **Oszacuj**. To sprawdza plan i limit zapytań lokalnie. Podczas zatwierdzonego przebiegu **Anuluj** zatrzymuje kolejne wywołania. **Wznów** kontynuuje plan od kolejnego kroku z tym samym adresem dostawcy.
- **Dashboard.** Wybierz pochodzenie **Snapshot demo** oraz **Historyczna**, aby obejrzeć przykładowy ranking. Dla nowego badania wybierz **Nowe badania** i jego identyfikator eksperymentu. Przełącz między **Ludzka anonimowa** i **AI Judge**, aby porównać osobne wyniki.

Poniższy przykład uruchamia interfejs na osobnej kopii bazy. Polecenia PowerShell wykonaj w katalogu repozytorium.

```powershell
$modelevalTestDb = Join-Path ([System.IO.Path]::GetTempPath()) ("modeleval-manual-" + [guid]::NewGuid() + ".sqlite")
Copy-Item -LiteralPath 'server/data/demo.sqlite' -Destination $modelevalTestDb
$env:MODELEVAL_DB_PATH = $modelevalTestDb
npm.cmd run dev
```

## Architektura i API

React i Vite obsługują Arenę, benchmark, eksperymenty i dashboard. Express waliduje żądania, wykonuje połączenia z API zgodnym z OpenAI oraz utrwala wyniki w SQLite. Warstwa prezentacji backendu układa odpowiedzi w kolejności paneli. Dla anonimowej pary zwraca ich treść i neutralny status aż do zapisu głosu. Zapisy głosów przeliczają pochodne statystyki. Referencje i szablony są wersjonowane, a oceny sędziego mają odrębną historię.

| API | Działanie |
| --- | --- |
| `GET /api/health`, `GET /api/models` | Stan usługi i katalog modeli. |
| `GET /api/arena`, `GET /api/arena/:id` | Pary w kolejności paneli A/B. Pola identyfikujące odpowiedzi pojawiają się po głosie lub w trybie jawnym. |
| `POST /api/arena/generate` | `promptText`, `promptVariant` i modele. Opcjonalny `promptVariantB` uruchamia porównanie dwóch wariantów modelu `modelAId`, z tą samą temperaturą i limitem tokenów. |
| `POST /api/arena/:id/vote` | `vote` jest względem paneli `a_wins`, `b_wins`, `tie`, `both_bad`. Pola `rubricA` i `rubricB` przyjmują liczby całkowite 1–5. Pierwszy zapis głosu anonimowego ujawnia parę i zamyka głosowanie. |
| `POST /api/arena/:id/judge`, `POST /api/arena/judge-pending` | Ocena sędziego. `config.judgeModel` wybiera model. Opcjonalne `firstPanel` (`A` lub `B`) ustala kolejność pojedynczej oceny. `experimentId` zawęża ocenę zbiorczą. |
| `GET /api/benchmark`, `POST /api/benchmark/import` | Manifest kolekcji z SHA-256 oraz atomowy import `{format,text}`. JSON przyjmuje tablicę zadań albo manifest. CSV używa nagłówków z eksportu. |
| `POST /api/tasks`, `PUT /api/tasks/:id`, `PUT /api/prompts/:id` | Zapis z walidacją i nową rewizją po zmianie treści. Edytowany szablon zawiera `{{task}}`. |
| `POST /api/experiments` | Zapis konfiguracji i migawki wybranych zadań. `promptVariants` zawiera identyfikatory A/B/C, `maxRequests` ogranicza wywołania, a `maxCostUsd` ustala opcjonalny budżet. |
| `POST /api/experiments/:id/preview`, `/run`, `/cancel`, `GET /api/experiments/:id/runs` | Profil planu, start lub wznowienie przez `resumeRunId`, anulowanie kolejnych wywołań i historia. |
| `GET /api/analytics/scoped` | Parametry `origin`, `assessment`, `model`, `variant`, `category`, `experiment`. Wartości `assessment` to `human`, `human_open`, `ai`, `historical`. |

## Plan końcowego eksperymentu A/B/C

1. Wybierz po jednym zadaniu z każdej z dziewięciu kategorii. Zapisz manifest benchmarku i właściwe rewizje promptów. **A** jest bazowym zero-shot, **B** dodaje rolę i ograniczenia, **C** dodaje przykład samokontroli. Obecną treść szablonów można odczytać w zakładce Eksperymenty.
2. Przed badaniem zapisz hipotezę i główną miarę, np. udział wygranych C względem A w ocenie anonimowej. Zachowaj pary A–B, A–C i B–C dla każdego zadania. Użyj jednego ustalonego modelu, temperatury 0,2, tego samego limitu odpowiedzi i dwóch powtórzeń. Taki plan obejmuje 54 pary i 108 planowanych wywołań modeli. Oszacuj koszt w aplikacji przed zatwierdzeniem.
3. Przeprowadź anonimową ocenę ludzką. Zapisz werdykt i oceny rubryki. Oddzielny eksperyment modeli wymaga jednego wspólnego wariantu oraz tych samych zadań i ustawień dla wszystkich modeli.
4. Uruchom AI Judge dla tego samego zbioru po zapisaniu ocen ludzkich. Zapisz rzeczywisty identyfikator sędziego, wersję promptu, czas i koszt. Zaplanuj do 54 dodatkowych wywołań dla jednego werdyktu na parę. W podpróbie celowo podaj każdą parę w obu kolejnościach i odnotuj zmiany werdyktu. Dla preferencji własnego modelu porównaj sędziego uczestniczącego w pojedynkach z neutralnym sędzią. Dla długości sprawdź próbę dopasowanych jakościowo odpowiedzi. Każdy dodatkowy test ma własny limit i liczebność.
5. Eksportuj nowe wyniki dla identyfikatora eksperymentu. Zapisz liczbę par, błędy API, rozkład wyników i podstawę oznaczeń halucynacji. W raporcie pokaż porównania parami, wielkość próby oraz przykłady poprawy, braku poprawy i nieudanych generacji. Podaj faktycznie użyte modele, daty, ustawienia, wersje i wkład AI w projekt.

## Ograniczenia i ochrona danych

- Losowa kolejność i redakcja API ukrywają przypisanie modelu do panelu. Autor odpowiedzi może sam zdradzić swoją tożsamość w treści, a recenzent może rozpoznać styl lub znać zestaw kandydatów.
- Wynik sędziego stanowi ocenę modelu. Flagi halucynacji wymagają weryfikacji z referencją lub źródłem. Surowe oceny sprzed migracji pozostały historyczne. Starsze uruchomienia wariantu C mogły otrzymywać kryteria zawierające rozwiązanie, więc do porównania A/B/C użyj nowego przebiegu.
- Limit zapytań kontroluje liczbę rezerwacji i wyłącza próby automatyczne w przebiegu. Budżet USD opiera się na estymacji cen i zapisanych pomiarach. Dostawca rozlicza wysłane zapytania. Po przerwaniu procesu krok o niepewnym wykonaniu jest odnotowany w historii i pomijany przy wznowieniu.
- Routing dostawcy, wersje modeli, dostępność, opóźnienia i ceny mogą się zmieniać mimo tych samych ustawień. W raporcie zapisuj modele rzeczywiste oraz przedział czasowy badania.
- Do zewnętrznego API wysyłaj tylko dane dopuszczone do przekazania. Używaj zadań własnych, publicznych lub danych syntetycznych. Przed rozpowszechnieniem eksportu sprawdź źródła, licencje oraz obecność danych w zadaniach i odpowiedziach. Do repozytorium należy kod i przygotowane materiały, a klucz, baza robocza i prywatne eksporty mają pozostać lokalne.
