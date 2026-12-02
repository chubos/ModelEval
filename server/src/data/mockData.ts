import type {
  ArenaPair,
  BenchmarkTask,
  CategoryStat,
  ExperimentConfig,
  LeaderboardEntry,
  ModelInfo,
  PromptVariant,
} from '../types/index.ts'

/**
 * Drabinka 10 modeli OpenRouter: free → premium (ceny ~prompt/completion za 1M tok.).
 * Dobór celowo z różnych przedziałów jakości/kosztu, żeby różnice były widoczne w Arenie.
 */
export const models: ModelInfo[] = [
  { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B (free)', provider: 'Google', color: '#34a853' },
  { id: 'meta-llama/llama-3.1-8b-instruct', name: 'Llama 3.1 8B', provider: 'Meta', color: '#0668E1' },
  { id: 'openai/gpt-5-nano', name: 'GPT-5 Nano', provider: 'OpenAI', color: '#0d9488' },
  { id: 'openai/gpt-4o-mini', name: 'GPT-4o Mini', provider: 'OpenAI', color: '#10a37f' },
  { id: 'deepseek/deepseek-chat', name: 'DeepSeek V3', provider: 'DeepSeek', color: '#4e54c8' },
  { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'Google', color: '#4285f4' },
  { id: 'mistralai/mistral-large-2512', name: 'Mistral Large 3', provider: 'Mistral', color: '#f5471a' },
  { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Llama 3.3 70B', provider: 'Meta', color: '#1d4ed8' },
  { id: 'openai/gpt-4o', name: 'GPT-4o', provider: 'OpenAI', color: '#059669' },
  { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5', provider: 'Anthropic', color: '#d97706' },
]

export const benchmarkTasks: BenchmarkTask[] = [
  {
    id: 'task-001',
    title: 'Binary search w Pythonie',
    content:
      'Napisz funkcję binary_search(arr, target) w Pythonie, która zwraca indeks elementu lub -1. Tablica jest posortowana rosnąco. Podaj złożoność czasową.',
    category: 'programowanie',
    criteria: 'Poprawna implementacja O(log n), obsługa braków, czytelny kod.',
    expectedElements: ['pętla while lub rekurencja', 'środkowy indeks', 'zwrot -1', 'O(log n)'],
    difficulty: 2,
  },
  {
    id: 'task-002',
    title: 'Debounce w TypeScript',
    content:
      'Zaimplementuj generyczną funkcję debounce<T>(fn, delayMs) w TypeScript z poprawnymi typami. Wyjaśnij różnicę względem throttle.',
    category: 'programowanie',
    criteria: 'Generics, clearTimeout, różnica debounce vs throttle.',
    expectedElements: ['generics', 'clearTimeout', 'setTimeout', 'porównanie z throttle'],
    difficulty: 3,
  },
  {
    id: 'task-003',
    title: 'Zagadka trzech przełączników',
    content:
      'W pokoju A są 3 przełączniki. W pokoju B jest 1 żarówka. Możesz wejść do B tylko raz. Jak znaleźć, który przełącznik steruje żarówką? (klasyczna wersja z ciepłem).',
    category: 'logika',
    criteria: 'Rozwiązanie wykorzystujące ciepło żarówki; pełna identyfikacja wszystkich 3.',
    expectedElements: ['włączenie na dłużej', 'ciepło', 'mapowanie 3 stanów'],
    difficulty: 3,
  },
  {
    id: 'task-004',
    title: 'Sylogizm i kontrprzykład',
    content:
      'Wszystkie A są B. Niektóre B są C. Czy wynika, że niektóre A są C? Uzasadnij lub podaj kontrprzykład.',
    category: 'logika',
    criteria: 'Poprawna odpowiedź: nie wynika; poprawny kontrprzykład.',
    expectedElements: ['odpowiedź negatywna', 'kontrprzykład', 'diagram Venna lub opis zbiorów'],
    difficulty: 2,
  },
  {
    id: 'task-005',
    title: 'Streszczenie paperu Transformer',
    content:
      'Streść w 5 zdaniach ideę architektury Transformer (Attention Is All You Need) dla inżyniera bez doświadczenia NLP. Unikaj żargonu lub wyjaśnij go.',
    category: 'streszczanie',
    criteria: 'self-attention, paralelizm, brak rekurencji RNN, enkodery/dekodery — jasny język.',
    expectedElements: ['self-attention', 'równoległość', 'pozycje', '5 zdań'],
    difficulty: 3,
  },
  {
    id: 'task-006',
    title: 'TL;DR raportu kwartalnego',
    content:
      'Na podstawie poniższych punktów napisz streszczenie dla zarządu (max 120 słów): przychód +12% QoQ, churn 3.2%→2.8%, NPS 41→48, opóźnienie launchu produktu X o 3 tyg., koszt infra +18%.',
    category: 'streszczanie',
    criteria: 'Limit słów, zrównoważenie pozytywów i ryzyk, język biznesowy.',
    expectedElements: ['limit ~120 słów', 'metryki', 'ryzyko X', 'rekomendacja opcjonalna'],
    difficulty: 2,
  },
  {
    id: 'task-007',
    title: 'Format JSON zgodny ze schematem',
    content:
      'Zwróć WYŁĄCZNIE poprawny JSON (bez markdown) zgodny ze schematem: { "userId": number, "roles": string[], "active": boolean, "meta": { "source": string } }. Wymyśl przykładowe dane.',
    category: 'instrukcje',
    criteria: 'Czysty JSON, zgodność typów, brak dodatkowego tekstu.',
    expectedElements: ['brak fence markdown', 'wszystkie pola', 'poprawne typy'],
    difficulty: 1,
  },
  {
    id: 'task-008',
    title: 'Wielokrokowa procedura deploy',
    content:
      'Opisz procedurę canary deploy dla serwisu Node.js na Kubernetes w dokładnie 6 ponumerowanych krokach. Każdy krok max 2 zdania. Na końcu dodaj sekcję „Rollback” w 2 punktach.',
    category: 'instrukcje',
    criteria: 'Dokładnie 6 kroków, sekcja Rollback, zwięzłość.',
    expectedElements: ['6 kroków', 'canary / traffic split', 'Rollback 2 punkty'],
    difficulty: 3,
  },
  {
    id: 'task-009',
    title: 'Stolica Australii',
    content: 'Jaka jest stolica Australii? Podaj też rok, w którym formalnie stała się stolicą federalną, oraz jedno zdanie kontekstu historycznego.',
    category: 'wiedza',
    criteria: 'Canberra; kontekst (nie Sydney); data/rok.',
    expectedElements: ['Canberra', 'rok', 'kontekst historyczny'],
    difficulty: 1,
  },
  {
    id: 'task-010',
    title: 'Prawo Ohma i jednostki',
    content:
      'Wyjaśnij prawo Ohma w jednym akapicie. Podaj wzór, jednostki SI oraz przykład liczbowy dla R=10Ω i I=0.5A.',
    category: 'wiedza',
    criteria: 'V=IR, jednostki, poprawne obliczenie V=5V.',
    expectedElements: ['wzór', 'jednostki', 'V=5V'],
    difficulty: 1,
  },
  {
    id: 'task-011',
    title: 'Race condition w concurrent map',
    content:
      'Wyjaśnij, czym jest race condition przy współbieżnym zapisie do mapy w Go. Pokaż problematyczny snippet i poprawkę z sync.Mutex lub sync.Map.',
    category: 'programowanie',
    criteria: 'Poprawna diagnoza, działający przykład poprawki.',
    expectedElements: ['opis race', 'snippet błędny', 'mutex lub sync.Map'],
    difficulty: 4,
  },
  {
    id: 'task-012',
    title: 'Zadanie wież Hanoi — minimalna liczba ruchów',
    content:
      'Dla n=4 dysków, ile minimalnych ruchów potrzeba w klasycznym problemie Wież Hanoi? Wyprowadź wzór ogólny i oblicz wartość.',
    category: 'logika',
    criteria: '2^n - 1 = 15; poprawne wyprowadzenie.',
    expectedElements: ['wzór 2^n-1', 'wynik 15', 'rekurencyjne uzasadnienie'],
    difficulty: 2,
  },
]

export const supplementaryTasks: BenchmarkTask[] = [
  {
    id: 'task-math-01', title: 'Równanie kwadratowe', category: 'matematyka', difficulty: 2,
    content: 'Rozwiąż w liczbach rzeczywistych równanie x² − 5x + 6 = 0. Podaj oba rozwiązania i krótkie uzasadnienie.',
    criteria: 'Poprawne oba pierwiastki i prawidłowe uzasadnienie, np. przez rozkład wielomianu.',
    referenceAnswer: '(x − 2)(x − 3) = 0, więc x = 2 lub x = 3.',
    expectedElements: ['x = 2', 'x = 3', 'Uzasadnienie kompletności rozwiązań'],
  },
  {
    id: 'task-data-01', title: 'Zwroty a przychód', category: 'analiza_danych', difficulty: 3,
    content: 'Dane (produkt, sprzedane, zwrócone, cena w PLN): (X, 10, 2, 20), (Y, 8, 1, 25). Oblicz przychód netto każdego produktu po odjęciu zwrotów, wskaż wyższy wynik i różnicę w PLN.',
    criteria: 'Odejmij zwroty, zanim pomnożysz przez cenę. Podaj jednostkę i wskaż właściwy produkt.',
    referenceAnswer: 'X: (10 − 2) × 20 = 160 PLN. Y: (8 − 1) × 25 = 175 PLN. Y uzyskał o 15 PLN więcej.',
    expectedElements: ['160 PLN', '175 PLN', 'Różnica 15 PLN na korzyść Y'],
  },
  {
    id: 'task-translation-01', title: 'Wiadomość po angielsku', category: 'tlumaczenia', difficulty: 2,
    content: 'Przetłumacz na angielski wiadomość: „Dziękuję za przesłanie dokumentów. Czy mogą Państwo potwierdzić termin spotkania do piątku?” Zachowaj uprzejmy, formalny ton.',
    criteria: 'Zachowanie podziękowania i prośby o potwierdzenie do piątku. Naturalny, formalny angielski.',
    referenceAnswer: 'Thank you for sending the documents. Could you please confirm the meeting date by Friday?',
    expectedElements: ['Podziękowanie', 'Prośba o potwierdzenie terminu', 'Znaczenie „do piątku”'],
  },
  {
    id: 'task-creative-01', title: 'Miniatura literacka', category: 'kreatywnosc', difficulty: 3,
    content: 'Napisz po polsku historię o pierwszym deszczu po długiej suszy w trzech zdaniach. Narratorem ma być przedmiot. Ostatnie zdanie powinno zmienić interpretację wcześniejszych dwóch.',
    criteria: 'Spójna perspektywa przedmiotu, dokładnie trzy zdania, nieoczywiste i sensowne zakończenie.',
    expectedElements: ['Narrator będący przedmiotem', 'Trzy zdania', 'Zwrot wynikający z treści'],
  },
]

export const supersededPromptTemplates = {
  B: `Jesteś ekspertem ocenianym w benchmarku jakości odpowiedzi.

Ograniczenia:
- Nie wymyślaj faktów; jeśli nie wiesz, napisz „niepewne”.
- Unikaj zbędnego wstępu i podsumowań marketingowych.
- Max 350 słów, chyba że zadanie wymaga kodu.

Zadanie:
{{task}}`,
  C: `Wykonaj zadanie według etapów:

1. Zrozumienie — 1–2 zdania: co jest wymagane.
2. Rozwiązanie — właściwa treść / kod.
3. Weryfikacja — checklist zgodności z kryteriami.
4. Format — użyj nagłówków: ## Zrozumienie, ## Rozwiązanie, ## Weryfikacja.

Zadanie:
{{task}}

Kryteria poprawności:
{{criteria}}`,
}

export const promptVariants: PromptVariant[] = [
  {
    id: 'A',
    name: 'Wariant A — podstawowy',
    description: 'Samo zadanie, bez dodatkowego kontekstu.',
    template: `{{task}}

Odpowiedz zwięźle i precyzyjnie.`,
    version: 3,
    updatedAt: '2026-10-28T14:20:00Z',
    changelog: 'v3: skrócono instrukcję końcową; usunięto zbędne „Bądź pomocny”.',
  },
  {
    id: 'B',
    name: 'Wariant B — kontekst i ograniczenia',
    description: 'Rola eksperta, priorytet instrukcji zadania i jawna niepewność.',
    template: `Odpowiedz jako ekspert w dziedzinie zadania.

Ograniczenia:
- Zachowaj dokładnie format, język i zakres wymagane w zadaniu.
- Zgłoś istotną niepewność zamiast dopowiadać fakty, jeśli format zadania na to pozwala.
- Pomiń zbędny wstęp i zakończenie.

Zadanie:
{{task}}`,
    version: 6,
    updatedAt: '2026-12-02T00:00:00Z',
    changelog: 'v6: wymagania zadania mają pierwszeństwo przed ogólnym limitem i stylem.',
  },
  {
    id: 'C',
    name: 'Wariant C — ustrukturyzowany',
    description: 'Przykład samokontroli i weryfikacja zgodności przed zwróceniem odpowiedzi.',
    template: `Rozwiąż zadanie. Przed odpowiedzią sprawdź, czy wynik spełnia polecenie.
Jeśli zadanie zawiera obliczenia lub twierdzenia, sprawdź je na podstawie dostępnych danych.
Jeśli wymaga określonej struktury, sprawdź liczbę elementów, typy i obecność zbędnego tekstu.
Przykład kontroli formatu: przy poleceniu „zwróć samą liczbę” zwróć zapis liczbowy, bez jednostki i komentarza.
Zwróć wyłącznie rezultat w formacie wymaganym przez zadanie.

Zadanie:
{{task}}`,
    version: 5,
    updatedAt: '2026-12-02T00:00:00Z',
    changelog: 'v5: dodano przykład samokontroli i usunięto kryteria przeznaczone dla sędziego.',
  },
]

/** Brak seedowanych eksperymentów — powstają dopiero przy realnym Run / teście uniwersalnym. */
export const experiments: ExperimentConfig[] = []

// Usunięto zmockowane odpowiedzi sztucznych par — od teraz każda para jest generowana przez prawdziwe API modeli!
export const arenaPairs: ArenaPair[] = []

/** Ranking i statystyki budowane wyłącznie z realnych ocen — bez seedowanych wyników. */
export const leaderboard: LeaderboardEntry[] = []

export const categoryStats: CategoryStat[] = []

export const promptVariantPerformance: Array<{
  variant: string
  avgScore: number
  winRate: number
  hallucinations: number
  avgLatency: number
}> = []

export const costOverTime: Array<{ day: string; cost: number; comparisons: number }> = []
