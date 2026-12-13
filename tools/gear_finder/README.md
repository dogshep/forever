# Fury gear finder

Finds the best fury warrior gear the sim knows of, under your own filters. Built on
[WoWSims Forever](https://github.com/wowsims/forever), whose sim and item data do the work.

## Start it

You need Node 24 or newer. From the repo root:

```sh
cd tools/gear_finder
npm install
node gear_finder.js
```

The page opens at <http://127.0.0.1:3350>. Only your own computer can reach it.

The first search builds the sim engine from this checkout, which takes a minute or two. That needs Go 1.27, `protoc` and
`protoc-gen-go`, either on your PATH or in `tools/gear_finder/.engine`. A failed build falls back to the official exe in
`.engine/official/<version>`, if there is one.

## Use it

1. Turn off the sources you don't want. Each kind opens to single raids, dungeons, bosses, zones or professions.
2. Ban, lock or own items. A banned item is never used, a locked one always is, and an owned one is allowed whatever its source.
3. Press **Find the best gear**.
4. Ban something from the result and search again. Later searches start from the last winner.

The result lists each slot's item, enchant and source, the next best items with the damage they lose, and the sets that tie.
**Copy for the sim site** gives the text for the site's Import > JSON.

### Rules the filters follow

- An item stays while at least one of its sources is on.
- PvP gear counts as PvP even when a vendor sells it. Gear for a battleground's reputation counts as that battleground.
- Other reputation gear counts as reputation only, so **Vendors** doesn't bring it back. **Reputation** opens to each faction.
- World bosses, raid reputations and quests for raid drops count as raids. Quests inside a battleground count as that battleground.
- An item with no known source is off until you turn **Unknown source** on, own it, or look it up on Wowhead.
- The lookup runs only when you press its button. It sends item ids and nothing else, and keeps the answers in `.engine/wowhead.json`.
- A ban covers one version of an item. **Ban every version** covers all items with that name.

### Command line

```sh
node gear_finder.js --run default
node gear_finder.js --run "my filters" --thorough
node gear_finder.js --help
```

`--run` takes a filter set saved on the page. Saved sets are in `profiles/`, and the last result is in `out/last.json`.

### Where the fight is

Some items give more in certain places, such as forests. The sim sets its fight in Hyjal Summit, which is forest and
mountains. Pick another raid or dungeon under **Limits**. An item that gains from the place is marked.

### Your own character

The default is the sim's raid-buffed Orc with its preset talents and rotation for each weapon style. To use your own, open
the sim site, choose Export > CLI, and paste the text under **Character**.

### Newer sim versions

**Update sim** downloads the newest official sim with its item data into `.engine`, checks its checksum, and leaves the
checkout alone. The official sim is slower than the engine built here. Merge the newest `wowsims/forever` into this
checkout to have both.

## How it searches

Each weapon style is searched on its own:

1. **Measure.** It sims what each stat is worth, with a curve for hit and for expertise. It then sims every item with an
   effect in its slot, every set bonus in reach, and the strongest trinket and weapon pairs.
2. **Combine.** It builds the best legal sets from those values. They count hit caps, set bonuses, unique items and items of
   which one can be worn.
3. **Sim.** It sims those sets. The winner becomes the base, and measuring starts again around it until the winner stays.
4. **Check.** It tries every promising change of one slot, then of two slots at once. A change that wins on fresh dice
   restarts the check.
5. **Compare.** It sims the winner and its ties on new dice, so a lucky set is found out.

Every set rolls the same dice in the same fight, so the difference between two sets shows in far fewer fights than their
damage does. `bench/dice.js` measures how many.

### What "best" means here

No sim can try every set, as there are about 10^30. The result is the best set found, and these are its limits:

- Quick finds differences of about 0.2% of your damage, in about 6 minutes for both styles on a 16-thread PC. Thorough
  finds about 0.1%, in about 35 minutes. It also searches from three starting points.
- Items that do the same damage are shown as one, with the others listed as **Same damage**.
- Some effects are not in the sim, and some proc rates are estimates. The result marks those items.
- The search tells the sim to use on-use items its own rotation leaves out, and marks them.
- Raid buffs and the fight are the sim's defaults unless you import a character or pick another place.

## For developers

| Path                  | Holds                                                                     |
| --------------------- | ------------------------------------------------------------------------- |
| `lib/data.js`         | Items, random suffixes, enchants, and the item database each request carries |
| `lib/sources.js`      | Where items come from, and the Wowhead lookup                             |
| `lib/filters.js`      | Profiles, and which items they allow                                      |
| `lib/rules.js`        | What can be worn together                                                 |
| `lib/pool.js`         | The items and enchants for each slot                                      |
| `lib/engine.js`       | Builds, starts and talks to the sim                                       |
| `lib/meter.js`        | Runs sets on matched dice and races them                                  |
| `lib/model.js`        | What each item, enchant, set bonus and pair adds                          |
| `lib/combine.js`      | Builds the best full sets from those values                               |
| `lib/search.js`       | The search                                                                |
| `lib/finder.js`       | What the page and the command line share                                  |
| `lib/server.js`       | Serves the page                                                           |
| `lib/update.js`       | Downloads a newer official sim                                            |
| `cmd/gearfinder`      | The engine: the sim's API without the website, compiled from a fury profile |
| `bench/exhaustive.js` | Compares the search with trying every set of a small pool                 |
| `bench/compare.js`    | Compares the last winners with the sim's presets and other gear files       |
| `bench/same.js`       | Compares two engines iteration by iteration                               |

Run the tests with `npm test`. They need no engine.
