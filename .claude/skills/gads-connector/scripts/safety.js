/**
 * SafetyLimits — pure guardrails that run before a mutation hits the account.
 *
 * The connector already forces a `--dry-run` preview, but a preview only *shows*
 * the change; it doesn't *stop* a dangerous one. These checks block the kinds of
 * mistakes that are expensive and hard to undo (a runaway budget jump), unless
 * the operator explicitly overrides with `--force`.
 *
 * Everything here is pure (no API calls) so it stays trivially testable offline.
 */

/** Max allowed daily-budget change, in percent, before a mutation is blocked. */
export const DEFAULT_MAX_BUDGET_CHANGE_PCT = 40;

/**
 * No-delete policy. The connector deliberately NEVER removes Google Ads resources
 * (campaigns, ad groups, keywords, etc.) — removal is permanent and irreversible.
 * Anything that can be paused should be paused, not deleted. There is no `--force`
 * override for this: deletion must be done by hand in the Google Ads UI.
 * The goal is that every change stays undoable; the two carve-outs below
 * (campaign negatives, listing-group leaves) are removals that are undoable.
 */
export const NO_DELETE_POLICY =
  'Connector nie usuwa zasobów Google Ads (kampanii, grup reklam, słów kluczowych itd.). ' +
  'Usuwanie jest nieodwracalne i celowo poza zakresem — zamiast tego użyj pauzy (PAUSED). ' +
  'Jeśli naprawdę musisz coś usunąć, zrób to ręcznie w panelu Google Ads.';

/** Statuses the connector refuses to set, because they remove the resource. */
export const FORBIDDEN_STATUSES = ['REMOVED'];

/**
 * Hard guard against turning a status mutation into a deletion. Throws with the
 * no-delete policy message for REMOVED (or any future removal status).
 * @param {string} status
 */
export function assertNotRemoval(status) {
  if (FORBIDDEN_STATUSES.includes(String(status).toUpperCase())) {
    throw new Error(`🛑 ${NO_DELETE_POLICY}`);
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * Carve-out from NO_DELETE_POLICY: NEGATIVE keywords (campaign or ad group)
 *
 * The policy exists so that every change the connector makes can be undone.
 * Removing a negative keyword is fully undoable: the criterion is pure
 * configuration (text + match type), carries no spend history of its own, and
 * re-adding the same text with the same match type (`add-negatives`) restores
 * exactly the state before. A negative also has no status field — it cannot be
 * paused — so removal is the only way to switch it off.
 *
 * The carve-out stays narrow:
 *   - criteria with `negative = TRUE` and `type = KEYWORD` only, on the one
 *     campaign or ad group named — never a positive keyword or a shared-list entry;
 *   - text AND match type must match exactly — `[donice betonowe]` never removes
 *     `"donice betonowe"`;
 *   - the result always prints the `add-negatives` command that undoes it.
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Pick the negatives to remove. Pure — `existing` is what the account
 * returns for the campaign or ad group, so the matching is testable offline. Text compares
 * case-insensitively with collapsed whitespace; match type must be identical.
 *
 * @param {Array<{resourceName: string, text: string, matchType: string}>} existing
 * @param {Array<{text: string, matchType: string}>} requested
 * @returns {{toRemove: Array<object>, notFound: Array<object>}}
 */
export function planNegativeRemoval(existing, requested) {
  const key = (t, m) => `${String(t).trim().toLowerCase().replace(/\s+/g, ' ')}|${String(m).toUpperCase()}`;
  const byKey = new Map((existing || []).map((e) => [key(e.text, e.matchType), e]));
  const toRemove = [];
  const notFound = [];
  for (const r of requested || []) {
    const hit = byKey.get(key(r.text, r.matchType));
    if (hit && !toRemove.includes(hit)) toRemove.push(hit);
    else if (!hit) notFound.push(r);
  }
  return { toRemove, notFound };
}

/* ────────────────────────────────────────────────────────────────────────────
 * The other carve-out from NO_DELETE_POLICY: listing-group filter leaves
 *
 * Every other resource the connector touches has a `status`, so "retire it"
 * means "pause it" and nothing is ever destroyed. A listing-group filter node
 * has no status field at all — and `type` (UNIT_INCLUDED / UNIT_EXCLUDED) is
 * IMMUTABLE in the API. So the only way to stop excluding a product type is to
 * remove that node and create its opposite. Google's own UI does exactly this.
 *
 * The carve-out is kept as narrow as it can be:
 *   - leaves only, never a SUBDIVISION (removing one cascades to its branch);
 *   - never the ROOT;
 *   - the replacement keeps the same parent and the same case_value, so the
 *     parent stays fully partitioned — the tree's shape is unchanged, one leaf
 *     just changes sign;
 *   - the asset group must still include something afterwards.
 *
 * What is genuinely lost: the node's id changes, so per-node historical stats in
 * the UI start from zero. The campaign- and product-level history is untouched.
 * Callers must surface that in the dry-run rather than bury it.
 * ──────────────────────────────────────────────────────────────────────────── */

/** Filter-node types, mirrored from queries.js so safety stays import-free. */
const UNIT_INCLUDED = 3;
const UNIT_EXCLUDED = 4;

/** Target keyword → the node type it means. */
export const LISTING_FLIP_TARGETS = { INCLUDED: UNIT_INCLUDED, EXCLUDED: UNIT_EXCLUDED };

/**
 * Decide whether one listing-filter leaf may be flipped, given the whole tree.
 *
 * Pure: `node` and `tree` are plain objects from `getListingFilterTree`, so the
 * whole decision is testable offline. Returns a reason instead of throwing, so a
 * simulation can report the objection.
 *
 * @param {object} node - the node to flip
 * @param {Array<object>} tree - every node of the same asset group
 * @param {'INCLUDED'|'EXCLUDED'} to - target state
 * @returns {{ok: boolean, reason: string|null, targetType: number|null, noop: boolean}}
 */
export function checkListingFilterFlip(node, tree, to) {
  const no = (reason) => ({ ok: false, reason, targetType: null, noop: false });
  const targetType = LISTING_FLIP_TARGETS[String(to || '').toUpperCase()];
  if (!targetType) {
    return no(`Nieprawidłowy cel "${to}". Dozwolone: INCLUDED, EXCLUDED.`);
  }
  if (!node) return no('Nie wskazano węzła do przełączenia.');

  if (!node.parentResourceName) {
    return no(
      `Węzeł ${node.id} to KORZEŃ drzewa — korzenia nie da się przełączyć. ` +
      'Korzeń jest podziałem, a nie liściem; zmiana zakresu całej grupy plików to przebudowa drzewa w panelu.'
    );
  }
  if (node.type !== UNIT_INCLUDED && node.type !== UNIT_EXCLUDED) {
    return no(
      `Węzeł ${node.id} to ${node.typeName}, a nie liść (UNIT_INCLUDED/UNIT_EXCLUDED). ` +
      'Connector nie rusza podziałów: usunięcie podziału kasuje całą gałąź pod nim. Zrób to ręcznie w panelu.'
    );
  }
  if ((node.childIds || []).length > 0) {
    return no(
      `Węzeł ${node.id} ma ${node.childIds.length} dzieci — to nie jest liść. Nic nie zmieniono.`
    );
  }
  if (node.type === targetType) {
    return { ok: true, reason: null, targetType, noop: true };
  }
  // Excluding the last included leaf would leave the asset group serving nothing.
  if (targetType === UNIT_EXCLUDED) {
    const includedLeft = (tree || []).filter(
      (n) => n.type === UNIT_INCLUDED && String(n.id) !== String(node.id)
    ).length;
    if (includedLeft === 0) {
      return no(
        `To ostatni włączony węzeł w grupie plików "${node.assetGroupName}" — po wykluczeniu grupa nie pokazywałaby żadnego produktu. ` +
        'Jeśli chcesz wyłączyć całą grupę plików, użyj update-asset-group-status --status=PAUSED.'
      );
    }
  }
  return { ok: true, reason: null, targetType, noop: false };
}

/** Subdivision node type, mirrored from queries.js. */
const SUBDIVISION = 2;

/** How many custom labels a product feed has (custom_label_0 … custom_label_4). */
export const CUSTOM_LABEL_COUNT = 5;

/**
 * Decide HOW a `custom_label_N = <value>` exclusion can be put into a PMax tree.
 *
 * The exclusion belongs on the FIRST split: there it covers every branch with one
 * node and the rest of the tree stays as it was. A label node deeper down protects
 * only its own branch, so it does not count as "already excluded".
 *
 *   noop     — the root splits on this label and the value is excluded.
 *   flip     — the root splits on this label and the value is included (a leaf or
 *              a whole branch): it becomes one excluded leaf.
 *   add      — the root splits on this label without the value: one new sibling.
 *   rebuild  — the root splits on something else: the label becomes the first split
 *              and the present tree moves under its "everything else" branch. Deeper
 *              splits on the same label are folded away on the way (Google forbids
 *              the same dimension twice on one path, and under the new root they
 *              would have nothing left to exclude).
 *
 * Pure: `tree` is what `getListingFilterTree` returns (after
 * `inferCatchAllDimensions`), so the whole decision is testable offline.
 *
 * @param {Array<object>} tree - every node of one asset group
 * @param {{index: number, value: string}} label - label slot (0-4) and its value
 * @returns {{ok: boolean, reason: string|null, mode: string|null, node: object|null, root: object|null}}
 */
export function checkLabelExclusion(tree, label) {
  const no = (reason) => ({ ok: false, reason, mode: null, node: null, root: null });
  const index = Number(label?.index);
  const value = String(label?.value ?? '').trim();

  if (!Number.isInteger(index) || index < 0 || index > CUSTOM_LABEL_COUNT - 1) {
    return no(`Nieprawidłowa etykieta ${label?.index}. Dozwolone: 0-${CUSTOM_LABEL_COUNT - 1} (custom_label_0 … custom_label_${CUSTOM_LABEL_COUNT - 1}).`);
  }
  if (!value) return no('Podaj wartość etykiety, np. --label-value="wyklucz".');
  if (!Array.isArray(tree) || tree.length === 0) {
    return no('Ta grupa plików nie ma drzewa filtrów (albo nie istnieje / jest usunięta). Nic nie zmieniono.');
  }

  const root = tree.find((n) => !n.parentResourceName);
  if (!root) return no('W drzewie nie ma korzenia — odczyt jest niepełny. Nic nie zmieniono.');
  if (root.type !== SUBDIVISION) {
    return no(
      `Korzeń tej grupy plików to ${root.typeName}, a nie podział. ` +
      'Taki kształt (cały katalog jednym węzłem) nie jest tu obsługiwany — dodaj pierwszy podział w panelu, potem wróć.'
    );
  }
  if (!tree.some((n) => n.type === UNIT_INCLUDED)) {
    return no('W tej grupie plików nie ma ani jednego włączonego węzła — nie ma czego chronić przed etykietą. Sprawdź grupę w panelu.');
  }
  const rootKids = tree.filter((n) => n.parentResourceName === root.resourceName);
  if (rootKids.length === 0) return no('Korzeń nie ma dzieci — odczyt jest niepełny. Nic nie zmieniono.');

  // The API reports the label slot as a ProductCustomAttributeIndex enum, where
  // INDEX0 = 2 — the two low values are UNSPECIFIED and UNKNOWN. Reading it as
  // the label number is the classic off-by-two here, so normalise in one place.
  const tenSlot = (n) => n?.dimension?.kind === 'product_custom_attribute' && Number(n.dimension.index) - 2 === index;

  if (rootKids.every(tenSlot)) {
    const wezel = rootKids.find((n) => n.dimension.value === value);
    if (!wezel) return { ok: true, reason: null, mode: 'add', node: null, root };
    if (wezel.type === UNIT_EXCLUDED) return { ok: true, reason: null, mode: 'noop', node: wezel, root: null };
    return { ok: true, reason: null, mode: 'flip', node: wezel, root: null };
  }

  // Zwinąć da się tylko podział, który rozróżnia „ta wartość / reszta". Inna jawna
  // wartość tej etykiety głębiej niesie własne kierowanie, które by przepadło.
  const inne = [...new Set(tree.filter((n) => tenSlot(n) && n.dimension.value != null && n.dimension.value !== value)
    .map((n) => n.dimension.value))];
  if (inne.length) {
    return no(
      `Drzewo dzieli się głębiej po custom_label_${index} także na inne wartości (${inne.join(', ')}). `
      + 'Przeniesienie etykiety na pierwszy podział skasowałoby to kierowanie. Przebuduj drzewo w panelu.'
    );
  }
  return { ok: true, reason: null, mode: 'rebuild', node: null, root };
}

/**
 * PMax zabrania, by ten sam WYMIAR powtórzył się na ścieżce od korzenia do liścia
 * (`SAME_DIMENSION_TYPE_BETWEEN_ANCESTORS`). Przebudowa wstawia nowy wymiar NAD całym
 * dotychczasowym drzewem, więc jeśli ten wymiar już gdzieś w drzewie występuje, plan jest
 * z góry nieważny — Google odrzuca go setką nieczytelnych błędów na operację.
 *
 * Wyłapujemy to przed wysyłką i mówimy wprost, co z tym zrobić. `pasuje` pozwala zawęzić
 * kolizję do konkretnego slotu etykiety (dwie różne etykiety to dwa różne wymiary).
 *
 * @returns {string|null} powód odmowy albo null, gdy przebudowa jest możliwa
 */
function kolizjaWymiaru(tree, root, kind, opisWymiaru, pasuje = () => true) {
  const wStarym = (tree || []).filter((n) => n !== root && n.parentResourceName
    && n?.dimension?.kind === kind && pasuje(n));
  if (!wStarym.length) return null;
  return `Ta grupa plików dzieli się już gdzieś po ${opisWymiaru} (${wStarym.length} `
    + `${wStarym.length === 1 ? 'węzeł' : 'węzłów'}), a przebudowa musiałaby wstawić ten sam wymiar NAD nimi. `
    + 'Performance Max na to nie pozwala: ten sam wymiar nie może wystąpić dwa razy na jednej ścieżce drzewa. '
    + 'Wyklucz przez etykietę z feedu (--action=add-label-exclusion) albo przebuduj drzewo w panelu.';
}

/**
 * Decide how to exclude a set of PRODUCT ITEM IDs from one PMax asset group.
 *
 * Sibling of `checkLabelExclusion`, and deliberately the same four verdicts — the
 * difference is that a label is one value while item ids come in batches, so the
 * plan carries three buckets instead of one node:
 *
 *   noop    - every id is already excluded.
 *   apply   - the root already splits on product_item_id, so each id is either
 *             flipped (present and included) or added next to its siblings.
 *   rebuild - the root splits on some other dimension, so product_item_id has to
 *             become the new first split and the whole present tree moves under
 *             its "everything else" branch.
 *
 * `rebuild` is expensive and worth avoiding: when the group already splits by a
 * custom label, excluding through THAT label (`checkLabelExclusion`) touches one
 * node instead of rebuilding the tree. The caller is told so.
 *
 * Item ids are compared and emitted in LOWER CASE. The API stores them lowercased
 * (Google Ads reports `shopify_pl_…` where the feed holds `shopify_PL_…`), so a
 * case-sensitive comparison would miss existing nodes and a second run would pile
 * up duplicates.
 *
 * With `under` (a node picked by the caller) the exclusions go BELOW that node
 * instead of at the root — the way to reach a tree whose item-id split already
 * sits deeper, where a root rebuild is forbidden:
 *
 *   apply     - `under` is a subdivision whose children split on product_item_id:
 *               ids are flipped or added next to those siblings.
 *   subdivide - `under` is an included leaf: it becomes a subdivision by item id,
 *               with the ids excluded and "everything else" still included.
 *   noop      - `under` is an excluded leaf: nothing below it can serve anyway.
 *
 * Pure: `tree` is what `getListingFilterTree` returns, so the whole decision is
 * testable offline. Returns a reason instead of throwing.
 *
 * @param {Array<object>} tree - every node of one asset group
 * @param {string[]} itemIds - product item ids (offer ids) to exclude
 * @param {{under?: object|null}} [opts] - node to place the exclusions below
 * @returns {{ok: boolean, reason: string|null, mode: string|null, root: object|null,
 *            juzWykluczone: string[], doPrzelaczenia: object[], doDodania: string[]}}
 */
export function checkItemExclusion(tree, itemIds, opts = {}) {
  const no = (reason) => ({ ok: false, reason, mode: null, root: null, juzWykluczone: [], doPrzelaczenia: [], doDodania: [] });

  const ids = [...new Set((Array.isArray(itemIds) ? itemIds : [])
    .map((v) => String(v ?? '').trim().toLowerCase())
    .filter(Boolean))];
  if (!ids.length) return no('Podaj ID produktów: --item-ids="id1,id2" albo --input=plik.csv (kolumna item_ids).');
  if (!Array.isArray(tree) || tree.length === 0) {
    return no('Ta grupa plików nie ma drzewa filtrów (albo nie istnieje / jest usunięta). Nic nie zmieniono.');
  }

  const isItemNode = (n) => n?.dimension?.kind === 'product_item_id';
  const wartosc = (n) => String(n?.dimension?.value ?? '').toLowerCase();

  if (opts.under) return checkItemExclusionUnder(tree, ids, opts.under, no);

  // Podział o tej samej wartości to nie liść — pod nim wisi gałąź, której connector
  // nie skasuje w ciemno. Jedna taka kolizja zatrzymuje całą partię, bo wykluczenie
  // częściowe jest gorsze niż żadne: wygląda na zrobione.
  const kolizje = tree.filter((n) => isItemNode(n) && n.type === SUBDIVISION && ids.includes(wartosc(n)));
  if (kolizje.length) {
    return no(
      `${kolizje.length} z podanych ID to PODZIAŁY, nie liście (np. "${wartosc(kolizje[0])}") — pod nimi wisi cała gałąź. `
      + 'Connector nie wyklucza podziałów. Zrób te pozycje w panelu albo usuń je z listy.'
    );
  }

  const liscie = new Map(tree.filter((n) => isItemNode(n) && n.type !== SUBDIVISION).map((n) => [wartosc(n), n]));
  const juzWykluczone = ids.filter((id) => liscie.get(id)?.type === UNIT_EXCLUDED);
  const doPrzelaczenia = ids.map((id) => liscie.get(id)).filter((n) => n && n.type === UNIT_INCLUDED);
  const doDodania = ids.filter((id) => !liscie.has(id));

  if (!doPrzelaczenia.length && !doDodania.length) {
    return { ok: true, reason: null, mode: 'noop', root: null, juzWykluczone, doPrzelaczenia: [], doDodania: [] };
  }

  const root = tree.find((n) => !n.parentResourceName);
  if (!root) return no('W drzewie nie ma korzenia — odczyt jest niepełny. Nic nie zmieniono.');
  if (root.type !== SUBDIVISION) {
    return no(
      `Korzeń tej grupy plików to ${root.typeName}, a nie podział. `
      + 'Taki kształt (cały katalog jednym węzłem) nie jest tu obsługiwany — dodaj pierwszy podział w panelu, potem wróć.'
    );
  }
  if (!tree.some((n) => n.type === UNIT_INCLUDED)) {
    return no('W tej grupie plików nie ma ani jednego włączonego węzła — nie ma czego chronić. Sprawdź grupę w panelu.');
  }

  const rootKids = tree.filter((n) => n.parentResourceName === root.resourceName);
  if (rootKids.length === 0) return no('Korzeń nie ma dzieci — odczyt jest niepełny. Nic nie zmieniono.');

  // Wszystkie dzieci jednego podziału dzielą po tym samym wymiarze, więc pierwsze
  // dziecko rozstrzyga, po czym dzieli dziś korzeń.
  const rootSplitsOnItemId = rootKids.every((n) => isItemNode(n));
  if (!rootSplitsOnItemId) {
    const kolizja = kolizjaWymiaru(tree, root, 'product_item_id', 'ID produktu');
    if (kolizja) {
      // Podział po ID niżej w drzewie to zwykle właściwe miejsce na wykluczenia —
      // podpowiadamy go z id, żeby dało się go wskazać bez zaglądania do panelu.
      const podzialy = [...new Set(tree.filter((n) => isItemNode(n)).map((n) => n.parentResourceName))]
        .map((rn) => tree.find((n) => n.resourceName === rn))
        .filter((n) => n && n.parentResourceName)
        .map((n) => `id=${n.id} (${n.dimension?.label ?? '?'})`);
      return no(kolizja + (podzialy.length
        ? ` Albo dołóż ID do istniejącego podziału: --under=<id>. Podziały po ID w tej grupie: ${podzialy.join('; ')}.`
        : ''));
    }
  }
  return {
    ok: true,
    reason: null,
    mode: rootSplitsOnItemId ? 'apply' : 'rebuild',
    root,
    juzWykluczone,
    doPrzelaczenia,
    doDodania,
  };
}

/**
 * `checkItemExclusion` z wykluczeniami pod wskazanym węzłem zamiast przy korzeniu.
 *
 * Nigdy nie przebudowuje: pracuje tylko w obrębie `under` i jego bezpośrednich dzieci,
 * więc reszta drzewa zostaje nietknięta. Węzły ID o tej samej wartości w innych
 * gałęziach są ignorowane — każda gałąź decyduje o swoich produktach sama.
 */
function checkItemExclusionUnder(tree, ids, under, no) {
  const isItemNode = (n) => n?.dimension?.kind === 'product_item_id';
  const wartosc = (n) => String(n?.dimension?.value ?? '').toLowerCase();
  const opis = `węzeł ${under.id} (${under.dimension?.label ?? '?'})`;

  if (under.type === UNIT_EXCLUDED) {
    return { ok: true, reason: null, mode: 'noop', root: under, juzWykluczone: ids, doPrzelaczenia: [], doDodania: [] };
  }

  if (under.type === SUBDIVISION) {
    const kids = tree.filter((n) => n.parentResourceName === under.resourceName);
    if (!kids.length) return no(`${opis} nie ma dzieci — odczyt jest niepełny. Nic nie zmieniono.`);
    if (!kids.every((n) => isItemNode(n))) {
      return no(
        `${opis} dzieli po ${kids[0].dimension?.kind || 'innym wymiarze'}, nie po ID produktu. `
        + 'Wskaż podział po ID albo LIŚĆ — liść connector sam podzieli po ID.'
      );
    }
    const kolizje = kids.filter((n) => n.type === SUBDIVISION && ids.includes(wartosc(n)));
    if (kolizje.length) {
      return no(`${kolizje.length} z podanych ID to PODZIAŁY pod ${opis} (np. "${wartosc(kolizje[0])}"). Zrób je w panelu.`);
    }
    const liscie = new Map(kids.filter((n) => n.type !== SUBDIVISION).map((n) => [wartosc(n), n]));
    const juzWykluczone = ids.filter((id) => liscie.get(id)?.type === UNIT_EXCLUDED);
    const doPrzelaczenia = ids.map((id) => liscie.get(id)).filter((n) => n && n.type === UNIT_INCLUDED);
    const doDodania = ids.filter((id) => !liscie.has(id));
    const mode = doPrzelaczenia.length || doDodania.length ? 'apply' : 'noop';
    return { ok: true, reason: null, mode, root: under, juzWykluczone, doPrzelaczenia, doDodania };
  }

  // Włączony liść: zostanie podziałem po ID, więc ID nie może już dzielić nad nim
  // (SAME_DIMENSION_TYPE_BETWEEN_ANCESTORS). Idziemy w górę aż do korzenia.
  const byRn = new Map(tree.map((n) => [n.resourceName, n]));
  for (let n = under; n; n = byRn.get(n.parentResourceName)) {
    if (isItemNode(n)) {
      return no(`Nad ${opis} ścieżka dzieli już po ID produktu — Performance Max nie pozwala podzielić po nim drugi raz. Wskaż ten podział.`);
    }
    if (n.parentResourceName && !byRn.has(n.parentResourceName)) {
      return no(`${opis} nie wisi pod korzeniem — odczyt drzewa jest niepełny. Nic nie zmieniono.`);
    }
  }
  if (!under.parentResourceName) {
    return no('Korzeń nie może być liściem do podziału — pomiń --under, żeby wykluczyć przy korzeniu.');
  }
  return { ok: true, reason: null, mode: 'subdivide', root: under, juzWykluczone: [], doPrzelaczenia: [], doDodania: ids };
}

/**
 * Decide whether listed product_item_id leaves can be removed from one asset group.
 *
 * Removing a leaf does not "turn the product off": the product falls through to the
 * "everything else" sibling of that leaf and from there to whatever the rest of the
 * tree says. That is the point of the action — an id list made redundant by a
 * product-type node can go, and the product keeps serving through the type. So the
 * verdict carries, per leaf, where the product lands afterwards; the dry-run shows it.
 *
 * Refuses rather than guesses:
 *   - an id that is a SUBDIVISION (a whole branch hangs below it),
 *   - an id present in more than one branch without `under` (it means something
 *     different in each),
 *   - a split that would be left with nothing but its "everything else" child,
 *   - a tree that would no longer include anything.
 *
 * Pure, like the other listing checks: `tree` is `getListingFilterTree` after
 * `inferCatchAllDimensions`.
 *
 * @param {Array<object>} tree
 * @param {string[]} itemIds
 * @param {{under?: object|null}} [opts] - the item-id split to remove from
 * @returns {{ok: boolean, reason: string|null, doUsuniecia: object[], brak: string[], skutki: object[]}}
 */
export function checkItemRemoval(tree, itemIds, opts = {}) {
  const no = (reason) => ({ ok: false, reason, doUsuniecia: [], brak: [], skutki: [] });
  const isItemNode = (n) => n?.dimension?.kind === 'product_item_id';
  const wartosc = (n) => String(n?.dimension?.value ?? '').toLowerCase();

  const ids = [...new Set((Array.isArray(itemIds) ? itemIds : [])
    .map((v) => String(v ?? '').trim().toLowerCase())
    .filter(Boolean))];
  if (!ids.length) return no('Podaj ID produktów: --item-ids="id1,id2" albo --input=plik.csv (kolumna item_ids).');
  if (!Array.isArray(tree) || tree.length === 0) {
    return no('Ta grupa plików nie ma drzewa filtrów (albo nie istnieje / jest usunięta). Nic nie zmieniono.');
  }

  let kandydaci = tree.filter((n) => isItemNode(n) && n.dimension.value !== null);
  if (opts.under) {
    const under = opts.under;
    const kids = tree.filter((n) => n.parentResourceName === under.resourceName);
    if (under.type !== SUBDIVISION || !kids.some((n) => isItemNode(n))) {
      return no(`--under musi wskazywać podział po ID produktu, a węzeł ${under.id} (${under.dimension?.label ?? '?'}) nim nie jest.`);
    }
    kandydaci = kandydaci.filter((n) => n.parentResourceName === under.resourceName);
  }

  const byId = new Map();
  for (const n of kandydaci) {
    const k = wartosc(n);
    if (!byId.has(k)) byId.set(k, []);
    byId.get(k).push(n);
  }

  const doUsuniecia = [];
  const brak = [];
  for (const id of ids) {
    const hits = byId.get(id) || [];
    if (!hits.length) { brak.push(id); continue; }
    if (hits.length > 1) {
      return no(
        `ID "${id}" występuje w ${hits.length} gałęziach drzewa — w każdej znaczy co innego. `
        + `Wskaż podział przez --under=<id>. Węzły: ${hits.map((n) => n.id).join(', ')}. Nic nie zmieniono.`
      );
    }
    if (hits[0].type === SUBDIVISION) {
      return no(`ID "${id}" to PODZIAŁ (węzeł ${hits[0].id}) — pod nim wisi cała gałąź. Connector usuwa tylko liście. Nic nie zmieniono.`);
    }
    doUsuniecia.push(hits[0]);
  }

  const removed = new Set(doUsuniecia.map((n) => n.resourceName));
  const byRn = new Map(tree.map((n) => [n.resourceName, n]));
  const catchAllOf = new Map();
  for (const parentRn of new Set(doUsuniecia.map((n) => n.parentResourceName))) {
    const parent = byRn.get(parentRn);
    const opis = parent ? `podziałem ${parent.id} (${parent.dimension?.label ?? '?'})` : 'podziałem';
    const zostaje = tree.filter((n) => n.parentResourceName === parentRn && !removed.has(n.resourceName));
    const catchAll = zostaje.find((n) => n.dimension?.value === null || n.dimension?.value === undefined);
    if (!catchAll) return no(`Pod ${opis} nie ma węzła „wszystko inne" — odczyt drzewa jest niepełny. Nic nie zmieniono.`);
    if (zostaje.length === 1) {
      return no(
        `Pod ${opis} zostałoby samo „wszystko inne" — taki podział trzeba zwinąć w panelu `
        + '(albo zostaw na liście przynajmniej jedno ID). Nic nie zmieniono.'
      );
    }
    catchAllOf.set(parentRn, catchAll);
  }

  if (doUsuniecia.length && !tree.some((n) => n.type === UNIT_INCLUDED && !removed.has(n.resourceName))) {
    return no('Po tej zmianie w grupie plików nie zostaje ani jeden włączony węzeł — przestałaby cokolwiek wyświetlać. Nic nie zmieniono.');
  }

  const skutki = doUsuniecia.map((n) => {
    const ca = catchAllOf.get(n.parentResourceName);
    const dalej = ca.type === SUBDIVISION
      ? `dalej decyduje podział ${ca.id} („wszystko inne")`
      : (ca.type === UNIT_INCLUDED ? 'włączony przez „wszystko inne"' : 'wykluczony przez „wszystko inne"');
    return { id: wartosc(n), filterId: n.id, bylo: n.typeName, po: dalej };
  });

  return { ok: true, reason: null, doUsuniecia, brak, skutki };
}

/**
 * Percentage change from `current` to `next`.
 * Returns Infinity when there is no usable baseline (current unknown/<=0) but a
 * positive new value is requested — i.e. we can't verify the change, so callers
 * should treat it as unsafe.
 * @param {number|null|undefined} current
 * @param {number} next
 * @returns {number}
 */
export function pctChange(current, next) {
  const cur = Number(current);
  if (!Number.isFinite(cur) || cur <= 0) {
    return next > 0 ? Infinity : 0;
  }
  return ((Number(next) - cur) / cur) * 100;
}

/**
 * Validate a Final URL before it is written to an ad or keyword.
 *
 * Pure guardrail (no network): rejects anything that isn't a well-formed
 * absolute http(s) URL, and — when `domain` is given — rejects URLs that point
 * to a different host. The domain lock is the cheap way to stop a typo or a
 * pasted foreign link from silently sending traffic off-site; it does NOT verify
 * the page actually resolves (that would need a live fetch).
 *
 * @param {string} url
 * @param {{domain?: string}} [opts] - if set, the URL host must equal this
 *   (leading `www.` is ignored on both sides).
 * @returns {{valid: boolean, reason: string|null, host: string|null}}
 */
export function validateFinalUrl(url, opts = {}) {
  const raw = String(url ?? '').trim();
  if (!raw) return { valid: false, reason: 'Pusty URL.', host: null };

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { valid: false, reason: `Niepoprawny URL: "${raw}".`, host: null };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { valid: false, reason: `URL musi być http/https (jest "${parsed.protocol}").`, host: parsed.host };
  }

  const host = parsed.host.replace(/^www\./, '');
  if (opts.domain) {
    const want = String(opts.domain).trim().replace(/^www\./, '').toLowerCase();
    if (host.toLowerCase() !== want) {
      return { valid: false, reason: `URL wskazuje na "${host}", oczekiwano domeny "${want}".`, host };
    }
  }
  return { valid: true, reason: null, host };
}

/** Google Ads hard limits for sitelink texts (characters, Unicode-aware). */
export const SITELINK_LIMITS = { linkText: 25, description: 35 };

/**
 * Validate sitelink texts against Google's hard character limits.
 * Descriptions are optional as a pair (both empty is fine — Google allows
 * text-only sitelinks), but when given each must fit its limit.
 *
 * @param {{linkText: string, description1?: string, description2?: string}} t
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkSitelinkTexts(t) {
  const len = (s) => [...String(s ?? '')].length;
  const reasons = [];
  if (!String(t.linkText ?? '').trim()) reasons.push('Pusty nagłówek (link_text).');
  if (len(t.linkText) > SITELINK_LIMITS.linkText) reasons.push(`link_text ma ${len(t.linkText)} znaków (limit ${SITELINK_LIMITS.linkText}).`);
  if (len(t.description1) > SITELINK_LIMITS.description) reasons.push(`description1 ma ${len(t.description1)} znaków (limit ${SITELINK_LIMITS.description}).`);
  if (len(t.description2) > SITELINK_LIMITS.description) reasons.push(`description2 ma ${len(t.description2)} znaków (limit ${SITELINK_LIMITS.description}).`);
  // Google requires description1 if description2 is set (and vice versa).
  const d1 = String(t.description1 ?? '').trim(), d2 = String(t.description2 ?? '').trim();
  if ((d1 && !d2) || (!d1 && d2)) reasons.push('Opisy muszą być podane parą (oba albo żaden).');
  reasons.push(...adTextPolicyReasons([['Nagłówek linku', [t.linkText]], ['Opis linku', [d1, d2]]]));
  return { valid: reasons.length === 0, reasons };
}

/** Google Ads hard limits for a positive keyword. */
export const KEYWORD_LIMITS = { chars: 80, words: 10 };

/** Match types the connector will write. BROAD is allowed but must be explicit. */
export const KEYWORD_MATCH_TYPES = ['EXACT', 'PHRASE', 'BROAD'];

/**
 * Validate a positive keyword before it is written to an ad group.
 *
 * Pure guardrail (no network). Google rejects the *whole* mutate batch when a
 * single keyword is malformed, so catching this locally is the difference
 * between "one row flagged" and "nothing applied, opaque API error".
 *
 * Checks Google's hard limits (80 characters, 10 words) plus the characters the
 * API refuses in keyword text. Match-type brackets/quotes are a common paste
 * artefact — `[stół okrągły]` typed as text is a different keyword than the
 * EXACT keyword `stół okrągły`, so we reject rather than silently strip them.
 *
 * @param {string} text
 * @param {string} matchType
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkKeywordText(text, matchType) {
  const raw = String(text ?? '').trim();
  const reasons = [];

  if (!raw) reasons.push('Puste słowo kluczowe.');
  const chars = [...raw].length;
  if (chars > KEYWORD_LIMITS.chars) reasons.push(`Słowo ma ${chars} znaków (limit ${KEYWORD_LIMITS.chars}).`);
  const words = raw.split(/\s+/).filter(Boolean).length;
  if (words > KEYWORD_LIMITS.words) reasons.push(`Słowo ma ${words} wyrazów (limit ${KEYWORD_LIMITS.words}).`);
  if (/[[\]"]/.test(raw)) {
    reasons.push('Nawiasy [] i cudzysłowy "" nie należą do treści słowa — typ dopasowania podaj w kolumnie match_type.');
  }
  if (/[!@%,*;^()={}<>~`|\\]/.test(raw)) {
    reasons.push('Słowo zawiera znak niedozwolony przez Google Ads (! @ % , * ; ^ ( ) = { } < > ~ ` | \\).');
  }

  const mt = String(matchType ?? '').trim().toUpperCase();
  if (!KEYWORD_MATCH_TYPES.includes(mt)) {
    reasons.push(`Typ dopasowania musi być jednym z: ${KEYWORD_MATCH_TYPES.join(' | ')} (jest "${matchType}").`);
  }

  return { valid: reasons.length === 0, reasons };
}

/** Google Ads hard limits for a Responsive Search Ad. */
export const RSA_LIMITS = {
  headlineChars: 30, descriptionChars: 90,
  minHeadlines: 3, maxHeadlines: 15,
  minDescriptions: 2, maxDescriptions: 4,
  pathChars: 15,
};

/**
 * Character count as GOOGLE measures it for ad text limits.
 *
 * Keyword-insertion placeholders — `{Keyword:Nawierzchnie na plac zabaw}` and its
 * case variants (`KeyWord`, `KEYWord`) — count only as their DEFAULT text, which
 * is what serves when no keyword fits. Counting the raw string instead rejects
 * perfectly legal ads: the literal form is ~9 characters longer than what Google
 * sees, so a valid 26-character default reads as 35 and the whole batch is
 * blocked. Hit for real when cloning existing ads that use insertion.
 *
 * @param {string} s
 * @returns {number} effective length
 */
export function adTextLength(s) {
  const expanded = String(s ?? '').replace(/\{\s*keyword\s*:\s*([^}]*)\}/gi, '$1');
  return [...expanded].length;
}

/**
 * Longest run of capitals Google still reads as an acronym rather than shouting.
 * PNG, JPG, RODO and HTML pass; GRATIS, PROMOCJA, NAJTANIEJ do not.
 */
export const CAPS_WORD_LIMIT = 4;

/** A whole word written in capitals — Unicode-aware, so ŚWIEŻE counts too. */
const SHOUTING_RE = new RegExp(`(?<!\\p{L})(\\p{Lu}{${CAPS_WORD_LIMIT + 1},})(?!\\p{L})`, 'gu');

/**
 * Find words written entirely in capitals in a piece of ad text.
 *
 * Google refuses these under "nadmierne użycie wielkich liter" as a **PROHIBITED**
 * policy topic — not a warning, a hard disapproval. It matters more than a length
 * slip, because the ad actions send a whole file as ONE atomic batch: a single
 * shouted word takes every other ad in it down too, and the API answers with a
 * bare `POLICY_FINDING` that names neither the topic nor the word. The failure
 * therefore lands after the commit, opaque, and costs a round of detective work
 * with `validate_only`.
 *
 * Acronyms are why this is a length threshold and not a flat ban: PNG, JPG, RODO
 * and HTML are normal in ad copy and Google accepts them. A brand genuinely
 * styled in capitals is the known false positive — business names are checked
 * elsewhere and deliberately left out of this one.
 *
 * @param {string} text
 * @returns {string[]} the shouted words, in order of appearance
 */
export function findShoutingWords(text) {
  return [...String(text ?? '').matchAll(SHOUTING_RE)].map((m) => m[1]);
}

/**
 * Fewest digits that still read as a phone number rather than a quantity.
 * A Polish subscriber number is exactly 9; with a country code, 11.
 */
export const PHONE_MIN_DIGITS = 9;

/**
 * A run of digits long enough to be a phone number, optionally with a country
 * code and an area code in brackets. Only space, dot and hyphen may separate the
 * digits — a comma keeps "12,49 zł" and "1 249,90" out of the match.
 */
const PHONE_RE = new RegExp(
  `(?<!\\d)(?:\\+\\d{1,3}[\\s.-]?)?(?:\\(\\d{1,4}\\)[\\s.-]?)?\\d(?:[\\s.-]?\\d){${PHONE_MIN_DIGITS - 1},}(?!\\d)`,
  'gu');

/**
 * Find phone numbers in a piece of ad text.
 *
 * Google refuses these under "numer telefonu w tekście reklamy"
 * (`PHONE_NUMBER_IN_AD_TEXT`) as a **PROHIBITED** policy topic. The number is not
 * banned from the account — it belongs in a CALL asset, where Google can format
 * it, count the clicks and swap it per country. Written into a headline, a
 * sitelink description or a callout, it is a hard disapproval.
 *
 * The threshold is what keeps quantities and prices out: "120 szt.", "12,49 zł",
 * "od 1 do 50 kg" and "2026-09-07" all stay well under nine digits in one run.
 *
 * @param {string} text
 * @returns {string[]} the matched numbers, in order of appearance
 */
export function findPhoneNumbers(text) {
  return [...String(text ?? '').matchAll(PHONE_RE)].map((m) => m[0].trim());
}

/**
 * Check a set of ad texts against the policies Google enforces by DISAPPROVAL
 * rather than by truncation — shouted words and phone numbers.
 *
 * Both belong together because they fail the same way: the write actions send a
 * whole file as ONE atomic batch, so a single offending string takes every other
 * ad or asset in it down, and the API answers with a bare `POLICY_FINDING` that
 * names neither the topic nor the text. Catching them here turns that into a
 * named row before anything is sent.
 *
 * @param {Array<[string, string[]]>} groups - `[label, texts]` pairs
 * @returns {string[]}
 */
function adTextPolicyReasons(groups) {
  const reasons = [];
  for (const [kind, list] of groups) {
    for (const t of list || []) {
      const shouted = findShoutingWords(t);
      if (shouted.length) reasons.push(`${kind} zawiera wyraz wersalikami (${shouted.join(', ')}) — Google odrzuca to jako "nadmierne użycie wielkich liter" (PROHIBITED) i ubija całą partię. Zapisz normalnie: "${t}".`);
      const phones = findPhoneNumbers(t);
      if (phones.length) reasons.push(`${kind} zawiera numer telefonu (${phones.join(', ')}) — Google odrzuca to jako PHONE_NUMBER_IN_AD_TEXT (PROHIBITED). Numer podaje się komponentem połączeń, nie w treści: "${t}".`);
    }
  }
  return reasons;
}

/**
 * Validate a Responsive Search Ad before it is written.
 *
 * Pure guardrail (no network). Google rejects the whole mutate batch on a single
 * over-limit asset, so catching this locally turns an opaque API failure into a
 * named row. Also enforces the *minimums* — an RSA with 2 headlines is refused by
 * the API, and that is easy to hit when a curated set gets trimmed too far.
 *
 * Duplicate headlines within one ad are rejected: Google dedupes them silently,
 * so an ad that looks like it has 15 assets can serve with fewer, which quietly
 * weakens the ad strength you thought you had.
 *
 * Words in capitals are rejected too (see `findShoutingWords`) — that one is a
 * PROHIBITED policy topic, so it disapproves the ad rather than merely weakening
 * it, and takes the whole atomic batch with it.
 *
 * Lengths are measured with `adTextLength`, so keyword insertion is counted the
 * way Google counts it.
 *
 * @param {{headlines: string[], descriptions: string[], path1?: string, path2?: string}} ad
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkRsaTexts(ad) {
  const len = adTextLength;
  const reasons = [];
  const hs = (ad.headlines || []).map((h) => String(h ?? '').trim()).filter(Boolean);
  const ds = (ad.descriptions || []).map((d) => String(d ?? '').trim()).filter(Boolean);

  if (hs.length < RSA_LIMITS.minHeadlines) reasons.push(`Za mało nagłówków: ${hs.length} (min ${RSA_LIMITS.minHeadlines}).`);
  if (hs.length > RSA_LIMITS.maxHeadlines) reasons.push(`Za dużo nagłówków: ${hs.length} (max ${RSA_LIMITS.maxHeadlines}).`);
  if (ds.length < RSA_LIMITS.minDescriptions) reasons.push(`Za mało tekstów: ${ds.length} (min ${RSA_LIMITS.minDescriptions}).`);
  if (ds.length > RSA_LIMITS.maxDescriptions) reasons.push(`Za dużo tekstów: ${ds.length} (max ${RSA_LIMITS.maxDescriptions}).`);

  for (const h of hs) if (len(h) > RSA_LIMITS.headlineChars) reasons.push(`Nagłówek ${len(h)} zn. (limit ${RSA_LIMITS.headlineChars}): "${h}"`);
  for (const d of ds) if (len(d) > RSA_LIMITS.descriptionChars) reasons.push(`Tekst ${len(d)} zn. (limit ${RSA_LIMITS.descriptionChars}): "${d}"`);

  reasons.push(...adTextPolicyReasons([['Nagłówek', hs], ['Tekst', ds]]));

  const dupH = hs.length - new Set(hs.map((h) => h.toLowerCase())).size;
  if (dupH) reasons.push(`${dupH} zduplikowany(ch) nagłówek(ów) w jednej reklamie — Google je scali.`);
  const dupD = ds.length - new Set(ds.map((d) => d.toLowerCase())).size;
  if (dupD) reasons.push(`${dupD} zduplikowany(ch) tekst(ów) w jednej reklamie.`);

  for (const [k, v] of [['path1', ad.path1], ['path2', ad.path2]]) {
    if (v && len(v) > RSA_LIMITS.pathChars) reasons.push(`${k} ma ${len(v)} zn. (limit ${RSA_LIMITS.pathChars}).`);
    if (v && /[/?#]/.test(String(v))) reasons.push(`${k} nie może zawierać / ? #.`);
  }

  return { valid: reasons.length === 0, reasons };
}

/** Google Ads hard limit for a callout ("objaśnienie"). */
export const CALLOUT_LIMIT = 25;

/**
 * Validate a callout text. Callout assets are immutable — a bad one can only be
 * paused and replaced — so it is worth blocking before the write.
 * @param {string} text
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkCalloutText(text) {
  const raw = String(text ?? '').trim();
  const reasons = [];
  if (!raw) reasons.push('Puste objaśnienie.');
  const n = [...raw].length;
  if (n > CALLOUT_LIMIT) reasons.push(`Objaśnienie ma ${n} znaków (limit ${CALLOUT_LIMIT}).`);
  reasons.push(...adTextPolicyReasons([['Objaśnienie', [raw]]]));
  return { valid: reasons.length === 0, reasons };
}

/** How a call asset reports calls as conversions (the API enum minus UNSPECIFIED/UNKNOWN). */
export const CALL_REPORTING_STATES = ['DISABLED', 'USE_ACCOUNT_LEVEL_CALL_CONVERSION_ACTION', 'USE_RESOURCE_LEVEL_CALL_CONVERSION_ACTION'];

/** Short CSV spellings of the reporting states — the full enum names are unwieldy by hand. */
const CALL_REPORTING_ALIASES = { ACCOUNT: 'USE_ACCOUNT_LEVEL_CALL_CONVERSION_ACTION', RESOURCE: 'USE_RESOURCE_LEVEL_CALL_CONVERSION_ACTION', OFF: 'DISABLED' };

/** Normalize a reporting state from CSV ("account", "resource", "off" or the enum name). */
export function normalizeCallReportingState(v) {
  const s = String(v ?? '').trim().toUpperCase();
  return CALL_REPORTING_ALIASES[s] || s;
}

/**
 * Validate a CALL asset ("rozszerzenie połączeń") before it is written.
 *
 * Checked here: the country is an ISO-3166 alpha-2 code, the number is made of
 * digits and the usual separators with a plausible digit count, and a
 * resource-level reporting state names the conversion action it reports to.
 * Whether the number is dialable FOR THAT COUNTRY is Google's call — the
 * simulation runs `validate_only`, which surfaces it before anything is written.
 *
 * @param {{countryCode: string, phoneNumber: string, reportingState?: string, conversionAction?: string}} a
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkCallAsset({ countryCode, phoneNumber, reportingState, conversionAction }) {
  const reasons = [];
  const cc = String(countryCode ?? '').trim();
  const phone = String(phoneNumber ?? '').trim();
  if (!/^[A-Za-z]{2}$/.test(cc)) reasons.push(`country_code = "${cc}" — oczekiwano dwuliterowego kodu kraju (np. PL).`);
  if (!phone) reasons.push('Pusty numer telefonu.');
  else if (!/^\+?[\d\s().-]+$/.test(phone)) reasons.push(`Numer "${phone}" zawiera niedozwolone znaki — tylko cyfry, spacje, + - ( ) .`);
  else {
    const digits = phone.replace(/\D/g, '').length;
    if (digits < 6 || digits > 15) reasons.push(`Numer "${phone}" ma ${digits} cyfr — oczekiwano 6-15.`);
  }
  const state = normalizeCallReportingState(reportingState);
  if (state && !CALL_REPORTING_STATES.includes(state)) {
    reasons.push(`call_conversion_reporting_state = "${reportingState}" — dozwolone: ${CALL_REPORTING_STATES.join(', ')} (skróty: account, resource, off).`);
  }
  const hasAction = String(conversionAction ?? '').trim() !== '';
  if (state === 'USE_RESOURCE_LEVEL_CALL_CONVERSION_ACTION' && !hasAction) reasons.push('Raportowanie na poziomie zasobu wymaga call_conversion_action (ID konwersji).');
  if (hasAction && state !== 'USE_RESOURCE_LEVEL_CALL_CONVERSION_ACTION') reasons.push('call_conversion_action działa tylko z call_conversion_reporting_state = USE_RESOURCE_LEVEL_CALL_CONVERSION_ACTION (skrót: resource).');
  return { valid: reasons.length === 0, reasons };
}

const DAY_CODES = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const DAY_INDEX = {
  MON: 0, TUE: 1, WED: 2, THU: 3, FRI: 4, SAT: 5, SUN: 6,
  PN: 0, WT: 1, SR: 2, 'ŚR': 2, CZ: 3, PT: 4, SB: 5, ND: 6,
};
const MINUTE_ENUM = { 0: 'ZERO', 15: 'FIFTEEN', 30: 'THIRTY', 45: 'FORTY_FIVE' };

/**
 * Parse a human schedule into the AdScheduleInfo targets of a call asset.
 *
 * Format: entries separated by ";", each "DAYS HH:MM-HH:MM", DAYS being one day
 * or a range in English or Polish codes — "MON-FRI 09:00-17:00; SAT 10:00-14:00"
 * or "pn-pt 9:00-17:00". Minutes are 00/15/30/45 only (the API has no others)
 * and "24:00" closes a day. An empty spec means "always".
 *
 * @param {string} spec
 * @returns {{targets: Array<object>, reasons: string[]}}
 */
export function parseCallSchedule(spec) {
  const targets = [];
  const reasons = [];
  const time = (t) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (!(min in MINUTE_ENUM) || h > 24 || (h === 24 && min !== 0)) return null;
    return { h, min };
  };
  for (const e of String(spec ?? '').split(';').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\S+)\s+(\S+)-(\S+)$/.exec(e);
    if (!m) { reasons.push(`Harmonogram "${e}" — oczekiwano "DNI GG:MM-GG:MM", np. "MON-FRI 09:00-17:00".`); continue; }
    const [a, b] = m[1].toUpperCase().split('-');
    const from = DAY_INDEX[a];
    const to = b === undefined ? from : DAY_INDEX[b];
    if (from === undefined || to === undefined || to < from) { reasons.push(`Harmonogram "${e}" — nieznany dzień albo odwrócony zakres (MON..SUN lub pn..nd).`); continue; }
    const start = time(m[2]);
    const end = time(m[3]);
    if (!start || !end) { reasons.push(`Harmonogram "${e}" — godzina w formacie GG:MM, minuty tylko 00/15/30/45.`); continue; }
    if (start.h * 60 + start.min >= end.h * 60 + end.min) { reasons.push(`Harmonogram "${e}" — koniec musi być po początku.`); continue; }
    for (let d = from; d <= to; d++) {
      targets.push({ day_of_week: DAY_CODES[d], start_hour: start.h, start_minute: MINUTE_ENUM[start.min], end_hour: end.h, end_minute: MINUTE_ENUM[end.min] });
    }
  }
  return { targets, reasons };
}

/** Google Ads limits for a structured snippet ("fragment strukturalny"). */
export const SNIPPET_LIMITS = { headerChars: 25, valueChars: 25, minValues: 3, maxValues: 10 };

/**
 * Validate a structured snippet. Like callouts, snippet assets are immutable —
 * fixing one means creating a new asset and pausing the old link.
 *
 * The header must be one of Google's supported headers FOR THE ACCOUNT LANGUAGE
 * (Polish accounts use "Typy", "Usługi", "Marki", "Style", "Modele", …). We do not
 * hardcode that list — it changes and is language-specific — so a wrong header
 * surfaces as an API error rather than a local one.
 *
 * @param {{header: string, values: string[]}} snippet
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkStructuredSnippet({ header, values }) {
  const len = (s) => [...String(s ?? '')].length;
  const reasons = [];
  const h = String(header ?? '').trim();
  const vs = (values || []).map((v) => String(v ?? '').trim()).filter(Boolean);

  if (!h) reasons.push('Pusty nagłówek fragmentu.');
  if (len(h) > SNIPPET_LIMITS.headerChars) reasons.push(`Nagłówek ma ${len(h)} znaków (limit ${SNIPPET_LIMITS.headerChars}).`);
  if (vs.length < SNIPPET_LIMITS.minValues) reasons.push(`Za mało wartości: ${vs.length} (min ${SNIPPET_LIMITS.minValues}).`);
  if (vs.length > SNIPPET_LIMITS.maxValues) reasons.push(`Za dużo wartości: ${vs.length} (max ${SNIPPET_LIMITS.maxValues}).`);
  for (const v of vs) if (len(v) > SNIPPET_LIMITS.valueChars) reasons.push(`Wartość ${len(v)} zn. (limit ${SNIPPET_LIMITS.valueChars}): "${v}"`);
  const dup = vs.length - new Set(vs.map((v) => v.toLowerCase())).size;
  if (dup) reasons.push(`${dup} zduplikowana(ych) wartość(ci) w jednym fragmencie.`);

  reasons.push(...adTextPolicyReasons([['Wartość fragmentu', vs]]));
  return { valid: reasons.length === 0, reasons };
}

/** Google Ads limits for a price extension ("rozszerzenie cenowe"). */
export const PRICE_LIMITS = { headerChars: 25, descriptionChars: 25, minOfferings: 3, maxOfferings: 8 };

/**
 * Validate the offerings of one price extension. Google rejects the whole asset
 * if a single offering is malformed, so everything is checked before the write.
 * Prices are in standard currency here — the mutator converts to micros.
 *
 * @param {Array<{header: string, description: string, price: number|string, finalUrl: string}>} offerings
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkPriceOfferings(offerings) {
  const len = (s) => [...String(s ?? '')].length;
  const reasons = [];
  const list = offerings || [];

  if (list.length < PRICE_LIMITS.minOfferings) reasons.push(`Za mało pozycji cennika: ${list.length} (min ${PRICE_LIMITS.minOfferings}).`);
  if (list.length > PRICE_LIMITS.maxOfferings) reasons.push(`Za dużo pozycji cennika: ${list.length} (max ${PRICE_LIMITS.maxOfferings}).`);

  for (const o of list) {
    const h = String(o.header ?? '').trim();
    const d = String(o.description ?? '').trim();
    if (!h) reasons.push('Pozycja cennika bez nagłówka.');
    if (len(h) > PRICE_LIMITS.headerChars) reasons.push(`Nagłówek pozycji ${len(h)} zn. (limit ${PRICE_LIMITS.headerChars}): "${h}"`);
    if (!d) reasons.push(`Pozycja "${h}" bez opisu.`);
    if (len(d) > PRICE_LIMITS.descriptionChars) reasons.push(`Opis pozycji ${len(d)} zn. (limit ${PRICE_LIMITS.descriptionChars}): "${d}"`);
    const p = Number(String(o.price ?? '').replace(',', '.'));
    if (!Number.isFinite(p) || p <= 0) reasons.push(`Pozycja "${h}": cena musi być liczbą dodatnią w walucie standardowej (dostałem "${o.price}").`);
  }

  const dup = list.length - new Set(list.map((o) => String(o.header ?? '').trim().toLowerCase())).size;
  if (dup) reasons.push(`${dup} zduplikowany(ch) nagłówek(ów) pozycji — Google wymaga unikalnych.`);

  // Only the texts: the price itself is a numeric field, not ad copy.
  reasons.push(...adTextPolicyReasons([
    ['Nagłówek pozycji cennika', list.map((o) => String(o.header ?? '').trim())],
    ['Opis pozycji cennika', list.map((o) => String(o.description ?? '').trim())],
  ]));
  return { valid: reasons.length === 0, reasons };
}

/** Google Ads hard limit for an ad group name. */
export const AD_GROUP_NAME_LIMIT = 255;

/**
 * Validate an ad group name. Google rejects duplicate names within a campaign,
 * but that is caught by the idempotency read in the mutator — here we only guard
 * the format.
 *
 * @param {string} name
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkAdGroupName(name) {
  const raw = String(name ?? '').trim();
  const reasons = [];
  if (!raw) reasons.push('Pusta nazwa grupy reklam.');
  const chars = [...raw].length;
  if (chars > AD_GROUP_NAME_LIMIT) reasons.push(`Nazwa ma ${chars} znaków (limit ${AD_GROUP_NAME_LIMIT}).`);
  return { valid: reasons.length === 0, reasons };
}

/** Google Ads hard limit for a campaign name. */
export const CAMPAIGN_NAME_LIMIT = 255;

/** Bidding strategies `create-campaigns` can set on a Search campaign. */
export const SEARCH_BIDDING_STRATEGIES = ['MAXIMIZE_CLICKS', 'MAXIMIZE_CONVERSIONS', 'MAXIMIZE_CONVERSION_VALUE', 'MANUAL_CPC'];

/** Which extra knob belongs to which strategy. Anything else is a silent no-op → blocked. */
const STRATEGY_KNOB = {
  MAXIMIZE_CLICKS: 'cpcBidCeiling',
  MAXIMIZE_CONVERSIONS: 'targetCpa',
  MAXIMIZE_CONVERSION_VALUE: 'targetRoas',
  MANUAL_CPC: null,
};

/** How a campaign treats people outside the targeted area. */
export const GEO_TARGET_TYPES = ['PRESENCE', 'PRESENCE_OR_INTEREST'];

/**
 * EU political-advertising declaration. Google made this REQUIRED on campaign
 * creation (Regulation (EU) 2024/900) — a campaign without it is rejected
 * outright. It is a legal statement about the ADS, so the connector never
 * guesses "contains": the default declares that they do not, and an account
 * that really runs political ads has to say so explicitly in the CSV.
 */
export const EU_POLITICAL_ADVERTISING = ['DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING', 'CONTAINS_EU_POLITICAL_ADVERTISING'];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validate one Search campaign spec before anything is created.
 *
 * Blocks are things Google would reject, or that silently do nothing — a
 * `target_roas` on a Maximize-clicks campaign is accepted by the CSV and then
 * ignored by the API, which is worse than an error because nobody notices.
 * Warnings are configurations Google accepts and the account regrets: a campaign
 * born ENABLED starts spending the moment it is written, and the display network
 * inside a Search campaign quietly eats the budget.
 *
 * @param {object} c - normalised campaign row (see createSearchCampaigns)
 * @returns {{valid: boolean, reasons: string[], warnings: string[]}}
 */
export function checkCampaignSpec(c) {
  const reasons = [];
  const warnings = [];

  const name = String(c.name ?? '').trim();
  if (!name) reasons.push('Pusta nazwa kampanii.');
  const chars = [...name].length;
  if (chars > CAMPAIGN_NAME_LIMIT) reasons.push(`Nazwa ma ${chars} znaków (limit ${CAMPAIGN_NAME_LIMIT}).`);

  const budget = Number(c.budgetAmount);
  if (!Number.isFinite(budget) || budget <= 0) reasons.push(`Budżet dzienny musi być liczbą dodatnią (jest "${c.budgetAmount}").`);

  const strategy = String(c.biddingStrategy ?? '').trim().toUpperCase();
  if (!SEARCH_BIDDING_STRATEGIES.includes(strategy)) {
    reasons.push(`Strategia "${c.biddingStrategy}" nieobsługiwana. Dozwolone: ${SEARCH_BIDDING_STRATEGIES.join(', ')}.`);
  } else {
    // A knob that belongs to another strategy would be accepted and ignored.
    const allowed = STRATEGY_KNOB[strategy];
    for (const knob of ['cpcBidCeiling', 'targetCpa', 'targetRoas']) {
      if (c[knob] == null || c[knob] === '') continue;
      if (knob !== allowed) reasons.push(`"${knob}" nie działa ze strategią ${strategy} — Google przyjmie kampanię i zignoruje tę wartość. Usuń kolumnę albo zmień strategię.`);
      else if (!(Number(c[knob]) > 0)) reasons.push(`"${knob}" musi być liczbą dodatnią (jest "${c[knob]}").`);
    }
  }

  const status = String(c.status ?? '').trim().toUpperCase();
  if (!['ENABLED', 'PAUSED'].includes(status)) reasons.push(`Status musi być ENABLED albo PAUSED (jest "${c.status}").`);
  if (status === 'ENABLED') warnings.push(`Kampania powstanie jako ENABLED — zacznie wydawać budżet od razu po zapisie.`);

  if (!Array.isArray(c.geoTargets) || c.geoTargets.length === 0) reasons.push('Brak lokalizacji docelowej (geo_targets).');
  else c.geoTargets.forEach((g) => { if (!/^\d+$/.test(String(g))) reasons.push(`Lokalizacja "${g}" nie jest numerycznym ID geoTargetConstant.`); });

  // Exclusions carve areas out of the targeted ones ("Poland minus the big cities").
  // An ID both targeted and excluded is a contradiction Google would reject anyway.
  const excluded = Array.isArray(c.excludedGeoTargets) ? c.excludedGeoTargets : [];
  excluded.forEach((g) => {
    if (!/^\d+$/.test(String(g))) reasons.push(`Wykluczona lokalizacja "${g}" nie jest numerycznym ID geoTargetConstant.`);
    else if ((c.geoTargets || []).map(String).includes(String(g))) reasons.push(`Lokalizacja ${g} jest jednocześnie docelowa i wykluczona.`);
  });

  if (!Array.isArray(c.languages) || c.languages.length === 0) reasons.push('Brak języka (languages).');
  else c.languages.forEach((l) => { if (!/^\d+$/.test(String(l))) reasons.push(`Język "${l}" nie jest numerycznym ID languageConstant.`); });

  const geoType = String(c.geoTargetType ?? '').trim().toUpperCase();
  if (!GEO_TARGET_TYPES.includes(geoType)) reasons.push(`geo_target_type musi być ${GEO_TARGET_TYPES.join(' albo ')} (jest "${c.geoTargetType}").`);

  const euPolitical = String(c.euPoliticalAdvertising ?? '').trim().toUpperCase();
  if (!EU_POLITICAL_ADVERTISING.includes(euPolitical)) reasons.push(`eu_political_advertising musi być ${EU_POLITICAL_ADVERTISING.join(' albo ')} (jest "${c.euPoliticalAdvertising}").`);
  if (euPolitical === 'CONTAINS_EU_POLITICAL_ADVERTISING') warnings.push('Kampania zadeklarowana jako reklama polityczna w UE — Google nałoży na nią osobne wymogi weryfikacji i przejrzystości. Upewnij się, że to świadoma deklaracja.');

  if (c.contentNetwork) warnings.push('Włączona sieć reklamowa w kampanii w wyszukiwarce — zwykle zjada budżet po znacznie gorszych stawkach niż wyszukiwarka.');

  for (const [field, value] of [['start_date', c.startDate], ['end_date', c.endDate]]) {
    if (!value) continue;
    if (!ISO_DATE_RE.test(String(value))) reasons.push(`${field} musi być w formacie RRRR-MM-DD (jest "${value}").`);
  }
  if (c.startDate && c.endDate && ISO_DATE_RE.test(String(c.startDate)) && ISO_DATE_RE.test(String(c.endDate)) && String(c.endDate) < String(c.startDate)) {
    reasons.push(`end_date (${c.endDate}) jest wcześniejszy niż start_date (${c.startDate}).`);
  }

  return { valid: reasons.length === 0, reasons, warnings };
}

/** Product-type depth a PMax listing filter can split on (LEVEL1..LEVEL5). */
export const PMAX_PRODUCT_TYPE_LEVELS = [1, 2, 3, 4, 5];

/**
 * Validate one feed-only Performance Max campaign spec before anything is created.
 *
 * Reuses `checkCampaignSpec` for everything the two campaign types share (name,
 * budget, status, geo, language, EU declaration, dates) — PMax always bids on
 * conversion value, so the strategy is fixed here and only `target_roas` stays
 * optional. On top of that: the campaign needs a Merchant Center to read products
 * from and a landing URL for the asset group, and the product-type filter must
 * name a real level. A spec without product types is allowed (the whole feed), but
 * warned about: it overlaps every other product campaign on the account.
 *
 * @param {object} c - normalised row (see createPmaxCampaigns)
 * @returns {{valid: boolean, reasons: string[], warnings: string[]}}
 */
export function checkPmaxSpec(c) {
  const base = checkCampaignSpec({
    ...c,
    biddingStrategy: 'MAXIMIZE_CONVERSION_VALUE',
    cpcBidCeiling: null,
    targetCpa: null,
    contentNetwork: false,
  });
  const reasons = [...base.reasons];
  const warnings = [...base.warnings];

  if (!/^\d+$/.test(String(c.merchantId ?? '').trim())) {
    reasons.push(`merchant_id musi być numerycznym ID Merchant Center (jest "${c.merchantId ?? ''}").`);
  }

  const url = validateFinalUrl(c.finalUrl);
  if (!url.valid) reasons.push(`final_url: ${url.reason}`);

  const level = Number(c.productTypeLevel);
  if (!PMAX_PRODUCT_TYPE_LEVELS.includes(level)) {
    reasons.push(`product_type_level musi być liczbą 1-5 (jest "${c.productTypeLevel}").`);
  }

  const types = Array.isArray(c.productTypes) ? c.productTypes : [];
  const seen = new Set();
  for (const t of types) {
    const k = String(t).trim().toLowerCase();
    if (!k) reasons.push('Pusta nazwa typu produktu w product_types.');
    else if (seen.has(k)) reasons.push(`Typ produktu "${t}" powtarza się w product_types.`);
    seen.add(k);
  }
  if (types.length === 0) {
    warnings.push('Brak product_types — kampania obejmie CAŁY feed i będzie konkurować o te same produkty z pozostałymi kampaniami produktowymi na koncie.');
  }

  return { valid: reasons.length === 0, reasons, warnings };
}

/**
 * Decide whether a budget change is within the safety limit.
 * @param {number|null|undefined} currentAmount - current daily budget (standard currency)
 * @param {number} newAmount - requested daily budget (standard currency)
 * @param {{limitPct?: number}} [opts]
 * @returns {{currentAmount: number|null, newAmount: number, pctChange: number|null,
 *            limitPct: number, safe: boolean, reason: string|null}}
 */
export function checkBudgetChange(currentAmount, newAmount, opts = {}) {
  const limitPct = opts.limitPct ?? DEFAULT_MAX_BUDGET_CHANGE_PCT;
  const change = pctChange(currentAmount, newAmount);
  const abs = Math.abs(change);
  const safe = Number.isFinite(change) && abs <= limitPct;

  let reason = null;
  if (!safe) {
    reason = Number.isFinite(change)
      ? `Zmiana budżetu o ${Math.round(abs)}% przekracza limit bezpieczeństwa ${limitPct}%.`
      : `Nie udało się ustalić obecnego budżetu — nie mogę zweryfikować skali zmiany.`;
  }

  return {
    currentAmount: currentAmount ?? null,
    newAmount: Number(newAmount),
    pctChange: Number.isFinite(change) ? Math.round(change * 10) / 10 : null,
    limitPct,
    safe,
    reason,
  };
}

/**
 * Google Ads hard limits for a Demand Gen video responsive ad.
 *
 * The API proto marks only `videos`, `logo_images` and `business_name` as
 * REQUIRED; the text minimums below are enforced by the server at ad-creation
 * time, not by the proto. Checking them here turns a rejected mutate into a
 * readable message before anything is written.
 */
export const DEMAND_GEN_LIMITS = {
  headlineChars: 40,
  longHeadlineChars: 90,
  descriptionChars: 90,
  businessNameChars: 25,
  minHeadlines: 1,
  maxHeadlines: 5,
  maxLongHeadlines: 5,
  minDescriptions: 1,
  maxDescriptions: 5,
  // Product ads only: the two optional path crumbs shown under the URL.
  breadcrumbChars: 15,
};

/**
 * Validate the text side of a Demand Gen video responsive ad.
 *
 * Mirrors `checkRsaTexts`: collect every reason, never throw here — the caller
 * aggregates problems across the whole batch and blocks the write as a unit, so
 * the operator fixes one file instead of discovering errors row by row.
 *
 * @param {{headlines?: string[], longHeadlines?: string[], descriptions?: string[], businessName?: string}} ad
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkDemandGenAdTexts(ad) {
  const len = adTextLength;
  const L = DEMAND_GEN_LIMITS;
  const reasons = [];
  const hs = (ad.headlines || []).map((h) => String(h ?? '').trim()).filter(Boolean);
  const lhs = (ad.longHeadlines || []).map((h) => String(h ?? '').trim()).filter(Boolean);
  const ds = (ad.descriptions || []).map((d) => String(d ?? '').trim()).filter(Boolean);
  const bn = String(ad.businessName ?? '').trim();

  if (hs.length < L.minHeadlines) reasons.push(`Za mało nagłówków: ${hs.length} (min ${L.minHeadlines}).`);
  if (hs.length > L.maxHeadlines) reasons.push(`Za dużo nagłówków: ${hs.length} (max ${L.maxHeadlines}).`);
  if (lhs.length > L.maxLongHeadlines) reasons.push(`Za dużo długich nagłówków: ${lhs.length} (max ${L.maxLongHeadlines}).`);
  if (ds.length < L.minDescriptions) reasons.push(`Za mało tekstów: ${ds.length} (min ${L.minDescriptions}).`);
  if (ds.length > L.maxDescriptions) reasons.push(`Za dużo tekstów: ${ds.length} (max ${L.maxDescriptions}).`);

  for (const h of hs) if (len(h) > L.headlineChars) reasons.push(`Nagłówek ${len(h)} zn. (limit ${L.headlineChars}): "${h}"`);
  for (const h of lhs) if (len(h) > L.longHeadlineChars) reasons.push(`Długi nagłówek ${len(h)} zn. (limit ${L.longHeadlineChars}): "${h}"`);
  for (const d of ds) if (len(d) > L.descriptionChars) reasons.push(`Tekst ${len(d)} zn. (limit ${L.descriptionChars}): "${d}"`);

  if (!bn) reasons.push('Brak nazwy firmy (business_name) — pole wymagane przez API.');
  else if (len(bn) > L.businessNameChars) reasons.push(`Nazwa firmy ${len(bn)} zn. (limit ${L.businessNameChars}): "${bn}"`);

  // Nazwa firmy świadomie pominięta — marka bywa zapisana wersalikami legalnie.
  reasons.push(...adTextPolicyReasons([['Nagłówek', hs], ['Długi nagłówek', lhs], ['Tekst', ds]]));

  const dupH = hs.length - new Set(hs.map((h) => h.toLowerCase())).size;
  if (dupH) reasons.push(`${dupH} zduplikowany(ch) nagłówek(ów) w jednej reklamie — Google je scali.`);
  const dupD = ds.length - new Set(ds.map((d) => d.toLowerCase())).size;
  if (dupD) reasons.push(`${dupD} zduplikowany(ch) tekst(ów) w jednej reklamie.`);

  return { valid: reasons.length === 0, reasons };
}

/** Surfaces a Demand Gen ad group can be pinned to, as named in the API proto. */
export const DEMAND_GEN_CHANNELS = ['youtube_in_stream', 'youtube_in_feed', 'youtube_shorts', 'discover', 'gmail', 'display'];

/** Channel strategies that let Google pick the surfaces itself. */
export const DEMAND_GEN_STRATEGIES = ['ALL_CHANNELS', 'ALL_OWNED_AND_OPERATED_CHANNELS'];

/**
 * Validate the channel configuration of a Demand Gen ad group.
 *
 * `channel_strategy` and `selected_channels` are a protobuf oneof, so exactly
 * one of them may be set. Sending both silently drops one — this makes that a
 * blocking error instead.
 *
 * @param {{strategy?: string, channels?: string[]}} cfg
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkDemandGenChannels(cfg) {
  const reasons = [];
  const strategy = String(cfg.strategy ?? '').trim().toUpperCase();
  const channels = (cfg.channels || []).map((c) => String(c ?? '').trim().toLowerCase()).filter(Boolean);

  if (strategy && channels.length) {
    reasons.push('Podano jednocześnie channel_strategy i channels — to pola wykluczające się (oneof). Wybierz jedno.');
  }
  if (strategy && !DEMAND_GEN_STRATEGIES.includes(strategy)) {
    reasons.push(`Nieznana strategia kanałów "${strategy}". Dozwolone: ${DEMAND_GEN_STRATEGIES.join(', ')}.`);
  }
  for (const c of channels) {
    if (!DEMAND_GEN_CHANNELS.includes(c)) reasons.push(`Nieznany kanał "${c}". Dozwolone: ${DEMAND_GEN_CHANNELS.join(', ')}.`);
  }
  return { valid: reasons.length === 0, reasons };
}

/**
 * Plan a channel change on an EXISTING Demand Gen ad group.
 *
 * The update mask is built from the keys sent, so a channel is switched off only
 * when it is sent as `false`. That is why `channel_controls` always carries all
 * six channels — sending just the wanted ones would leave the old ones on.
 *
 * @param {{mode: string, strategy?: string, channels?: string[]}} current - from getDemandGenChannelControls
 * @param {{strategy?: string, channels?: string[]}} wanted - already validated by checkDemandGenChannels
 * @returns {{changed: boolean, from: string, to: string, channelControls: object}}
 */
export function planDemandGenChannelChange(current, wanted) {
  const strategy = String(wanted.strategy ?? '').trim().toUpperCase();
  const channels = [...new Set((wanted.channels || []).map((c) => String(c ?? '').trim().toLowerCase()).filter(Boolean))];
  const describe = (s, ch, mode) => (s ? `strategia ${s}` : (mode === 'default' ? 'domyślne kampanii' : `kanały: ${ch.join(', ') || '(żaden)'}`));

  const from = describe(current.mode === 'strategy' ? current.strategy : '', current.channels || [], current.mode);
  const to = describe(strategy, DEMAND_GEN_CHANNELS.filter((c) => channels.includes(c)), 'wanted');

  let changed;
  let channelControls;
  if (strategy) {
    changed = !(current.mode === 'strategy' && current.strategy === strategy);
    channelControls = { channel_strategy: strategy };
  } else {
    const have = new Set(current.mode === 'channels' ? current.channels : []);
    changed = current.mode !== 'channels' || DEMAND_GEN_CHANNELS.some((c) => have.has(c) !== channels.includes(c));
    const selected = {};
    for (const c of DEMAND_GEN_CHANNELS) selected[c] = channels.includes(c);
    channelControls = { selected_channels: selected };
  }
  return { changed, from, to, channelControls };
}

/** Google Ads limits for a promotion asset ("promocja"). */
export const PROMOTION_LIMITS = { targetChars: 25, codeChars: 15 };

/** Discount modifiers Google accepts on a promotion asset. */
const PROMOTION_MODIFIERS = new Set(['UP_TO']);

/**
 * Validate a promotion asset. Like callouts and price extensions, promotion
 * assets are immutable — "editing" one means creating a replacement and pausing
 * the old link (`pause-assets`).
 *
 * The two discount shapes are mutually exclusive: Google takes EITHER a percent
 * OFF or a money amount off, never both and never neither. When a minimum order
 * value is set it must be in the same currency as the discount, otherwise the
 * API accepts the asset and it silently fails to serve.
 *
 * A promotion asset without a Final URL is rejected by the API
 * (REQUIRED_NONEMPTY_LIST), so the URL is required here rather than optional.
 *
 * @param {{promotionTarget: string, percentOff?: number, moneyAmountOff?: number,
 *          currency?: string, ordersOverAmount?: number, promotionCode?: string,
 *          discountModifier?: string, finalUrl?: string}} p
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkPromotion(p) {
  const reasons = [];
  const target = String(p.promotionTarget ?? '').trim();
  if (!target) reasons.push('Puste "co obejmuje promocja" (promotion_target).');
  const n = [...target].length;
  if (n > PROMOTION_LIMITS.targetChars) reasons.push(`promotion_target ma ${n} znaków (limit ${PROMOTION_LIMITS.targetChars}): "${target}"`);

  const hasPct = Number.isFinite(p.percentOff) && p.percentOff > 0;
  const hasMoney = Number.isFinite(p.moneyAmountOff) && p.moneyAmountOff > 0;
  if (hasPct && hasMoney) reasons.push('Podano naraz percent_off i money_amount_off — Google przyjmuje tylko jedno z dwóch.');
  if (!hasPct && !hasMoney) reasons.push('Brak rabatu: podaj percent_off (np. 10) albo money_amount_off (np. 7) z walutą.');
  if (hasPct && p.percentOff > 100) reasons.push(`percent_off = ${p.percentOff}% (dopuszczalne 0-100).`);
  if (hasMoney && !String(p.currency ?? '').trim()) reasons.push('money_amount_off wymaga waluty (currency), np. EUR.');

  const hasMin = Number.isFinite(p.ordersOverAmount) && p.ordersOverAmount > 0;
  if (hasMin && hasMoney && p.ordersOverAmount <= p.moneyAmountOff) {
    reasons.push(`Próg zamówienia (${p.ordersOverAmount}) nie jest wyższy od rabatu (${p.moneyAmountOff}) — taka promocja nie ma sensu.`);
  }
  if (hasMin && !String(p.currency ?? '').trim()) reasons.push('orders_over_amount wymaga waluty (currency) — tej samej co rabat.');

  // Code and minimum order are the two forms of the API's `promotion_trigger` oneof.
  const code = String(p.promotionCode ?? '').trim();
  if (code && [...code].length > PROMOTION_LIMITS.codeChars) reasons.push(`promotion_code ma ${[...code].length} znaków (limit ${PROMOTION_LIMITS.codeChars}): "${code}"`);
  if (code && hasMin) reasons.push('Podano naraz promotion_code i orders_over_amount — Google przyjmuje tylko jedno z dwóch.');

  if (!String(p.finalUrl ?? '').trim()) reasons.push('Brak final_url — Google wymaga adresu docelowego na assecie promocji.');

  const mod = String(p.discountModifier ?? '').trim().toUpperCase();
  if (mod && !PROMOTION_MODIFIERS.has(mod)) reasons.push(`discount_modifier = "${mod}" — dopuszczalne: ${[...PROMOTION_MODIFIERS].join(', ')} albo puste.`);

  return { valid: reasons.length === 0, reasons };
}

// --- Conversion actions (wdrażanie konwersji) --------------------------------

/**
 * Conversion action types this connector creates. Deliberately narrow: these are
 * the ones you deploy by hand — a website tag (`WEBPAGE`), a call from the site
 * (`WEBSITE_CALL`), a call straight from the ad's call asset (`AD_CALL`), or
 * offline imports (`UPLOAD_CLICKS` / `UPLOAD_CALLS`).
 *
 * Everything else in the API enum (GOOGLE_ANALYTICS_4_*, FIREBASE_*, STORE_*,
 * app-analytics types) is NOT created this way — those appear in the account by
 * linking GA4 / Firebase / a store feed, and asking the API to create one either
 * fails or produces a dead action that never fires.
 */
export const CONVERSION_TYPES = ['WEBPAGE', 'WEBSITE_CALL', 'AD_CALL', 'UPLOAD_CLICKS', 'UPLOAD_CALLS'];

/** Types that count a phone call — the only ones where a minimum call length applies. */
const CALL_CONVERSION_TYPES = new Set(['WEBSITE_CALL', 'AD_CALL']);

/** Conversion categories Google accepts (the enum minus UNSPECIFIED/UNKNOWN). */
export const CONVERSION_CATEGORIES = [
  'DEFAULT', 'PAGE_VIEW', 'PURCHASE', 'SIGNUP', 'DOWNLOAD', 'ADD_TO_CART', 'BEGIN_CHECKOUT',
  'SUBSCRIBE_PAID', 'PHONE_CALL_LEAD', 'IMPORTED_LEAD', 'SUBMIT_LEAD_FORM', 'BOOK_APPOINTMENT',
  'REQUEST_QUOTE', 'GET_DIRECTIONS', 'OUTBOUND_CLICK', 'CONTACT', 'ENGAGEMENT', 'STORE_VISIT',
  'STORE_SALE', 'QUALIFIED_LEAD', 'CONVERTED_LEAD',
];

/** Categories that describe a lead, not a sale — used only for the warnings below. */
const LEAD_CATEGORIES = new Set([
  'SIGNUP', 'PHONE_CALL_LEAD', 'IMPORTED_LEAD', 'SUBMIT_LEAD_FORM', 'BOOK_APPOINTMENT',
  'REQUEST_QUOTE', 'CONTACT', 'QUALIFIED_LEAD', 'CONVERTED_LEAD',
]);

/** How many conversions one click may produce. */
export const CONVERSION_COUNTING_TYPES = ['ONE_PER_CLICK', 'MANY_PER_CLICK'];

/** Attribution models settable on a conversion action. */
export const CONVERSION_ATTRIBUTION_MODELS = [
  'GOOGLE_ADS_LAST_CLICK', 'GOOGLE_SEARCH_ATTRIBUTION_FIRST_CLICK',
  'GOOGLE_SEARCH_ATTRIBUTION_LINEAR', 'GOOGLE_SEARCH_ATTRIBUTION_TIME_DECAY',
  'GOOGLE_SEARCH_ATTRIBUTION_POSITION_BASED', 'GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN',
];

/**
 * Statuses the connector will set on a conversion action. `REMOVED` is absent on
 * purpose (no-delete policy) — retiring a conversion means `HIDDEN`, which stops
 * it from counting while the history stays readable.
 */
export const CONVERSION_STATUSES = ['ENABLED', 'HIDDEN'];

/** Google's hard bounds on the conversion windows, in days. */
export const CONVERSION_LOOKBACK = { clickMin: 1, clickMax: 90, viewMin: 1, viewMax: 30 };

/**
 * Validate one conversion action before it is created or updated.
 *
 * Two separate outputs, and the difference matters: `reasons` are API-level
 * errors that block the batch, `warnings` are configurations the API accepts
 * happily but which quietly break measurement or bidding later (a purchase
 * counted once per click, revenue flattened to one default value). Warnings ride
 * along in the dry-run plan so the operator sees them before `--commit`.
 *
 * On an update only the fields actually present are checked — a CSV row that
 * only flips `primary_for_goal` must not be rejected for "missing type".
 *
 * @param {{name?: string, type?: string, category?: string, status?: string,
 *          countingType?: string, attributionModel?: string, primaryForGoal?: boolean,
 *          defaultValue?: number|string, currency?: string, alwaysUseDefaultValue?: boolean,
 *          clickLookbackDays?: number|string, viewLookbackDays?: number|string,
 *          callDurationSeconds?: number|string}} c
 * @param {{isUpdate?: boolean}} [opts]
 * @returns {{valid: boolean, reasons: string[], warnings: string[]}}
 */
export function checkConversionAction(c, opts = {}) {
  const isUpdate = !!opts.isUpdate;
  const reasons = [];
  const warnings = [];
  const up = (v) => String(v ?? '').trim().toUpperCase();
  const given = (v) => v !== undefined && v !== null && String(v).trim() !== '';

  const name = String(c.name ?? '').trim();
  if (!isUpdate && !name) reasons.push('Brak nazwy konwersji (name).');

  const type = up(c.type);
  if (given(c.type) && !CONVERSION_TYPES.includes(type)) {
    reasons.push(`type = "${type}" — ten connector tworzy tylko: ${CONVERSION_TYPES.join(', ')}. Konwersje z GA4/Firebase powstają przez połączenie usługi, nie przez API.`);
  }
  if (!isUpdate && !given(c.type)) reasons.push('Brak type (np. WEBPAGE dla konwersji ze strony).');

  const category = up(c.category);
  if (given(c.category) && !CONVERSION_CATEGORIES.includes(category)) {
    reasons.push(`category = "${category}" — nieznana kategoria. Dozwolone: ${CONVERSION_CATEGORIES.join(', ')}.`);
  }
  if (!isUpdate && !given(c.category)) reasons.push('Brak category (np. PURCHASE dla zakupu, SUBMIT_LEAD_FORM dla formularza).');

  if (given(c.status)) {
    assertNotRemoval(c.status); // throws with the no-delete policy
    if (!CONVERSION_STATUSES.includes(up(c.status))) {
      reasons.push(`status = "${up(c.status)}" — dozwolone: ${CONVERSION_STATUSES.join(', ')} (wycofanie konwersji to HIDDEN, nie usunięcie).`);
    }
  }

  const counting = up(c.countingType);
  if (given(c.countingType) && !CONVERSION_COUNTING_TYPES.includes(counting)) {
    reasons.push(`counting_type = "${counting}" — dozwolone: ${CONVERSION_COUNTING_TYPES.join(', ')}.`);
  }

  if (given(c.attributionModel) && !CONVERSION_ATTRIBUTION_MODELS.includes(up(c.attributionModel))) {
    reasons.push(`attribution_model = "${up(c.attributionModel)}" — dozwolone: ${CONVERSION_ATTRIBUTION_MODELS.join(', ')}.`);
  }

  if (given(c.defaultValue)) {
    const v = Number(c.defaultValue);
    if (!Number.isFinite(v) || v < 0) reasons.push(`default_value = "${c.defaultValue}" — musi być liczbą >= 0.`);
  }
  if (given(c.currency) && !/^[A-Za-z]{3}$/.test(String(c.currency).trim())) {
    reasons.push(`currency = "${c.currency}" — oczekiwano trzyliterowego kodu waluty (np. PLN).`);
  }
  if (c.alwaysUseDefaultValue === true && !given(c.defaultValue)) {
    reasons.push('always_use_default_value = TRUE bez default_value — każda konwersja dostałaby wartość 0.');
  }

  const win = (v, min, max, label) => {
    if (!given(v)) return;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) reasons.push(`${label} = "${v}" — musi być całkowitą liczbą dni z zakresu ${min}-${max}.`);
  };
  win(c.clickLookbackDays, CONVERSION_LOOKBACK.clickMin, CONVERSION_LOOKBACK.clickMax, 'click_through_lookback_days');
  win(c.viewLookbackDays, CONVERSION_LOOKBACK.viewMin, CONVERSION_LOOKBACK.viewMax, 'view_through_lookback_days');

  if (given(c.callDurationSeconds)) {
    const n = Number(c.callDurationSeconds);
    if (!Number.isInteger(n) || n < 0 || n > 10000) reasons.push(`call_duration_seconds = "${c.callDurationSeconds}" — musi być całkowitą liczbą sekund 0-10000.`);
    if (given(c.type) && !CALL_CONVERSION_TYPES.has(type)) reasons.push(`call_duration_seconds dotyczy tylko konwersji telefonicznych (${[...CALL_CONVERSION_TYPES].join(', ')}), nie ${type}.`);
  }

  // Configurations the API accepts and the account regrets.
  if (category === 'PURCHASE') {
    if (c.alwaysUseDefaultValue === true) {
      warnings.push(`"${name || 'PURCHASE'}": always_use_default_value na zakupie spłaszcza przychód do jednej kwoty — ROAS przestanie odpowiadać rzeczywistości. Wartość powinna przychodzić ze strony (transaction value).`);
    }
    if (counting === 'ONE_PER_CLICK') {
      warnings.push(`"${name || 'PURCHASE'}": counting_type = ONE_PER_CLICK na zakupie — drugie zamówienie z tego samego kliknięcia nie policzy się. Dla e-commerce standardem jest MANY_PER_CLICK.`);
    }
    if (c.primaryForGoal === false) {
      warnings.push(`"${name || 'PURCHASE'}": zakup jako konwersja dodatkowa (primary_for_goal = FALSE) nie wejdzie do licytacji — Smart Bidding jej nie użyje.`);
    }
  }
  if (LEAD_CATEGORIES.has(category)) {
    if (counting === 'MANY_PER_CLICK') {
      warnings.push(`"${name || category}": counting_type = MANY_PER_CLICK na leadzie policzy każde powtórzenie tego zdarzenia z jednego kliknięcia. Dla leadów standardem jest ONE_PER_CLICK.`);
    }
    if (!given(c.defaultValue) && c.alwaysUseDefaultValue !== true) {
      warnings.push(`"${name || category}": lead bez wartości (default_value) — tCPA zadziała, tROAS nie ma z czego liczyć.`);
    }
  }

  return { valid: reasons.length === 0, reasons, warnings };
}

/**
 * Plan a URL change on a custom audience (custom segment). `members` is one
 * repeated field — the API replaces it whole — so the plan returns the FULL list
 * to write back. Non-URL members (keywords, apps, place categories) pass through.
 * URLs compare without protocol, "www." and trailing slash; re-adding a present
 * URL is skipped, removing an absent one is reported instead of failing.
 *
 * @param {Array<object>} currentMembers - `custom_audience.members` as read from the API
 * @param {string[]} [add]
 * @param {string[]} [remove]
 * @returns {{members: object[], added: string[], skipped: string[], removed: string[], notFound: string[]}}
 */
export function planCustomAudienceUrls(currentMembers, add = [], remove = []) {
  const norm = (u) => String(u).trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const key = (u) => norm(u).toLowerCase().replace(/^www\./, '');
  const TYPE = { 2: 'KEYWORD', 3: 'URL', 4: 'PLACE_CATEGORY', 5: 'APP' };
  const current = (currentMembers || []).map((m) => {
    const out = { member_type: TYPE[m.member_type] || m.member_type };
    for (const f of ['keyword', 'url', 'place_category', 'app']) if (m[f] != null && m[f] !== '') out[f] = m[f];
    return out;
  });
  const drop = new Set(remove.map(key).filter(Boolean));
  const present = new Set(current.filter((m) => m.url != null).map((m) => key(m.url)));
  const wanted = [...new Map(add.map(norm).filter(Boolean).map((u) => [key(u), u])).values()];
  const added = wanted.filter((u) => !present.has(key(u)) && !drop.has(key(u)));
  const kept = current.filter((m) => !(m.url != null && drop.has(key(m.url))));
  return {
    members: [...kept, ...added.map((url) => ({ member_type: 'URL', url }))],
    added,
    skipped: wanted.filter((u) => present.has(key(u))),
    removed: current.filter((m) => m.url != null && drop.has(key(m.url))).map((m) => m.url),
    notFound: [...drop].filter((k) => !present.has(k)),
  };
}

/**
 * Plan adding a segment to a PMax asset group's audience signal. The signal
 * points at an Audience whose `dimensions` hold one `audience_segments` list (user
 * lists, custom audiences, interests…); adding = appending one segment to it, the
 * rest stays. Returns the FULL `dimensions` to write back.
 *
 * The segment is either a custom audience resource name (string) or an object
 * `{ user_list: rn }` / `{ custom_audience: rn }` — a remarketing list goes in the
 * same list as a custom segment.
 *
 * @param {Array<object>} dimensions - `audience.dimensions` as read from the API
 * @param {string|{user_list?: string, custom_audience?: string}} segment
 * @returns {{dimensions: object[], alreadyPresent: boolean}}
 */
export function planAudienceSegmentAdd(dimensions, segment) {
  const spec = typeof segment === 'string' ? { custom_audience: segment } : (segment || {});
  const kind = spec.user_list ? 'user_list' : 'custom_audience';
  const rn = spec[kind];
  const dims = JSON.parse(JSON.stringify(dimensions || []));
  const segDim = dims.find((d) => d.audience_segments);
  const segments = segDim?.audience_segments?.segments || [];
  if (segments.some((s) => s[kind]?.[kind] === rn)) {
    return { dimensions: dims, alreadyPresent: true };
  }
  const seg = { [kind]: { [kind]: rn } };
  if (segDim) segDim.audience_segments.segments = [...segments, seg];
  else dims.push({ audience_segments: { segments: [seg] } });
  return { dimensions: dims, alreadyPresent: false };
}

/**
 * Plan removing one segment from an Audience — the mirror of
 * `planAudienceSegmentAdd`, same segment forms. Matching is by resource name only,
 * so a list the account can no longer read (e.g. one that lived in a former
 * agency's manager account) can still be taken out. Other dimensions (age,
 * gender…) stay untouched. Returns the FULL `dimensions` to write back.
 *
 * @param {Array<object>} dimensions - `audience.dimensions` as read from the API
 * @param {string|{user_list?: string, custom_audience?: string}} segment
 * @returns {{dimensions: Array<object>, notPresent: boolean, remaining: number}}
 */
export function planAudienceSegmentRemove(dimensions, segment) {
  const spec = typeof segment === 'string' ? { custom_audience: segment } : (segment || {});
  const kind = spec.user_list ? 'user_list' : 'custom_audience';
  const rn = spec[kind];
  const dims = JSON.parse(JSON.stringify(dimensions || []));
  const segDim = dims.find((d) => d.audience_segments);
  const segments = segDim?.audience_segments?.segments || [];
  const kept = segments.filter((s) => s[kind]?.[kind] !== rn);
  if (kept.length === segments.length) return { dimensions: dims, notPresent: true, remaining: segments.length };
  segDim.audience_segments.segments = kept;
  return { dimensions: dims, notPresent: false, remaining: kept.length };
}

/**
 * Plan adding languages to a campaign. A campaign with NO language criteria
 * targets every language — adding one would NARROW it, the opposite of the
 * intent — so such a campaign is reported as `allLanguages` and gets nothing.
 *
 * @param {Array<string|number>} currentIds - language constant IDs already targeted
 * @param {Array<string|number>} wantedIds
 * @returns {{toAdd: string[], alreadyPresent: string[], allLanguages: boolean}}
 */
export function planCampaignLanguages(currentIds = [], wantedIds = []) {
  const current = new Set(currentIds.map(String));
  const wanted = [...new Set(wantedIds.map(String))];
  if (current.size === 0) return { toAdd: [], alreadyPresent: [], allLanguages: true };
  return {
    toAdd: wanted.filter((id) => !current.has(id)),
    alreadyPresent: wanted.filter((id) => current.has(id)),
    allLanguages: false,
  };
}

const MINUTE_VALUE = { ZERO: 0, FIFTEEN: 15, THIRTY: 30, FORTY_FIVE: 45 };

/** "MONDAY 00:00-24:00" — one ad schedule entry in a readable form. */
export function formatScheduleEntry(t) {
  const hm = (h, m) => `${String(h).padStart(2, '0')}:${String(MINUTE_VALUE[m] ?? 0).padStart(2, '0')}`;
  return `${t.day_of_week} ${hm(t.start_hour, t.start_minute)}-${hm(t.end_hour, t.end_minute)}`;
}

/**
 * Plan replacing a campaign's ad schedule. The new schedule REPLACES the old one
 * as a whole — Google refuses entries that overlap on the same day, so adding
 * "MON 00:00-24:00" next to an existing "MON 07:00-18:00" fails; removing and
 * creating in one request is the only way to change hours.
 *
 * `spec` uses the call-asset format ("MON-FRI 00:00-24:00; SAT 10:00-14:00",
 * Polish day codes work too). "always" removes every entry — the campaign then
 * serves all day, every day. Entries with a bid modifier lose it on replacement;
 * those are listed in `lostBidModifiers` so the simulation shows it.
 *
 * @param {Array<object>} current - entries now on the campaign (day_of_week, start_hour, start_minute, end_hour, end_minute, bid_modifier)
 * @param {string} spec
 * @returns {{wanted: object[], toRemove: number, unchanged: boolean, lostBidModifiers: string[], reasons: string[]}}
 */
export function planAdSchedule(current = [], spec) {
  const raw = String(spec ?? '').trim();
  const reasons = [];
  let wanted = [];
  if (!raw) {
    reasons.push('Pusty harmonogram — podaj np. "MON-FRI 00:00-24:00" albo "always" (bez ograniczeń).');
  } else if (raw.toLowerCase() !== 'always') {
    const parsed = parseCallSchedule(raw);
    reasons.push(...parsed.reasons);
    wanted = parsed.targets;
    const minutes = (h, m) => h * 60 + (MINUTE_VALUE[m] ?? 0);
    for (const day of new Set(wanted.map((t) => t.day_of_week))) {
      const spans = wanted.filter((t) => t.day_of_week === day)
        .map((t) => [minutes(t.start_hour, t.start_minute), minutes(t.end_hour, t.end_minute)])
        .sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < spans.length; i++) {
        if (spans[i][0] < spans[i - 1][1]) { reasons.push(`Godziny w dniu ${day} nachodzą na siebie — Google tego nie przyjmie.`); break; }
      }
      if (spans.length > 6) reasons.push(`Dzień ${day} ma ${spans.length} przedziałów (limit Google: 6).`);
    }
  }
  const key = (t) => formatScheduleEntry(t);
  const now = current.map(key).sort();
  const next = wanted.map(key).sort();
  const unchanged = now.length === next.length && now.every((k, i) => k === next[i]);
  const lostBidModifiers = current
    .filter((t) => t.bid_modifier != null && t.bid_modifier !== 0 && t.bid_modifier !== 1)
    .map((t) => `${key(t)} (×${t.bid_modifier})`);
  return { wanted, toRemove: current.length, unchanged, lostBidModifiers: unchanged ? [] : lostBidModifiers, reasons };
}

/**
 * Short names for the "let Google generate it" switches of a campaign
 * (`campaign.asset_automation_settings`) — Final URL expansion, text, image and
 * video generation. The full enum name is accepted as well; `all` means every one.
 */
export const ASSET_AUTOMATION_ALIASES = {
  'url-expansion': 'FINAL_URL_EXPANSION_TEXT_ASSET_AUTOMATION',
  text: 'TEXT_ASSET_AUTOMATION',
  'image-extraction': 'GENERATE_IMAGE_EXTRACTION',
  'image-enhancement': 'GENERATE_IMAGE_ENHANCEMENT',
  'image-design-versions': 'GENERATE_DESIGN_VERSIONS_FOR_IMAGES',
  'video-enhancement': 'GENERATE_ENHANCED_YOUTUBE_VIDEOS',
  'video-vertical': 'GENERATE_VERTICAL_YOUTUBE_VIDEOS',
  'video-shorter': 'GENERATE_SHORTER_YOUTUBE_VIDEOS',
  'video-from-assets': 'GENERATE_VIDEOS_FROM_OTHER_ASSETS',
  'landing-page-preview': 'GENERATE_LANDING_PAGE_PREVIEW',
};

/**
 * The asset automation switches Performance Max accepts. The rest (vertical /
 * shorter videos, videos from other assets, landing page preview) are refused
 * for PMax with ENUM_VALUE_NOT_PERMITTED.
 */
export const PMAX_ASSET_AUTOMATION = [
  'FINAL_URL_EXPANSION_TEXT_ASSET_AUTOMATION',
  'TEXT_ASSET_AUTOMATION',
  'GENERATE_IMAGE_EXTRACTION',
  'GENERATE_IMAGE_ENHANCEMENT',
  'GENERATE_DESIGN_VERSIONS_FOR_IMAGES',
  'GENERATE_ENHANCED_YOUTUBE_VIDEOS',
];

/**
 * Resolve aliases / enum names to asset automation types.
 *
 * @param {string[]} names
 * @returns {{types: string[], unknown: string[]}}
 */
export function resolveAssetAutomationTypes(names = []) {
  const full = new Set(Object.values(ASSET_AUTOMATION_ALIASES));
  const types = [];
  const unknown = [];
  for (const raw of names) {
    const n = String(raw).trim();
    if (!n) continue;
    if (n.toLowerCase() === 'all') types.push(...full);
    else if (ASSET_AUTOMATION_ALIASES[n.toLowerCase()]) types.push(ASSET_AUTOMATION_ALIASES[n.toLowerCase()]);
    else if (full.has(n.toUpperCase())) types.push(n.toUpperCase());
    else unknown.push(n);
  }
  return { types: [...new Set(types)], unknown };
}

/**
 * Plan a change of a campaign's asset automation switches.
 *
 * `asset_automation_settings` is a repeated field, so the update carries the
 * WHOLE merged list: the current settings with the requested ones overridden.
 * Sending only the changed entries would risk dropping the others. A type
 * missing from the current list is reported as DEFAULT — Google's own default,
 * which for most switches on Performance Max means opted in.
 *
 * Switches outside `allowed` (when given) are left out and listed in
 * `notApplicable` — `all` on a PMax campaign must not fail the whole batch on
 * the video switches PMax does not have.
 *
 * @param {Object<string,string>} current - type → 'OPTED_IN' | 'OPTED_OUT'
 * @param {Object<string,string>} wanted - type → 'OPTED_IN' | 'OPTED_OUT'
 * @param {string[]} [allowed] - types the campaign accepts; all when omitted
 * @returns {{settings: Array<object>, changes: Array<{type:string,from:string,to:string}>, unchanged: string[], notApplicable: string[]}}
 */
export function planAssetAutomation(current = {}, wanted = {}, allowed) {
  const notApplicable = allowed ? Object.keys(wanted).filter((t) => !allowed.includes(t)) : [];
  const applicable = Object.fromEntries(Object.entries(wanted).filter(([t]) => !notApplicable.includes(t)));
  const merged = { ...current, ...applicable };
  const changes = [];
  const unchanged = [];
  for (const [type, to] of Object.entries(applicable)) {
    const from = current[type] || 'DEFAULT';
    if (from === to) unchanged.push(type);
    else changes.push({ type, from, to });
  }
  const settings = Object.entries(merged).map(([type, status]) => ({
    asset_automation_type: type,
    asset_automation_status: status,
  }));
  return { settings, changes, unchanged, notApplicable };
}

/**
 * Plan AI Max changes for Search campaigns: the campaign switch
 * (`ai_max_setting.enable_ai_max`) and, per ad group, search term matching
 * (`ai_max_ad_group_setting.disable_search_term_matching`).
 *
 * The two levels are independent on purpose. AI Max can stay ON in the campaign
 * (ready to take over from Dynamic Search Ads) while every keyword ad group has
 * search term matching OFF, so in practice nothing expands beyond the keywords.
 *
 * Only SEARCH_STANDARD ad groups carry the ad-group setting — DSA and other
 * types are listed in `notApplicable`, never sent. A setting the API returns
 * empty counts as Google's default: matching ON (disable = false).
 *
 * @param {Array<{id:string,name:string,enabled:boolean}>} campaigns
 * @param {Array<{id:string,name:string,campaign:string,type:string,disabled:boolean}>} adGroups
 * @param {{aiMax?: 'on'|'off', searchTermMatching?: 'on'|'off'}} wanted
 * @returns {{campaignChanges: Array<object>, adGroupChanges: Array<object>, unchanged: string[], notApplicable: string[]}}
 */
export function planAiMax(campaigns = [], adGroups = [], { aiMax, searchTermMatching } = {}) {
  const valid = (v) => v === undefined || v === 'on' || v === 'off';
  if (!valid(aiMax) || !valid(searchTermMatching)) {
    throw new Error('update-ai-max: --ai-max i --search-term-matching przyjmują tylko on albo off.');
  }
  const campaignChanges = [];
  const adGroupChanges = [];
  const unchanged = [];
  const notApplicable = [];
  if (aiMax) {
    const to = aiMax === 'on';
    for (const c of campaigns) {
      if (!!c.enabled === to) unchanged.push(`kampania ${c.name}: AI Max już ${aiMax}`);
      else campaignChanges.push({ campaignId: c.id, campaign: c.name, enableAiMax: { from: !!c.enabled, to } });
    }
  }
  if (searchTermMatching) {
    const disable = searchTermMatching === 'off';
    for (const g of adGroups) {
      if (g.type !== 'SEARCH_STANDARD') {
        notApplicable.push(`${g.campaign} > ${g.name} (${g.type})`);
        continue;
      }
      if (!!g.disabled === disable) unchanged.push(`${g.campaign} > ${g.name}: dopasowanie już ${searchTermMatching}`);
      else adGroupChanges.push({ adGroupId: g.id, adGroup: g.name, campaign: g.campaign, searchTermMatching: { from: g.disabled ? 'off' : 'on', to: searchTermMatching } });
    }
  }
  return { campaignChanges, adGroupChanges, unchanged, notApplicable };
}

/** Google Ads limits for headlines / descriptions linked at CAMPAIGN level. */
export const CAMPAIGN_TEXT_ASSET_LIMITS = {
  HEADLINE: { chars: 30, maxEnabled: 3 },
  DESCRIPTION: { chars: 90, maxEnabled: 2 },
};

/**
 * Validate a campaign-level headline / description (a text asset that Google
 * mixes into every RSA of the campaign). Same length and policy checks as RSA text.
 *
 * @param {string} fieldType - 'HEADLINE' | 'DESCRIPTION'
 * @param {string} text
 * @returns {{valid: boolean, reasons: string[]}}
 */
export function checkCampaignTextAsset(fieldType, text) {
  const reasons = [];
  const limits = CAMPAIGN_TEXT_ASSET_LIMITS[fieldType];
  const raw = String(text ?? '').trim();
  if (!limits) reasons.push(`field_type musi być HEADLINE albo DESCRIPTION (jest: "${fieldType}").`);
  if (!raw) reasons.push('Pusty tekst.');
  if (limits && adTextLength(raw) > limits.chars) reasons.push(`${fieldType} ma ${adTextLength(raw)} zn. (limit ${limits.chars}): "${raw}"`);
  reasons.push(...adTextPolicyReasons([[fieldType === 'DESCRIPTION' ? 'Tekst' : 'Nagłówek', [raw]]]));
  return { valid: reasons.length === 0, reasons };
}

/** YYYY-MM-DD that is a real calendar date. */
export function isIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
