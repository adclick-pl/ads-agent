---
name: gads-connector
description: |
  Connect to and manage Google Ads accounts (agency/MCC or in-house) through a self-contained Node.js connector. Use when the user wants to query a Google Ads account (campaigns, keywords, search terms, budgets, raw GAQL), or mutate it (pause/enable campaigns, change daily budgets, add negative keywords or placement exclusions, deploy conversion tracking). Triggers: "gads-connector", "Google Ads connector", "połącz się z Google Ads", "pobierz kampanie z konta", "zmień budżet", "wstrzymaj kampanię", "dodaj negatywy", "raw GAQL", "test połączenia Google Ads", "wdróż konwersje", "konwersje w koncie", "ID konwersji do GTM", "etykieta konwersji".
---

# Google Ads Connector (gads-connector)

Self-contained connector that lets Claude Code (or any AI mini-agent) talk to the
Google Ads API. Written in Node.js, built on the
[`google-ads-api`](https://www.npmjs.com/package/google-ads-api) wrapper. Everything
the skill needs lives inside this folder — scripts, config templates, and an offline
test — so it is portable and testable.

**Skill folder:** `.claude/skills/gads-connector/`
All commands below are run **from inside that folder** unless noted.

## When to use this skill

- The user wants to **read** a Google Ads account: campaigns, keywords, search
  terms, placements, budgets, or an arbitrary GAQL query.
- The user wants to **mutate** an account: pause/enable a campaign, change a daily
  budget, add or remove negative keywords (campaign or ad group), or add account-level placement exclusions
  (website domains and YouTube channels).
- Agency / MCC setups (parent → child accounts) and single in-house accounts both work.

Do **not** use this for writing ad copy (→ `gads-reklamy`), client-facing reports
(→ `raport-klienta`), or portfolio reviews (→ `przeglad-tygodniowy`).
This skill is the low-level *connection layer* those workflows can build on.

## First-time setup (once per machine)

1. **Install dependencies** (only the first time, or after `git pull`).
   Run `npm install` once at the **package root** (the `Ads-Agent/` folder that
   holds `package.json`). `node_modules` lives there and serves every skill —
   Node resolves packages up the directory tree, so this skill folder stays clean.
2. **Add credentials. Copy `references/.env.example` → `.env` (in this skill
   folder) and fill in the five values.
   To obtain them, follow `README.md` → *Setup Google Ads API*. The refresh token
   is no longer typed in by hand: with `client_id` + `client_secret` in place,
   authorize through the shared `google-auth` skill
   (`../google-auth/SKILL.md`):
   ```bash
   node scripts/auth.js [--account=<email>]   # prints the link AND runs the shared listener
   ```
   > The script waits for the browser callback on `localhost:3000`, so run it in the
   > **background** (it must survive between turns), then give the user the link.
   The token lands in `~/.ads-agent/google/<email>.json` (one file per Google account,
   e-mail taken from Google — a second login never overwrites the first). The
   connector reads it from there; `GADS_REFRESH_TOKEN` in `.env` still wins.
   `~/google-ads.yaml` (if present) is rewritten with the default account's refresh
   token after every authorization. A client managed from another Google login:
   set `"googleAccount": "<email>"` on its entry in `.claude/accounts.json`.
   When a login later expires (every 7 days for an OAuth app in “Testing”), every
   action stops with `INVALID_GRANT` and the `google-auth` message „Logowanie konta Google …
   wygasło i wystarczy je odnowić”. That is a routine renewal — follow `google-auth`
   (`../google-auth/SKILL.md` → „Tokeny wygasające co 7 dni”), not a fix in this connector.
3. **Test the live connection:**
   ```bash
   node scripts/cli.js --action=test-connection
   ```

## How to operate (the agent's playbook)

The connector exposes the same capabilities through four interfaces. **For use
inside Claude Code, prefer the CLI** (`node scripts/cli.js ...`) — it is the only
interface that needs no extra process and returns clean JSON with `--json`.

### Choosing the account

Pass the target account with `--account=` — a 10-digit ID, an alias from the
registry, or simply the **account name as it appears in Google Ads**. A name the
registry doesn't know is looked up among the accounts this login can reach
(`znajdzKonto` in `scripts/accounts.js`; skills use the same function), so a fresh
install works by name from the first command. Several matches stop the run with the
candidates. Optionally, users can keep an account registry at `.claude/accounts.json`
(project root, gitignored — see `references/accounts.example.json`) for short aliases:

```bash
node scripts/cli.js --list-accounts            # show the registry (names → IDs)
node scripts/cli.js --action=get-campaigns --account="Example Client One" --days=30
```

When an account is resolved from the registry, its `login_customer_id` (MCC) and
`timezone` are applied automatically; an account found by name gets them from the API.

**Creating the registry — `init-accounts`.** Typing dozens of accounts by hand is
the reason most setups never get a registry at all:

```bash
node scripts/cli.js --action=init-accounts             # simulate: show what it would write
node scripts/cli.js --action=init-accounts --commit    # write it
```

It reads every account this login can reach, builds a key from the account name,
and fills in `id`, `login_customer_id`, `currency` and `timezone`. Manager
accounts, non-enabled accounts and anything already in the registry are skipped,
each with a stated reason. **Existing entries are never overwritten**, so it is
safe to re-run after gaining access to new accounts.

Two things it deliberately leaves to a human. It never writes `aliases`, because
an unchecked short name is a wrong-account risk in a tool that changes budgets,
and it never sets `default`. One brand on several markets ("Zielony Ogród.pl",
"Zielony Ogród.es") gets the market from the name in the key (`zielonyogrodpl`,
`zielonyogrodes`); same names with no market get the last 4 digits of the account
ID. An account with no usable name is named after the domain its ads (or PMax asset
groups) point to, and as the last resort `konto` + the last 4 digits of its ID — no
enabled client account is left out over its name.

**Checking the registry — `check-accounts`.** Reports duplicated keys, ids and
aliases, aliases shadowed by another entry's key or name, and multiple accounts
flagged `default`. Exit code 1 when it finds something. A selector matching more
than one entry now **stops the run** instead of silently taking the first match.

The registry key doubles as the client's folder name under `Konta Google Ads/`, so keys are
lowercase ASCII with no separators (`zielonyogrod`). That is the same shape the
`ga4-connector` and `gsc-connector` propose, which is why one client resolves the
same way in all three.

**Finding an account when you don't know its ID — use `list-accessible`.**
`list-accounts` only lists children of *one* MCC, so it misses accounts that were
shared with you **directly** (e.g. a client added you as a user on their own
account, outside our MCC). `list-accessible` enumerates **everything you can
reach** — directly-shared accounts *and* every child under each MCC you manage —
and for each row shows the `login_customer_id` you must pass to query it:

```bash
node scripts/cli.js --action=list-accessible --auto
```

- `Login (MCC) = — bezpośrednio —` → query the account directly (`--customer=<ID>`,
  no `--login-customer-id`). This is the case for accounts shared straight to you.
- `Login (MCC) = <id>` → pass that MCC: `--customer=<ID> --login-customer-id=<id>`.

Reach for this first whenever the user names an account that isn't in the registry
or isn't found under the MCC.

### Read actions (safe, no confirmation needed)

**For the authoritative, always-current list of actions, run `node scripts/cli.js --help`.**
It is generated from the code, so it never drifts — do not maintain a copy of the
action catalog here (e.g. there are separate `get-search-terms` for Search and
`get-pmax-search-terms` for Performance Max; `--help` always shows what exists).

Common shape — pick the action from `--help`, then add `--customer` and flags:

```bash
node scripts/cli.js --help
node scripts/cli.js --action=<action> --customer=1234567890 --days=30 --auto
```

Output modes:
- **`--auto` — recommended default for agent use.** The connector returns the
  rows inline as JSON when the result is small (≤ 500 rows by default), and only
  writes a CSV file when it's large — then stdout returns
  `{output, rowCount, columns, preview}` (a 10-row preview), so big pulls never
  flood the context window. Tune the cut-off with `--max-inline-rows=N`. If you
  also pass `--output=path.csv`, that's where a large result is written; otherwise
  it goes to a temp file.
- `--json` — **force** inline JSON regardless of size. Use only when you know the
  result is small, or you deliberately want every row in context.
- `--output=path.csv` — **force** writing to a CSV file (returns the summary, no
  rows inline).
- neither — a human-readable table (for a person, not for parsing).

Prefer `--auto` for reads: it gives you the data directly when small and protects
context automatically when large — no need to guess the size up front.

Keyword research: `keyword-ideas` is **not GAQL** — it calls the Keyword Planner
service (`generateKeywordIdeas`). Pass `--keywords="a,b"` and/or `--url=...` as
seeds; it returns avg monthly searches, competition and the top-of-page bid range,
sorted by volume. Defaults target Poland (`--geo=2616`) + Polish (`--language=1030`);
override for other markets. Use it as the base layer to expand a keyword set — a
script can build clustering/intent/scoring on top of these rows.

Dates: `--days=N` computes the range in the account's timezone — taken from
`accounts.json` if set, otherwise fetched from the account via the API, otherwise
the machine's local time. In a raw GAQL query you can also use Google's own macros
(`segments.date DURING LAST_30_DAYS`), which Google evaluates in the account timezone.

### Write actions (mutations) — simulation is the default

**Writes are opt-in.** Every mutating action runs as a simulation and returns what
*would* happen; it touches the account only when you pass **`--commit`**. Reads are
unaffected. This is enforced in the CLI, not by convention: the read-only actions are
a closed set and everything else — including any action added later — needs
`--commit`. A forgotten flag can therefore only ever produce a dry-run. A simulated
run ends with a `🔒 SYMULACJA` line, so a dry-run can't be mistaken for a done deal.

**Mandatory protocol:**
1. Run the mutation (no flag needed — it simulates) and **show the user the result**.
2. Wait for explicit user confirmation.
3. Re-run the exact same command **with `--commit`** to write.

`--dry-run` still works and forces a simulation even alongside `--commit`; it is now
redundant on its own, kept so older commands keep behaving safely.

```bash
# Pause / enable a campaign
node scripts/cli.js --action=update-status --customer=1234567890 --campaign=987654321 --status=PAUSED

# Pause / enable ADS by bare ad ID (the id shown in the UI), single, list or CSV
node scripts/cli.js --action=update-ad-status --customer=1234567890 --ad=670502653180,670502653181 --status=PAUSED

# Pause / enable AD GROUPS by id
node scripts/cli.js --action=update-ad-group-status --customer=1234567890 --ad-group=112447007410 --status=ENABLED

# Pause / enable PMax ASSET GROUPS ("grupy plików") by id — the seasonal switch
node scripts/cli.js --action=update-asset-group-status --customer=1234567890 --asset-group=4455667788 --status=ENABLED

# Flip ONE leaf of a PMax listing-filter tree: excluded <-> included
node scripts/cli.js --action=update-listing-filter --customer=1234567890 --asset-group=4455667788 --product-type="donice ogrodowe" --to=INCLUDED

# Make a PMax asset group EXCLUDE a feed label (the usual "junk" switch).
# Picks the smallest change that works; rebuilds the tree only when it must.
node scripts/cli.js --action=add-label-exclusion --customer=1234567890 --asset-group=4455667788 --label-value="wyklucz"

# Exclude SPECIFIC products from a PMax asset group, without touching the feed
node scripts/cli.js --action=add-item-exclusion --customer=1234567890 --asset-group=4455667788 --item-ids="sku-a,sku-b"

# Remove item-id leaves a product-type node made redundant (the products stay, via the rest of the tree)
node scripts/cli.js --action=remove-item-ids --customer=1234567890 --asset-group=4455667788 --item-ids="sku-a,sku-b"

# Change a daily budget (standard currency, not micros)
node scripts/cli.js --action=update-budget --customer=1234567890 --budget-id=111222333 --amount=150.00

# Add negative keywords — to a campaign (--campaign) OR to one ad group (--ad-group);
# comma-separated; --match-type is mandatory
node scripts/cli.js --action=add-negatives --customer=1234567890 --campaign=987654321 --keywords="darmowy,tani,za darmo" --match-type=EXACT
node scripts/cli.js --action=add-negatives --customer=1234567890 --ad-group=556677889 --keywords="donice drewniane" --match-type=PHRASE
# ...or to a shared negative keyword list (every campaign attached to it inherits the entry;
# the simulation names the list and how many campaigns use it; keyword lists only)
node scripts/cli.js --action=add-negatives --customer=1234567890 --shared-list=7788990011 --keywords="hurtownia" --match-type=PHRASE

# Remove negative keywords (same level, same text AND match type; prints the undo command)
node scripts/cli.js --action=remove-negatives --customer=1234567890 --campaign=987654321 --keywords="donice betonowe" --match-type=EXACT

### `remove-negatives` — the undoable removal

The no-delete policy exists so that **every change can be undone** — not because
removal as such is bad. A negative keyword is the case where removal is
undoable: it is pure configuration (text + match type), has no spend history of
its own, and re-adding the same text with the same match type restores exactly the
previous state. It also has no status field, so it cannot be paused — removal is
the only way to switch it off. Typical need: a negative turned out to block
traffic the client does want.

The carve-out is narrow on purpose: only criteria with `negative = TRUE` and
`type = KEYWORD` on the one campaign or ad group named; text **and** match type must
match (`[donice betonowe]` never takes `"donice betonowe"` with it); never positive
keywords or shared negative lists (`add-negatives --shared-list` adds to them; removal stays in
the panel, because one entry acts on many campaigns at once). A campaign negative and an ad-group negative are
separate — `--campaign` never touches the ad group's list and vice versa. The
simulation is validated by Google (`validate_only`), entries that are not there are listed as `notFound`,
and the result always prints the `add-negatives` command that reverses it.

### `add-item-exclusion` — the same machinery, one product at a time

Excludes named `product_item_id`s straight in the listing tree. The route to use
when a product has to go out of ONE asset group, or when the feed has no label to
hang the decision on. Modes mirror the label action (`noop` / `apply` / `rebuild`),
where `apply` both flips ids that are present-and-included and adds ids that are
missing, in one mutate.

Two things decide whether this is the right tool:

- **The tree grows by one node per VARIANT**, and it is maintained per asset group.
  Cutting the same products across a whole account is far cheaper through the feed
  label: one node per group instead of one per variant per group.
- **Item ids go to the API lower-cased.** Google Ads stores and reports them that
  way even where the feed spells them differently, so sending the feed's spelling
  would add a second node next to the existing one on every re-run.

**A rebuild here is often impossible, and the action says so before sending.**
Performance Max forbids the same dimension appearing twice on one path from root
to leaf (`SAME_DIMENSION_TYPE_BETWEEN_ANCESTORS`). A rebuild puts
`product_item_id` above the whole present tree, so it is refused outright when the
tree already splits on item id somewhere below. The same guard now protects
`add-label-exclusion`: without it both actions built a plan that Google rejected
with one unreadable error per operation.

**`--under` is the way around that refusal.** It points the action at one node
(a numeric filter id, or a product type name) and works below it instead of at
the root; the refusal message lists the item-id splits the group already has, with
their ids. Two shapes are accepted:

- a subdivision whose children split on item id → `apply` there: the ids are
  flipped or added next to the existing siblings, nothing else is touched;
- an included leaf (a product type, or a "everything else" catch-all) → `subdivide`:
  the leaf becomes a split by item id with the ids excluded and its own "everything
  else" still included — one removal, the rest of the tree untouched.

```bash
# the item-id split sits under product type "beds" — add to it, no rebuild
node scripts/cli.js --action=add-item-exclusion --customer=1234567890 --asset-group=4455667788 \
  --under="beds" --item-ids="sku-a,sku-b"
```

`sync-listing-types` takes the same `--under` (or an `under` CSV column) when the
tree holds product types on more than one level: without it the action refuses and
names the candidate subdivisions, because the same type means something different
in each branch. With it, a missing type is added as a new leaf of that subdivision.

### `remove-item-ids` — clearing an id list that a product type replaced

An asset group built product by product (one included leaf per item id) keeps that
list long after a product-type node started catching the same products. The list
then only costs: every new product has to be added by hand, and a product the shop
recategorises silently stays in. `remove-item-ids` removes the listed item-id leaves
— included or excluded — and nothing else.

Removing a leaf does not switch the product off. It falls through to the "everything
else" sibling of that leaf and from there the rest of the tree decides. The dry-run
says where each product lands (`skutki`), so you see before committing whether it
keeps serving through the product type or drops out. Removing an EXCLUDED leaf lets
the product back in the same way — check that its product type is already fixed in
the feed, or it returns to the group.

Refused, with nothing changed: an id that is a subdivision (a branch hangs below it),
an id present in more than one branch without `--under=<id>`, a split that would be
left with only its "everything else" child (collapse it in the UI), and a group that
would include nothing afterwards. Snapshot before the commit (`--snapshot=`), dry-run
validated by Google.

### `add-label-exclusion` — the one action that removes criteria

A product feed marks junk with a label (`custom_label_0 = wyklucz` is the common
shape) and every asset group is supposed to exclude it. An asset group that is
missing that node quietly serves everything the rest of the account already cut,
and it shows up months later in the spend, not in any alert.

The exclusion belongs on the FIRST split: there one node covers every branch and
the rest of the tree stays as it was. A label node deeper down protects only its
own branch, so it never counts as "already excluded". The action picks the
smallest change that gets the label onto the root and says which one it picked:

| mode | what happens |
|---|---|
| `noop` | the root splits on this label and the value is excluded — nothing is sent |
| `flip` | the root splits on this label and the value is included: that leaf (or branch) becomes one excluded leaf |
| `add` | the root already splits on this label: one new sibling leaf, nothing existing is touched |
| `rebuild` | the root splits on something else — see below |

Deeper splits on the same label are folded away during a rebuild: under the new
root they have nothing left to exclude, and Google forbids the same dimension twice
on one path. The parent of such a split takes over what its "everything else"
branch did. Only a deeper split that also carries OTHER values of the label is
refused, because folding it would delete that targeting.

The rebuilt tree is also simplified: a branch that does exactly what its
"everything else" sibling does (same type, same subtree) is dropped, because it
distinguishes nothing. Targeting stays the same, the tree gets as small as it can.

**Why `rebuild` removes criteria, when the connector otherwise never does.**
A subdivision splits on exactly ONE dimension, so a label that has to become the
first split forces the present tree down under its "everything else" branch — and
a criterion cannot be re-parented, only recreated. That is allowed here because a
PMax listing tree is pure targeting configuration: spend history lives on the
campaign and the products, the whole tree is snapshotted to JSON before anything
is sent, and re-running the same shape puts it back. What the rebuilt nodes do
lose is their own per-node statistics, which the result states explicitly.

Everything is one atomic mutate — temporary ids only resolve inside a single
request, and a half-rebuilt group would serve nothing. Removals go deepest-first,
creations root-first, and the simulation is validated by Google (`validate_only`)
before you ever pass `--commit`. A tree whose read looks incomplete (a node
hanging off a parent that is not in the result) stops the rebuild instead of
silently dropping that branch.

# Add account-level placement exclusions (display/PMax spam domains)
node scripts/cli.js --action=add-negative-placements --customer=1234567890 --domains="spam.example,clickfarm.example"

# Add account-level YouTube CHANNEL exclusions (Demand Gen / Video / PMax)
# Accepts channel ids or full channel URLs. Account level covers every campaign,
# including PMax — campaign-level channel exclusions leave paused campaigns
# "protected" while the spending ones stay uncovered.
node scripts/cli.js --action=add-negative-youtube-channels --customer=1234567890 --channels="UCaaaaaaaaaaaaaaaaaaaaaa,UCbbbbbbbbbbbbbbbbbbbbbb"

# Add account-level MOBILE APP exclusions — single apps by app id ("2-" Google Play,
# "1-" App Store; the "mobileapp::" prefix from placement reports and store URLs work too).
# The "All Apps" category (69500) cannot be added at account level — Google rejects it
# (INVALID_MOBILE_APP_CATEGORY); an app that slips past the excluded categories goes here.
node scripts/cli.js --action=add-negative-mobile-apps --customer=1234567890 --apps="2-com.example.app"

# Add / remove URLs in a custom audience (custom segment), e.g. a competitor list
# used as a PMax audience signal. Rewrites the full member list; keywords stay.
node scripts/cli.js --action=update-custom-audience --customer=1234567890 --audience=555666777 --add-urls="konkurent.example/drzwi-zewnetrzne" --remove-urls="tani-sklep.example"

# Create a custom segment, then add it to a PMax asset group's audience signal
# (the asset group must already have an audience signal; the rest of it stays).
node scripts/cli.js --action=create-custom-audience --customer=1234567890 --name="Konkurencja - okucia" --urls="konkurent.example/klamki,inny.example/pochwyty"
# URLs with a comma in the path (e.g. "/pochwyty,c18.html") → --urls-file / --add-urls-file, one URL per line
node scripts/cli.js --action=add-asset-group-audience --customer=1234567890 --asset-group=4455667788 --custom-audience=555666777
# Remarketing lists go into the same signal (--user-list, comma-separated IDs; combinable with --custom-audience)
node scripts/cli.js --action=add-asset-group-audience --customer=1234567890 --asset-group=4455667788 --user-list=111222333,444555666

# Swap remarketing lists in a Demand Gen ad group's audience (age/gender/exclusions stay;
# lists the account can no longer read can still be removed; a shared audience is refused).
# --all-ages drops the age limit of that audience. --name renames the audience — keep the name
# true to the lists after a swap; it also works on its own, without list changes.
node scripts/cli.js --action=update-ad-group-audience --customer=1234567890 --ad-group=4455667788 --add-user-list=111222333 --remove-user-list=444555666 --all-ages
node scripts/cli.js --action=update-ad-group-audience --customer=1234567890 --ad-group=4455667788 --name="Oglądający produkt 30 dni"

# Add target languages (codes or IDs). A campaign targeting ALL languages is skipped —
# adding a language would narrow it.
node scripts/cli.js --action=add-languages --customer=1234567890 --campaign=987654321,987654322 --languages=ru,uk

# Replace a campaign's ad schedule (Search, PMax, Display…). The new schedule replaces the old
# one as a whole: old entries are removed and new ones created in one request — Google refuses
# hours that overlap the existing ones ("Czasy nie mogą się pokrywać"), so adding entries next
# to the old ones fails. Entries may exist even when the UI shows none — the simulation lists
# them. Days in English or Polish (pn..nd), minutes 00/15/30/45, "24:00" closes the day.
# "always" removes the schedule. Bid modifiers of the old entries are lost (plan[].lostBidModifiers).
node scripts/cli.js --action=set-ad-schedule --customer=1234567890 --campaign=987654321 --schedule="MON-FRI 00:00-24:00"
node scripts/cli.js --action=set-ad-schedule --customer=1234567890 --campaign=987654321 --schedule="pn-pt 7:00-19:00; sb 9:00-14:00"

# Switch off what Google generates on its own in a campaign (mostly PMax): Final URL expansion,
# text, image and video generation. Aliases: url-expansion, text, image-extraction,
# image-enhancement, image-design-versions, video-enhancement, video-vertical, video-shorter,
# video-from-assets, landing-page-preview, all (or the full enum name). --on does the reverse.
# The whole merged list is sent, so switches you don't name stay as they are.
# Google refuses text OFF while url-expansion is ON — switch them off together.
# On PMax, switches it does not accept (vertical / shorter videos, videos from other
# assets, landing page preview) are skipped and listed in plan[].notApplicable.
node scripts/cli.js --action=update-asset-automation --customer=1234567890 --campaign=987654321 --off=url-expansion,text,image-extraction

# AI Max in a Search campaign: the campaign switch and, per ad group, search term matching.
# Matching OFF in every keyword ad group keeps AI Max ON in the campaign (ready to take over
# from Dynamic Search Ads) but inactive in practice. Without --ad-group: all ad groups of
# --campaign. DSA ad groups are skipped (plan.notApplicable) — the setting does not apply.
node scripts/cli.js --action=update-ai-max --customer=1234567890 --campaign=987654321 --search-term-matching=off
node scripts/cli.js --action=update-ai-max --customer=1234567890 --campaign=987654321 --ai-max=off

# Temporary offer without editing ads: campaign-level headlines (limit 3 enabled per campaign,
# descriptions 2) — CSV columns: campaign_id,text[,field_type=HEADLINE|DESCRIPTION]
node scripts/cli.js --action=add-campaign-headlines --customer=1234567890 --input=naglowki.csv
# Callouts can end on their own: add-callouts CSV takes optional start_date,end_date (YYYY-MM-DD)

# Change an ad's Final URL — single ad (works for RSA; legacy text ads are immutable)
node scripts/cli.js --action=update-ad-url --customer=1234567890 --ad=670502653180 --url="https://example.pl/kategoria/" --domain=example.pl

# Change a keyword's Final URL override — single keyword (--criterion=adGroupId~criterionId)
node scripts/cli.js --action=update-keyword-url --customer=1234567890 --criterion=112447007410~495997481489 --url="https://example.pl/kategoria/" --domain=example.pl

# Bulk Final URL swap (ads or keywords) from a CSV map — columns: id,final_url[,label]
#   id = bare ad ID (ads) or adGroupId~criterionId (keywords), or a full resource_name
node scripts/cli.js --action=update-ad-url --customer=1234567890 --input=urls.csv --domain=example.pl

# Repoint a sitelink's Final URL (data-preserving: clone asset + relink + pause old link)
#   --sitelink is the FULL link resource name; batch via --input (col: link_resource_name,final_url)
node scripts/cli.js --action=update-sitelink-url --customer=1234567890 --sitelink="customers/1234567890/campaignAssets/111~222~SITELINK" --url="https://example.pl/kategoria/" --domain=example.pl
```

**Final URL updates (`update-ad-url`, `update-keyword-url`).** Built for site
migrations / domain restructures where many ads or keyword-level Final URLs point
at old (redirecting) paths. Both take either a single item (`--ad` / `--criterion`
+ `--url`) or a batch `--input=map.csv`. Guardrails: every URL is validated as a
well-formed http(s) URL and — with `--domain=<host>` — must stay on that host
(off-domain or malformed URLs block the **whole** batch, nothing half-applies).
`--dry-run` reads the current URLs and returns a per-item `from → to` diff (plus
`found`/`changed` flags) so you can eyeball it before committing.

**Sitelink URL swaps (`update-sitelink-url`).** Sitelink assets are (largely)
immutable, so this can't edit the URL in place — instead it does the
data-preserving swap in ONE atomic `mutateResources`: it **clones** the asset
(same link text + descriptions) with the new Final URL, **links** the clone at the
same level/parent (`ENABLED`), and sets the **old link to `PAUSED`** (kept, not
removed, so its history survives). Input is the FULL link resource name
(`--sitelink=` or CSV column `link_resource_name`) — a bare ID won't do, because
the same asset can be linked at campaign / ad-group / account level. New assets are
de-duplicated by (source asset + new URL): one clone is made even when a sitelink
is linked in many places, then linked N times. Same URL validation + `--domain`
lock as above. Caveat: a separate **mobile** Final URL is NOT carried to the clone
(the dry-run `plan.warning` flags it) — the desktop URL is used for both.

**New sitelink sets (`add-sitelinks`, `pause-sitelinks`).** `add-sitelinks` builds
a fresh sitelink set from `--input=map.csv` (cols `level`=customer|campaign,
`campaign_id`, `link_text`, `description1`, `description2`, `final_url`): creates the
assets and links them at account or campaign level in one atomic call. It is
**idempotent on the link's full content** — it reads the sitelinks that already
exist (`ENABLED` or `PAUSED`) and skips any with the same parent, text, URL **and
both descriptions**, so re-running the same CSV adds nothing (the dry-run reports
`skipped` vs `linksToAdd`). The descriptions are part of that key on purpose: a
sitelink asset is immutable, so correcting one means adding the fixed link and
pausing the old one — and a key of parent + text + URL alone skipped the fix as a
duplicate, which left a disapproved sitelink impossible to replace. Texts are
checked against Google's limits (`link_text` 25, descriptions 35, descriptions as
a pair) and against the ad-text policies below.
`pause-sitelinks` retires links (status `PAUSED`, kept not removed) — the data-
preserving way to swap a whole set: `add-sitelinks` the new one, `pause-sitelinks`
the old resource names.

**Trial campaigns block `update-status` / `update-budget`.** Google rejects status,
budget and date changes on DRAFT and EXPERIMENT campaigns
(`CANNOT_MODIFY_FOR_TRIAL_CAMPAIGN`). `update-status` reads `campaign.experiment_type`
up front and refuses in the **dry-run**, so you find out before the commit rather
than after. Such a campaign can only be retired in the UI (Kampanie → Eksperymenty);
an old finished experiment can sit `ENABLED` with zero traffic for years.

**Status changes below campaign level (`update-ad-status`, `update-ad-group-status`,
`update-keyword-status`).**
`update-status` only moves campaigns; these two move ads and ad groups. Both take a
single id, a comma-separated list, or `--input=map.csv` (`ad_id,status` /
`ad_group_id,status`) — a per-row `status` column overrides `--status`. Both read the
current state first, so `--dry-run` returns a real `from → to` diff with a `changed`
flag, and rows already in the target status are reported as `unchanged` instead of
being rewritten. All-or-nothing: an id that can't be resolved (typo, or REMOVED)
refuses the whole batch. `REMOVED` is rejected by the no-delete policy, same as
everywhere else.

`update-keyword-status` takes `adGroupId~criterionId` (the same composite key as
`update-keyword-url`) — a bare criterion id is refused, because criterion ids are
only unique within an ad group. Note that pausing one variant of a same-meaning pair
(broad `netia internet` while broad `internet netia` stays on) usually just moves the
traffic to the sibling; check for reversed-word-order twins before concluding you
stopped the spend.

Three jobs these exist for:
- **Freeing an RSA slot.** Google caps an ad group at **3 ENABLED responsive search
  ads**; a 4th makes `add-ads` fail with `ENABLED_RESPONSIVE_SEARCH_CREATIVES_PER_AD_GROUP`,
  and since the batch is atomic it takes every other ad in the same file down with it.
  Pause an old creative first, then `add-ads`.
- **Reviving a paused ad group.** `create-ad-groups` is idempotent and *skips* a group
  whose name already exists (matching is case-insensitive — `Orange` finds `ORANGE`),
  so it can never bring one back. `update-ad-group-status` is how you do that.

**Performance Max: asset groups and listing filters
(`update-asset-group-status`, `update-listing-filter`).**
A PMax account is steered by two things the actions above cannot reach: which asset
groups ("grupy plików") are running, and which product types each one's filter tree
lets in. Both are seasonal knobs — a group built around a product type that only
sells for part of the year gets paused out of season and enabled back into it.

`update-asset-group-status` is the plain one: same shape as `update-ad-group-status`
(single id, list, or `--input=map.csv` with `asset_group_id,status`), same
`from → to` dry-run, same no-delete policy. One thing to understand before you use
it: **pausing an asset group does not stop its products.** They keep serving from any
other group whose filter still matches them, usually the catch-all "all products"
group. Pausing narrows which creative and signals a product runs with; it does not
take the product out of the campaign. To do that you exclude it in the filter tree.

`update-listing-filter` flips ONE leaf between included and excluded:

```bash
node scripts/cli.js --action=update-listing-filter --customer=1234567890 \
  --asset-group=4455667788 --product-type="donice ogrodowe" --to=INCLUDED
```

Pick the node with `--product-type="..."` (matched case-insensitively against
`product_type` leaves) or, when that is ambiguous, `--filter-id=<id>`. A type that
appears twice in one tree is **refused**, with both candidate ids named — flipping
the wrong copy is a silent mistake that only surfaces in next month's spend.

Why this action exists at all, and why it is the one place the connector deletes
something: `type` (UNIT_INCLUDED / UNIT_EXCLUDED) is **IMMUTABLE** in the Google Ads
API — only `case_value` can be updated — so there is no edit that turns an exclusion
into an inclusion. The only route is to remove the leaf and create its opposite,
which is exactly what the Google Ads UI does under the hood. The carve-out from the
no-delete policy is fenced as narrowly as it can be:

- **leaves only** — a `SUBDIVISION` is refused, because removing one cascades to
  every node beneath it;
- **never the root**;
- the replacement keeps the **same parent and the same `case_value`**, so the parent
  stays fully partitioned and the tree's shape is unchanged — one leaf changes sign;
- the asset group must still **include something** afterwards. Excluding the last
  included leaf is refused, and points you at `update-asset-group-status --status=PAUSED`,
  which is the reversible way to say "this group shows nothing".

What the flip genuinely costs: the node gets a **new id**, so its per-node stat
history in the UI restarts from zero. Campaign- and product-level history is
untouched. The dry-run says so in a `warning` field — repeat it to the user rather
than letting them discover it later.

The dry-run here is not a local simulation: it sends the real remove+create to
Google with `validate_only`, and reports the verdict as `googleValidation`. A tree
this easy to break deserves Google's opinion before the commit, not after.

**Creating the campaign itself (`create-campaigns`).** The step that used to
need the UI. Takes `--input=map.csv` (required cols `campaign_name`,
`budget_amount`; optional `budget_name`, `status`, `bidding_strategy`,
`cpc_bid_ceiling`, `target_cpa`, `target_roas`, `enhanced_cpc`, `geo_targets`,
`languages`, `geo_target_type`, `search_partners`, `content_network`,
`eu_political_advertising`, `start_date`, `end_date`) and creates a daily budget
plus a **SEARCH** campaign
with its geo and language criteria in ONE atomic `mutateResources`, wired with
temporary resource names — so a failure cannot leave an orphan budget or a
campaign targeting the whole world.

```bash
node scripts/cli.js --action=create-campaigns --account=zielonyogrod --input=kampanie.csv
#  kampanie.csv: campaign_name,budget_amount,status,bidding_strategy,cpc_bid_ceiling
#                [Search] Ogrod,30,PAUSED,MAXIMIZE_CLICKS,10
```

**Search only, and born paused.** Other channel types are out of scope here on
purpose: everything else this connector builds (SEARCH_STANDARD ad groups,
keywords, RSAs) only makes sense in Search, and under the no-delete policy a
wrong Shopping or PMax campaign can only ever be paused, never taken back. A
feed-only PMax has its own action, `create-pmax` (below). For
the same reason `status` defaults to **PAUSED** — a campaign created ENABLED
starts spending the second the write lands, before anyone has seen a keyword or
an ad in it. `ENABLED` works and the plan warns.

Defaults match a Polish Search account: Poland (`2616`), Polish (`1030`),
`geo_target_type=PRESENCE` (people *in* the area, not merely interested in it),
Google Search only — no search partners, no display. `content_network=true`
produces a warning, because the display network inside a Search campaign quietly
eats the budget at much worse rates.

`excluded_geo_targets` (IDs separated by `|`) adds **negative** location
criteria in the same atomic request — e.g. "Poland minus the big cities":
`geo_targets=2616`, `excluded_geo_targets=1011419|1011367|...`. An ID that is
both targeted and excluded blocks the row.

`bidding_strategy` is one of `MAXIMIZE_CLICKS` (default), `MAXIMIZE_CONVERSIONS`,
`MAXIMIZE_CONVERSION_VALUE`, `MANUAL_CPC`, and each owns exactly one extra knob:
`cpc_bid_ceiling`, `target_cpa`, `target_roas`, `enhanced_cpc` respectively. A
knob paired with the wrong strategy **blocks the batch** rather than riding along
— Google accepts a `target_roas` on a Maximize-clicks campaign and then ignores
it, which is worse than an error because nobody notices.

**`contains_eu_political_advertising` is required by Google** on every new
campaign in the EU (Regulation 2024/900) — leave it out and the whole batch dies
on a bare "required field" error. The connector declares
`DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING` by default and never guesses the
other way: it is a legal statement about the ads, so an account that really runs
political advertising has to say so in the CSV (and the plan warns when it does).

Idempotent on the campaign **name** (case-insensitively, ENABLED or PAUSED), and
the idempotency read blocks the write if it fails: a duplicated campaign cannot
be undone. A budget whose name already exists is **reused, not duplicated** — and
if its amount differs from the CSV, that is reported as a warning and left alone
(changing a live budget is `update-budget`'s job, where the 40% SafetyLimit
lives). The dry run is checked by Google itself (`validate_only`), so
`apiValidated: true` means the whole tree — budget, oneof strategy, criteria on a
temporary campaign — was accepted before you commit.

**Creating a feed-only Performance Max (`create-pmax`).** Typical case: a
product category that should get its own budget (split out of a catch-all
campaign). Takes `--input=map.csv` (required cols `campaign_name`,
`budget_amount`, `merchant_id`, `final_url`; optional `target_roas`,
`product_types`, `product_type_level`, `asset_group_name`, `budget_name`,
`feed_label`, `status`, `geo_targets`, `languages`, `geo_target_type`,
`eu_political_advertising`, `start_date`, `end_date`) and builds budget +
PERFORMANCE_MAX campaign + geo/language criteria + ONE asset group + its product
filter in one atomic request per campaign.

```bash
node scripts/cli.js --action=create-pmax --account=zielonyogrod --input=pmax.csv
#  pmax.csv: campaign_name,budget_amount,merchant_id,final_url,target_roas,product_types,product_type_level
#            [Pmax] Donice,200,111222333,https://zielonyogrod.example,6,donice|osłonki,1
```

- **Product filter.** `product_types` (separated by `|`) at `product_type_level`
  (1–5, default 1): each listed type INCLUDED, "everything else" EXCLUDED — so
  the rest of the feed stays with the campaigns that already own it. No
  `product_types` = the whole feed, and the plan warns about overlap. The
  connector does **not** check whether another campaign already includes the
  same type — and the reverse: if a catch-all campaign *excludes* that type
  (which is why it is being split out), nothing else serves it until this
  campaign is enabled.
- **Feed only, no creative assets.** No headlines, images or logo — the
  campaign serves mainly as Shopping ads; add assets in the UI if wanted.
  `brand_guidelines_enabled` is set to false, because with it on Google expects a
  business name and logo as campaign assets and the campaign would not serve.
- **No automation, no TV.** Every asset automation switch PMax accepts is opted
  out (Final URL expansion, text, image extraction / enhancement / design versions,
  enhanced videos) and the Google TV network is off — a feed-only e-commerce
  campaign should show the products, not copy and creatives Google makes up, nor
  send traffic to pages outside the feed. Turn single switches back on with
  `update-asset-automation --on=…`.
- **Bidding** is always Maximize conversion value; `target_roas` is optional
  (empty = no target).
- Same guarantees as `create-campaigns`: born **PAUSED**, idempotent on the name
  (read must succeed), same-named budget reused and never rewritten, dry run
  validated by Google (`apiValidated`). To launch: `update-status --status=ENABLED`.

Full flow for a new account: `create-campaigns` → `create-ad-groups` →
`add-keywords` → `add-ads` → `add-negatives` → the asset actions.

**Copying a campaign** (e.g. the same campaign for another area) is the same
flow fed from GAQL reads of the source campaign, plus two steps:
`link-assets` re-links the source's existing assets (sitelinks, callouts,
images, logo, business name, campaign headlines) without re-creating them, and
`update-asset-automation` copies the automation switches. Build it PAUSED and
enable it with `update-status` once negatives and ads are in.

```bash
node scripts/cli.js --action=link-assets --account=zielonyogrod --input=komponenty.csv
#  komponenty.csv: level,campaign_id,ad_group_name,asset_id,field_type
#                  campaign,1234567890,,111222333,SITELINK
#                  ad_group,1234567890,Donice,444555666,AD_IMAGE
```

`link-assets` is idempotent per parent + asset + field type (an existing link,
ENABLED or PAUSED, is skipped) and the dry run is validated by Google. Assets
**Google created automatically** (`asset.source = AUTOMATICALLY_CREATED`) are
skipped with a reason: Google refuses advertiser links to them
(`CANNOT_LINK_TO_AUTOMATICALLY_CREATED_ASSET`) and generates its own for the
new campaign anyway.

**Two ad-text policies are blocked locally, in every text-bearing action** —
`add-ads`, `add-demand-gen-ads`, `add-sitelinks`, `add-callouts`,
`add-structured-snippets`, `add-price-assets`:

- **Words in CAPITALS** — "nadmierne użycie wielkich liter". Acronyms up to 4
  letters (PNG, JPG, RODO, HTML) pass, and a Demand Gen `business_name` is exempt,
  because a brand may legitimately be styled in capitals.
- **Phone numbers** (`PHONE_NUMBER_IN_AD_TEXT`) — nine or more digits in one run.
  The number is not banned from the account; it belongs in a **CALL asset**, where
  Google formats it, counts the clicks and can swap it per country. Written into a
  headline, a sitelink description or a callout, it is a disapproval. The digit
  threshold is what keeps real copy out of the net: "120 szt.", "12,49 zł/szt.",
  "od 1 do 50 kg" and "2026-09-07" never reach nine digits in one run.

Both are PROHIBITED topics — hard disapprovals, not warnings. Since these actions
send the file as one atomic batch, a single offending string takes every other ad
or asset down with it, and the API answers with a bare `POLICY_FINDING` that names
neither the topic nor the text: the failure lands *after* the commit and has to be
tracked down with `validate_only`. So the connector refuses it up front and names
the exact word or number.

**Building out a campaign (`create-ad-groups`, `add-keywords`).** The pair that
turns a keyword research file into a live structure. `create-ad-groups` takes
`--input=map.csv` (cols `campaign_id`, `ad_group_name`, optional `status` and
`cpc_bid`) and creates `SEARCH_STANDARD` ad groups in an existing campaign.
`cpc_bid` is the ad group max CPC in account currency — it only matters on
`MANUAL_CPC` campaigns; Smart Bidding ignores it. `add-keywords` takes
`--input=map.csv` (cols `keyword`, `match_type`, optional `final_url`, plus either
`ad_group_id` **or** `campaign_id` + `ad_group_name`) and adds POSITIVE keywords —
note `add-negatives` is a different action for exclusions.

```bash
node scripts/cli.js --action=create-ad-groups --customer=1234567890 --input=groups.csv
node scripts/cli.js --action=add-keywords    --customer=1234567890 --input=keywords.csv
```

Both are **idempotent**: they read what already exists (ad group names in the
campaign / keyword text + match type in the ad group, `ENABLED` or `PAUSED`) and
skip it, so re-running the same CSV adds nothing. Keyword text is checked against
Google's limits (80 chars, 10 words, forbidden characters) and rejects `[brackets]`
or `"quotes"` left in the text — match type belongs in `match_type`, not in the
keyword. No CPC bids are set: the campaigns this targets run Smart Bidding, where
an ad-group bid is ignored.

**Order matters.** Addressing ad groups by name is what lets you write the keyword
file before the groups exist — but it means `add-keywords --dry-run` **fails until
the groups are created** (it refuses the whole batch and lists the unresolved
names). So the flow is: dry-run groups → confirm → create → dry-run keywords →
confirm → add. Keyword *text* validation runs before the group lookup, so that
first failure still tells you whether the keyword file itself is clean.

Two caveats: `parseCsv` reads **commas** (a `;`-separated export from Excel PL will
not parse), and batches over 1000 operations are chunked — atomic within a chunk,
so the result reports `chunks` to make a partial apply visible.

**SafetyLimits (budget).** `update-budget` reads the current budget and **blocks
any change larger than 40%** (up or down), and also blocks the change if it can't
read the current amount to verify the scale. The block is reported in the
`safety` field of the result. `--dry-run` shows the verdict (`safety.safe`,
`safety.pctChange`) without committing. To push a deliberate large change through,
re-run with `--force` — but only after confirming the new amount with the user.

**Promotions (`add-promotion-assets`).** Puts a discount strip ("7 € off orders
over 59 €") under a text ad. Takes `--input=map.csv`; every row needs a
`final_url` — the API rejects a promotion asset without one — plus a
`promotion_target` of at most 25 characters naming what the promotion covers
("Todo el pedido", "Cały asortyment").

```bash
node scripts/cli.js --action=add-promotion-assets --customer=1234567890 --input=promos.csv
#  promos.csv: level,campaign_id,promotion_target,money_amount_off,currency,orders_over_amount,language,final_url
#              campaign,1234567890,Cały asortyment,7,EUR,59,pl,https://zielonyogrod.example/
```

Give **either** `percent_off` **or** `money_amount_off` + `currency`, never both and
never neither. `orders_over_amount` (the minimum order value) rides on the same
currency as the discount and must exceed it. `promotion_code` (max 15 characters)
shows the discount code under the ad; it excludes `orders_over_amount` — the API
takes one of the two. Optional: `discount_modifier=UP_TO`,
`occasion`, and a `start_date`/`end_date` pair — supply both dates or neither;
omitting them runs the promotion until you retire it.

Idempotent on **target + discount + code per level**, deliberately not on the target
alone: one account legitimately runs "Todo el pedido" at different discounts per
market, and keying on the target would silently skip the second one as a duplicate.

Changing a live promotion means, **by default**, adding the replacement and then
retiring the old link with `pause-assets` — in that order, so the ads are never left
without one, and each offer keeps its own statistics. The exception is a shop that
only renamed the code of a running offer: `update-promotion-assets` swaps the code in
place (everywhere the asset is linked), and the old code's statistics carry over under
the new one. Use it only when a separate history is not worth it.

```bash
node scripts/cli.js --action=update-promotion-assets --customer=1234567890 --assets=111,222 --promotion-code=NEWCODE
``` Note this is a Google Ads asset and has
nothing to do with a **Merchant Center promotion**: the asset decorates text ads, the
Merchant one decorates Shopping and free listings. An account that wants the discount
in both places has to set it up in both.

**Call assets (`add-call-assets`).** Puts the business phone number next to the
ad — the only legitimate place for it, since a number in ad text is a
`PHONE_NUMBER_IN_AD_TEXT` disapproval. Level `customer`, `campaign` or `ad_group`.

```bash
node scripts/cli.js --action=add-call-assets --account=zielonyogrod --input=telefon.csv
#  telefon.csv: level,campaign_id,country_code,phone_number,call_conversion_reporting_state,call_conversion_action,schedule
#               customer,,PL,+48 000 000 000,resource,987654321,MON-FRI 09:00-17:00
```

- `schedule` limits the number to office hours: entries split by `;`, each
  `DAYS HH:MM-HH:MM`, days a single day or a range in English or Polish codes
  (`MON-FRI`, `pn-pt`). Minutes only 00/15/30/45 — the API has no others. Empty =
  always. Nobody wants the ad inviting a call to an empty office.
- `call_conversion_reporting_state`: `account` (Google's default — the account-level
  call conversion), `resource` (needs `call_conversion_action` = the conversion ID)
  or `off`. A "calls from ads" conversion is created with `create-conversions`,
  type `AD_CALL` (see Conversions below).
- **Idempotent on country + digits** per level — "+48 000 000 000" and
  "000-000-000" differ in formatting only, but "+48 000…" and "000…" differ in
  digits, so keep one spelling per account.
- **A different number already ENABLED at the same level is not touched** — it is
  listed in `plan.otherEnabledNumbers` with its link. Google rotates between the
  enabled numbers, so a leftover (e.g. a foreign number from an old setup) can show
  instead of the new one. Pause it with `pause-assets --links=<link>` AFTER the new
  number is in, so the ads never run without one.
- Call assets are **immutable**: a new number or schedule means add + pause the old
  link. The simulation is validated by Google (`validate_only`), which is where a
  number that is not dialable in the given country is caught.

### Conversions — deploying conversion tracking

Three actions cover the Google Ads half of a conversion deployment. The tagging
half (GTM) happens elsewhere; what connects the two is a pair of values this skill
hands you: the **conversion ID** (`AW-…`) and the **label**.

```bash
# 1. What the account already measures, and what GTM must send to.
node scripts/cli.js --action=list-conversions --customer=1234567890 --days=30

# 2. Create what's missing (simulation first, then --commit).
node scripts/cli.js --action=create-conversions --customer=1234567890 --input=konwersje.csv
#  konwersje.csv: name,type,category[,primary_for_goal,counting_type,default_value,
#                 currency,always_use_default_value,click_lookback_days,
#                 view_lookback_days,attribution_model,status,call_duration_seconds]
#                 Zakup,WEBPAGE,PURCHASE,true,MANY_PER_CLICK,,PLN,,30

# 3. The exact snippets / values for the GTM tag.
node scripts/cli.js --action=list-conversions --customer=1234567890 --with-snippets

# 4. Once the tag is verified firing: promote it, correct a value, retire an old one.
node scripts/cli.js --action=update-conversions --customer=1234567890 --id=987654321 --primary=true --commit
```

**Read `list-conversions` before touching anything.** Its header answers the
question GTM actually asks — which `AW-…` ID this account sends to. On an account
under an MCC with cross-account conversion tracking the ID belongs to the
**manager**, not the client account, and the header says so ("ID z konta managera").
Putting the child account's own ID in GTM there produces a tag that fires into
nothing. `--days=N` adds the volume in the window plus the date the action **last
fired at all** (lifetime, so an empty window still distinguishes "dead since March"
from "never fired" — the first thing to check after deploying a tag).

**Only tag-based, call and offline types are creatable:** `WEBPAGE`, `WEBSITE_CALL`,
`AD_CALL`, `UPLOAD_CLICKS`, `UPLOAD_CALLS`. GA4 and Firebase conversions appear in
the account by **linking the property**, not through this API — asking for one is
blocked with that explanation rather than creating a dead action. `AD_CALL` counts
calls made straight from a call asset; `call_duration_seconds` (0-10000, Google's
default 60) sets the minimum call length that counts, and is refused on a non-call
type. Point the call asset at it with `call_conversion_reporting_state=resource`.
The dry run is checked by Google (`validate_only`).

**Idempotent by name** (case-insensitively), and stricter than elsewhere: a failed
read of the existing actions **blocks** the write. Two live actions measuring the
same event double-count every conversion and poison Smart Bidding, and the
no-delete policy means the connector cannot take the duplicate back — only hide it.

**Retiring a conversion is `status=HIDDEN`**, never `REMOVED` (the no-delete policy
throws). Hidden stops it counting and keeps the history readable. The **type is
immutable** once created: to change it, create a new action and hide the old one.

**Blocks vs warnings.** Blocks are API-level errors (unknown category, a lookback
window outside 1-90 / 1-30 days, `always_use_default_value` with no value). Warnings
are configurations Google accepts happily and the account regrets later — a purchase
with a flat default value (ROAS becomes fiction), a purchase counted `ONE_PER_CLICK`,
a lead counted `MANY_PER_CLICK`, a purchase left as a secondary action. They ride
along in the dry-run plan; read them to the user before `--commit`.

### Conversion goals — what bidding actually optimises to

A primary action counts towards bidding only if its **goal** (category~origin,
e.g. `SUBMIT_LEAD_FORM~WEBSITE`) is active at the level the campaign uses: the
account goals or the campaign's own copy of them. Two campaigns with the same
primary actions can bid on different things, and `list-conversions` doesn't show it.

```bash
# What each campaign really bids on (level + effective goals).
node scripts/cli.js --action=list-goals --account=zielonyogrod

# Account goals = EXACTLY this list, and every campaign follows the account goals.
node scripts/cli.js --action=update-goals --account=zielonyogrod \
  --account-goals=SUBMIT_LEAD_FORM,CONTACT,QUALIFIED_LEAD --campaigns=all --level=account
```

- `--account-goals` is the **complete** list. Goals not on it stop counting for
  every campaign on account goals. A bare category takes every origin except
  `GOOGLE_HOSTED` (the API refuses to make those biddable); `CONTACT~WEBSITE`
  pins one origin.
- `--campaigns=all|ID,ID --level=account|campaign` switches the goal level.
  Experiment trial campaigns are skipped.
- The dry run lists every campaign's goals **before → after** and is validated by
  Google. It blocks when a campaign on conversion-based bidding would be left with
  no goal, and warns for each live Smart Bidding campaign whose goals change
  (the strategy recalibrates).
- After `--commit` the goals are read back, and a change the API accepted but did
  not apply is reported as `notApplied`.

### Demand Gen — five steps, in order

Demand Gen needs more pieces than a Search ad group, so it is split into five
idempotent actions instead of one. Run them in order; each is safe to re-run,
which is how you recover from a batch that died half-way.

```bash
# 1. Film → asset on the account. Accepts a bare ID or any YouTube URL form.
node scripts/cli.js --action=add-youtube-assets --account=zielonyogrod --input=film.csv
#    film.csv:  video,name
#               https://www.youtube.com/shorts/AbCdEfGhIjK,Ogrod wiosna

# 2. Ad group in an existing Demand Gen campaign.
node scripts/cli.js --action=create-demand-gen-ad-groups --account=zielonyogrod --input=grupy.csv
#    grupy.csv: campaign_id,ad_group_name,status,channel_strategy
#               1234567890,Taras - zestaw,PAUSED,ALL_CHANNELS

# 3. Clone targeting from a sibling group. Read `notCopied` in the result.
node scripts/cli.js --action=copy-ad-group-targeting --account=zielonyogrod --input=target.csv
#    target.csv: source_ad_group_id,target_ad_group_id

# 4. The video responsive ad itself.
node scripts/cli.js --action=add-demand-gen-ads --account=zielonyogrod --input=reklamy.csv --domain=zielonyogrod.example

# 4b. The PRODUCT ad — this is what makes the campaign dynamic.
node scripts/cli.js --action=add-demand-gen-product-ads --account=zielonyogrod --input=produktowe.csv --domain=zielonyogrod.example
#    produktowe.csv: ad_group_id,final_url,headline,description,logo_asset_id,business_name,cta
#                    111222333,https://zielonyogrod.example,Konewki i grabie od producenta,Solidne narzedzia do ogrodu. Sprawdz oferte.,987654321,Zielony Ogrod,SHOP_NOW

# 5. Product feed, restricted to chosen products.
node scripts/cli.js --action=add-listing-groups --account=zielonyogrod --input=produkty.csv
#    produkty.csv: ad_group_id,product_item_ids
#                  111222333,1001|1002|1003
```

**Channels are a protobuf oneof.** Set `channel_strategy`
(`ALL_CHANNELS` or `ALL_OWNED_AND_OPERATED_CHANNELS`) **or** `channels`
(`youtube_shorts`, `youtube_in_feed`, `youtube_in_stream`, `discover`, `gmail`,
`display`) — never both; the connector blocks the batch if you do. Leave both
empty and the group inherits the campaign default.

**Changing channels of an existing group** is `update-demand-gen-channels` — the
create action skips a group that already exists, so it never touches channels.

```bash
node scripts/cli.js --action=update-demand-gen-channels --account=zielonyogrod \
  --ad-group=111222333,111222444 --channels="youtube_in_stream|youtube_in_feed"
```

The channel list is the **complete** new set: every channel not on it is
switched off (the update sends all six as true/false). The dry run shows each
group's channels **before → after** and is validated by Google; groups that
already match are skipped. `--channel-strategy=ALL_CHANNELS` instead of
`--channels` switches the group to a strategy. Batch form: `--input=mapa.csv`
with `ad_group_id,channel_strategy|channels`.

**`ad_group.type` is deliberately not set.** `AdGroupType` has no Demand Gen
member — the campaign's channel type defines the group. The connector refuses a
campaign that is not Demand Gen, because that mistake can only be undone by hand.

**Assets are never deduplicated by Google.** Asking twice for the same video
yields two assets for one film, and assets cannot be deleted — which is why
`add-youtube-assets` reads the account first and skips what is already there, and
why `add-demand-gen-ads` resolves the video by ID and refuses to create one.

**The CTA is an asset, not an inline enum.** `add-demand-gen-ads` reuses an
existing call-to-action asset when there is one and creates it only when missing.
Allowed names: `LEARN_MORE`, `SHOP_NOW`, `BUY_NOW`, `ORDER_NOW`, `SIGN_UP`,
`BOOK_NOW`, `GET_QUOTE`, `CONTACT_US`, `SUBSCRIBE`, `DOWNLOAD`, `DONATE_NOW`,
`PLAY_NOW`, `SEE_MORE`, `START_NOW`, `VISIT_SITE`, `WATCH_NOW`, `APPLY_NOW`.

**A multi-asset ad is not dynamic; a product ad is.** `add-demand-gen-ads`
creates the video/multi-asset kind, which shows the same creative to everyone in
the audience. `add-demand-gen-product-ads` creates the kind that renders items
from the ad group's listing tree — the difference between "remarketing" and
"dynamic remarketing". Both types can sit in one ad group.

A product ad carries exactly **one** headline and **one** description (the video
ad takes lists of up to five), and its CTA field is singular — `call_to_action`,
not `call_to_actions`. Same character limits apply, plus 15 characters for each
optional breadcrumb. The action refuses an ad group that has no listing tree
yet, because a product ad with no feed has nothing to render — run
`add-listing-groups` first, then come back to it.

**The product tree always carries an excluded "everything else" node.** Without
it the whole catalogue would run alongside the ad. `add-listing-groups` builds
root + one node per product + that exclusion, in a single request per ad group
(temporary resource names only resolve inside one mutate). It **refuses an ad
group that already has a feed** — changing one means removing criteria, and this
connector does not delete. Do that in the UI.

**The simulation is checked by Google, not just locally.** All five structural
actions (`create-demand-gen-ad-groups`, `copy-ad-group-targeting`,
`add-demand-gen-ads`, `add-demand-gen-product-ads`, `add-listing-groups`)
re-send their batch with
`validate_only`, so a dry run reports `apiValidated: true` only when Google
itself accepted the structure. If it did not, `apiError` carries the reason and
nothing was written. This is not decoration: it is what caught `ad.name` being
REQUIRED for Demand Gen ads and the audience-grouped restriction above.

A dry run of `add-demand-gen-ads` never creates assets, so a CTA that has no
asset yet is validated *without* the button and listed in `ctaToCreate`; the
`--commit` run creates it.

**`copy-ad-group-targeting` depends on which targeting mode the group uses.**
Read the result's `audienceGrouped` flag and `notCopied` list before assuming
anything moved.

* **Audience grouped** (`use_audience_grouped = true`, the modern Demand Gen
  shape): the entire targeting — **demographics included** — lives inside one
  account-level Audience resource, and the ad group just points at it. Google
  rejects every other criterion in that mode, so the action copies **only** that
  single `audience` reference and lists the rest as `notCopied`. Loose criteria
  do still *read* out of such a group over GAQL; they are leftovers from before
  the switch and cannot be re-created. Only one audience is allowed per ad group,
  so a target that already has one is left alone.
* **Not grouped**: age, gender, income, parental status, interests,
  custom/combined audiences and user lists are rebuilt individually.

In both modes, criteria whose value reads back as `UNKNOWN`/`UNSPECIFIED` are
skipped — Google rejects them on create, and passing one through would fail the
whole batch.

A silently half-copied audience spends money in places nobody chose, which is why
this action reports what it left behind instead of quietly succeeding.

## Hard rules for the agent

1. **NEVER delete / remove Google Ads resources — in any form.** The connector does
   not delete campaigns, ad groups, keywords, or anything else, and you must not
   work around this by writing ad-hoc code against `google-ads-api` (e.g.
   `.remove()`, status `REMOVED`, or a `mutateResources` delete op). If the user
   asks to delete something, **show this warning and stop**: removal in Google Ads
   is permanent and irreversible — instead pause it (`--status=PAUSED`), or, if a
   true deletion is really needed, do it by hand in the Google Ads UI. Pausing is
   reversible; deleting is not. The rule protects undoability, so the connector's
   two removals are the undoable ones: `remove-negatives` (campaign or ad-group
   negative keywords) and the listing-tree rebuild in `add-label-exclusion` /
   `add-item-exclusion` — each explained in its own section above.
2. **Safety first.** Never pass `--commit` without first showing the simulated
   result and getting explicit user confirmation. The CLI makes simulation the
   default so a slip can't write, but `--commit` is yours to type deliberately —
   never as a reflex, and never on the same turn the user first sees the plan.
3. **Standard currency, never micros.** Budgets and costs are always in standard
   units (e.g. `150.00`). The connector converts to/from micros internally — do not
   ask the user for, or print, micro-amounts.
4. **MCC integrity.** For agency accounts, `GADS_LOGIN_CUSTOMER_ID` (the MCC) must
   be set so child-account queries don't fail with `PERMISSION_DENIED`. The target
   child account is passed via `--customer`.
5. **Confirm the account.** Before any mutation, confirm with the user which
   `--customer` (10-digit ID) is being changed. Run `list-accounts` if unsure.
6. **Customer IDs** are 10 digits; dashes are stripped automatically.

## GAQL cookbook

`references/*.gaql` holds ready-to-run queries for common review tasks (daily/
weekly/monthly account KPIs, campaign overview, search terms, MCC child accounts,
label lookup). When the user asks for one of these, read the matching file and run
it via `raw-query` rather than writing GAQL from scratch:

```bash
node scripts/cli.js --action=raw-query --customer=1234567890 --query="$(cat references/campaigns-overview.gaql)" --json
```

See `references/README.md` for the full list. Before writing any GAQL by hand,
check `references/gaql-best-practices.md` (rules + lessons-learned to avoid errors).

## Other interfaces (optional)

- **MCP server** — exposes the same actions as Claude Code tools (`gads_*`).
  Start manually with `node scripts/mcp-server.js`, or register persistently in `~/.claude.json`
  (see `README.md` → *MCP server*).
- **Programmatic** — `import { getCampaigns } from './scripts/queries.js'` etc.

See `README.md` for full setup, troubleshooting, and the GAQL field reference.
