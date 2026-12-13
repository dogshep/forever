// Finds the best gear under a profile's filters. See the README for the method.
'use strict';
const { SLOTS, STATS, MAIN_HAND, OFF_HAND } = require('./data');
const { Filters, normalizeProfile, STYLES } = require('./filters');
const { buildPool, enchantSpecial, RING_2, TRINKET_2 } = require('./pool');
const { illegal, conflict, gearKey, enchantFits } = require('./rules');
const { combine } = require('./combine');
const { Meter, average, difference } = require('./meter');
const { Model, put, OTHER_SLOT } = require('./model');
const { Setup } = require('./setup');
const { capturedFor } = require('./character');
const { Aborted } = require('./engine');

// Iterations and counts of each step. `sets` is how many combined sets are simmed, `climb` and `race` the most
// iterations a set gets on the way and at the end, and `tie` the damage below which two sets are called equal.
const EFFORTS = {
	quick: { start: 125, stats: 2000, items: 1000, keep: 6, plainWeapons: 15, trinketPairs: 10, weaponPairs: 12, setLoss: 60, sets: 200, climb: 2000, race: 4000, rounds: 3, swaps: 150, pairSwaps: 120, starts: 1, final: 10000, tie: 1 },
	thorough: { start: 250, stats: 6000, items: 3000, keep: 10, plainWeapons: 30, trinketPairs: 28, weaponPairs: 40, setLoss: 100, sets: 400, climb: 4000, race: 16000, rounds: 4, swaps: 300, pairSwaps: 400, starts: 3, final: 40000, tie: 0.5 },
};
const SEARCH_SEED = 1;
// The final numbers roll new dice, so a set that won on lucky dice is found out.
const CONFIRM_SEED = 100000001;
const FINAL_SEED = 50000001;
const SWAP_REACH = 15;
// How many items of each slot are listed as its next best.
const NEXT_BEST = 6;

const lesser = (row, best) => !enchantSpecial(row) && STATS.every(({ index }) => (row.stats?.[index] ?? 0) <= (best.stats?.[index] ?? 0));
const unique = gears => [...new Map(gears.map(gear => [gearKey(gear), gear])).values()];
const dps = values => {
	const mean = average(values);
	return { mean, error: Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length / (values.length - 1)) };
};

class StyleSearch {
	constructor({ engine, data, profile, filters, style, effort, character, signal, samples, start, onProgress }) {
		Object.assign(this, { engine, data, profile, style, effort, signal, start, onProgress });
		this.setup = new Setup(style, data, profile, capturedFor(style, character));
		this.pool = buildPool({ data, filters, style });
		this.iterations = 0;
		const onIterations = count => {
			this.iterations += count;
			onProgress({ style, iterations: this.iterations });
		};
		this.newMeter = seed => new Meter({ engine, setup: this.setup, signal, samples, seed, onIterations });
		this.meter = this.newMeter(SEARCH_SEED);
		this.finalMeter = this.newMeter(FINAL_SEED);
	}

	#stage(stage) {
		if (this.signal?.aborted) throw new Aborted();
		this.onProgress({ style: this.style, stage, iterations: this.iterations });
	}

	/** A legal set out of `wanted`, whose pieces the filters left out are replaced by the best guess for their slot. */
	repair(wanted, model) {
		const { pool } = this;
		const gear = SLOTS.map(() => null);
		const allowed = slot => new Set(pool.slots[slot].map(variant => variant.key));
		const free = (variant, slot) => gear.every((piece, index) => index === slot || !piece || !conflict(variant, piece));
		const place = (variant, slot, enchant) => {
			const row = enchant && this.data.enchant(enchant, slot);
			const kept = row && pool.enchants[slot].includes(row) && enchantFits(row, variant.item, slot);
			gear[slot] = kept ? { ...variant, enchant } : model.dressed(variant, slot);
		};
		// Locked slots hold one variant and go first, so nothing else takes a unique item from them.
		const order = [...pool.used].sort((a, b) => Math.min(2, pool.slots[a].length) - Math.min(2, pool.slots[b].length));
		for (const slot of order) {
			const worn = wanted?.[slot];
			if (worn && allowed(slot).has(worn.key) && free(worn, slot)) place(this.data.variant(worn.id, worn.suffix), slot, worn.enchant);
		}
		for (const slot of order) {
			if (gear[slot]) continue;
			const [best] = pool.slots[slot].filter(variant => free(variant, slot)).sort((a, b) => model.guess(b, slot) - model.guess(a, slot));
			if (best) place(best, slot);
		}
		return gear;
	}

	#gearOf(options) {
		const gear = SLOTS.map(() => null);
		for (const { pieces } of options) for (const [slot, piece] of pieces) gear[slot] = piece;
		return gear;
	}

	// The best sets by the model, with the best ones around each strong weapon pair, trinket pair and set bonus. Those
	// get their own sims, so a model that misjudges one of them by a little does not lose it.
	#candidates(model) {
		const groups = model.groups();
		const sets = model.usefulSets();
		const { hitPoints: hit, expertisePoints: expertise } = model;
		const build = (from, options) => combine(from, { hit, expertise, sets, beam: 1000, depth: 3, ...options }).map(found => this.#gearOf(found.options));
		// Many of the best sets differ only in pieces that do the same, so more are built and one of each kind is simmed.
		const strongest = build(groups, { top: this.effort.sets * 8, beam: 12000, depth: 8 });
		const found = this.#kinds(model, strongest).slice(0, this.effort.sets);
		const each = Math.max(2, Math.round(this.effort.sets / 80));
		for (const slot of [MAIN_HAND, 12]) {
			const at = groups.findIndex(options => options[0].pieces[0][0] === slot);
			const strong = [...groups[at]].sort((a, b) => b.value - a.value).slice(0, each * 4);
			for (const option of strong) found.push(...build(groups.with(at, [option]), { top: each }));
		}
		for (const [id, set] of Object.entries(sets)) {
			for (const { count } of set.bonuses.filter(bonus => bonus.measured)) {
				const forced = { name: set.name, bonuses: [...set.bonuses, { count, value: 1e6, hit: 0, expertise: 0 }] };
				const worn = build(groups, { sets: { ...sets, [id]: forced }, top: each });
				found.push(...worn.filter(gear => gear.filter(piece => String(piece?.item.setId) === id).length >= count));
			}
		}
		return this.#kinds(model, found);
	}

	// The first legal set of each kind that the model cannot tell apart.
	#kinds(model, gears) {
		const kinds = new Map();
		for (const gear of gears) {
			const kind = model.likeness(gear);
			if (!kinds.has(kind) && !illegal(gear, this.style)) kinds.set(kind, gear);
		}
		return [...kinds.values()];
	}

	#race(gears, base, max = this.effort.climb) {
		const { start, tie } = this.effort;
		return this.meter.race(
			unique([base, ...gears]).map(gear => ({ gear })),
			{ start, max, tie, halve: true },
		);
	}

	// Measures around the best set and builds sets from the values, until the best set stays the same.
	async #climb(model, start) {
		let base = start;
		for (let round = 1; round <= this.effort.rounds; round++) {
			await model.measure(base);
			this.#stage('Combining items into full sets');
			const candidates = this.#candidates(model);
			this.#stage(`Simming the ${candidates.length} best sets (round ${round})`);
			const [best] = await this.#race(candidates, base);
			const { mean } = await this.meter.gain(best.gear, base, best.n);
			if (gearKey(best.gear) === gearKey(base) || mean < this.effort.tie) return base;
			base = best.gear;
		}
		return base;
	}

	// The sets one change away from `base`: another item in a slot, or another enchant on the item worn.
	#swaps(model, base) {
		const { pool } = this;
		const swaps = [];
		for (const slot of pool.used) {
			const here = [];
			for (const variant of pool.slots[slot]) {
				if (!model.knows(variant, slot)) continue;
				const gear = put(base, slot, model.dressed(variant, slot));
				if (variant.key === base[slot]?.key || illegal(gear, this.style)) continue;
				here.push({ slot, gear, piece: gear[slot], predicted: model.predict(gear) - model.predict(base) });
			}
			here.sort((a, b) => b.predicted - a.predicted);
			here.forEach((swap, rank) => (swap.shown = rank < NEXT_BEST));
			swaps.push(...here.filter(swap => swap.shown || swap.predicted > -SWAP_REACH));
			if (!base[slot]) continue;
			// An enchant that adds no damage, or is a lesser version of the best one, tells nothing.
			const [best] = model.enchantsFor(base[slot], slot);
			const enchants = model.enchantsFor(base[slot], slot).filter(({ row, value }) => value > 0 && (row === best.row || !lesser(row, best.row)));
			for (const { row, value } of enchants) {
				const gear = put(base, slot, { ...base[slot], enchant: row.effectId });
				if (row.effectId !== base[slot].enchant && value > best.value - SWAP_REACH / 2) swaps.push({ slot, gear, enchantOnly: true, piece: gear[slot], predicted: value - best.value });
			}
		}
		// The best few of every slot stay, as the result lists them.
		swaps.sort((a, b) => b.predicted - a.predicted);
		return swaps.filter((swap, rank) => rank < this.effort.swaps || swap.shown);
	}

	// Tries every change of one slot, then changes of two slots at once, and starts over from any that wins. After
	// enough passes what wins is within the noise, and the verdict on new dice settles it.
	async #polish(model, start) {
		let base = start;
		for (let pass = 0; ; pass++) {
			const more = pass < 10;
			const swaps = this.#swaps(model, base);
			this.#stage(`Trying ${swaps.length} single swaps`);
			const singles = await this.#raceSwaps(swaps, base);
			const better = more && (await this.#confirm(singles, base, pass));
			if (better) {
				base = better.gear;
				continue;
			}
			const near = singles.filter(swap => swap.gain > -SWAP_REACH);
			const doubles = [];
			for (const a of near) {
				for (const b of near) {
					if (a.slot >= b.slot || a.gain + b.gain < -SWAP_REACH) continue;
					const gear = put(a.gear, b.slot, b.piece);
					if (illegal(gear, this.style)) continue;
					const together = model.predict(gear) - model.predict(a.gear) - model.predict(b.gear) + model.predict(base);
					doubles.push({ slot: a.slot, gear, predicted: a.gain + b.gain + together });
				}
			}
			// Two pieces that cannot be worn with the rest one at a time, such as two items that trade a limit, go in together.
			const chosen = doubles.sort((a, b) => b.predicted - a.predicted).slice(0, this.effort.pairSwaps);
			this.#stage(`Trying ${chosen.length} double swaps`);
			const pairs = await this.#raceSwaps(chosen, base);
			const best = more && (await this.#confirm(pairs, base, pass));
			if (!best) return { gear: base, singles, tested: { singles: swaps.length, doubles: chosen.length } };
			base = best.gear;
		}
	}

	// The first swap that still wins on dice it was not picked on. Among hundreds of swaps a few look better by luck.
	async #confirm(swaps, base, pass) {
		const { tie, race } = this.effort;
		const meter = this.newMeter(CONFIRM_SEED + pass * 1000000);
		const likely = swaps.filter(({ gain, error }) => gain > Math.max(tie / 2, error)).sort((a, b) => b.gain - b.error - (a.gain - a.error));
		for (const swap of likely.slice(0, 4)) {
			for (let n = race / 2; n <= race * 2; n *= 2) {
				const { mean, error } = await meter.gain(swap.gear, base, n);
				if (mean > Math.max(tie / 2, 3 * error)) return swap;
				if (mean < error) break;
			}
		}
		return null;
	}

	// Races the swaps and gives each its gain over the base, best first.
	async #raceSwaps(swaps, base) {
		const runs = await this.meter.race(
			[{ gear: base, tag: null }, ...swaps.map(swap => ({ gear: swap.gear, tag: swap }))],
			{ start: this.effort.start, max: this.effort.race, tie: this.effort.tie, halve: true },
		);
		const measured = await Promise.all(
			runs.filter(run => run.tag).map(async run => {
				const { mean, error } = await this.meter.gain(run.gear, base, run.n);
				return { ...run.tag, gain: mean, error, n: run.n };
			}),
		);
		return measured.sort((a, b) => b.gain - a.gain);
	}

	async run() {
		const { pool, effort, meter, setup, data, engine, style } = this;
		if (pool.problems.length) return { style, problems: pool.problems };
		const model = new Model({ meter, data, pool, setup, engine, effort, onStage: stage => this.#stage(stage) });
		const starts = [this.repair(this.start ?? setup.defaultGear(), model)];
		if (effort.starts > 1) starts.push(this.repair(null, model));
		const finished = [];
		for (const start of unique(starts)) finished.push(await this.#climb(model, start));
		if (effort.starts > 2) {
			// One more start from the best set with other weapon types, where items tied to a weapon type count for more.
			const types = gear => [MAIN_HAND, OFF_HAND].map(slot => gear[slot]?.item.weaponType).join('/');
			const other = this.#candidates(model).filter(gear => !finished.some(best => types(best) === types(gear)));
			if (other.length) finished.push(await this.#climb(model, (await this.#race(other.slice(1), other[0]))[0].gear));
		}
		this.#stage('Comparing the sets each start ended with');
		const [first] = await this.#race(finished.slice(1), finished[0], effort.race);
		if (gearKey(first.gear) !== gearKey(model.base)) await model.measure(first.gear);
		const polished = await this.#polish(model, first.gear);
		return this.#verdict(model, polished);
	}

	// Sims the winner and the swaps that tie with it on new dice, and reports the best with its alternatives.
	async #verdict(model, { gear, singles, tested }) {
		const { effort, finalMeter, meter } = this;
		const close = singles.filter(swap => swap.gain + 2 * swap.error > -effort.tie).map(swap => swap.gear);
		this.#stage('Simming the winner and its ties on new dice');
		// Pieces that do the same are listed with their slot, so one set of each kind is enough here.
		const contenders = this.#kinds(model, [gear, ...close]).slice(0, 9);
		const runs = await finalMeter.race(
			contenders.map(contender => ({ gear: contender })),
			{ start: Math.min(2000, effort.final), max: effort.final, tie: effort.tie / 4 },
		);
		const winner = runs[0].gear;
		const values = await finalMeter.values(winner, effort.final);
		let alternatives = singles;
		if (gearKey(winner) !== gearKey(gear)) alternatives = await this.#raceSwaps(this.#swaps(model, winner), winner);

		this.#stage('Measuring the next best items for each slot');
		// A lesser version of an item listed already tells nothing new.
		const bySlot = this.pool.used.map(slot => {
			const named = new Set([winner[slot]?.name]);
			return alternatives.filter(({ slot: at, enchantOnly, piece }) => at === slot && !enchantOnly && !named.has(piece.name) && named.add(piece.name)).slice(0, 5);
		});
		const slots = await Promise.all(
			this.pool.used.map(async (slot, index) => ({
				slot,
				piece: winner[slot],
				alternatives: (
					await Promise.all(
						bySlot[index].map(async ({ piece, gear: swapped, n }) => {
							const { mean, error } = await meter.gain(swapped, winner, Math.max(n, effort.items));
							return { piece, gain: mean, error };
						}),
					)
				).sort((a, b) => b.gain - a.gain),
			})),
		);
		const ties = runs.slice(1).filter(run => run.loss <= effort.tie || run.loss < 2 * run.error);
		return {
			style: this.style,
			gear: winner,
			...dps(values),
			n: values.length,
			ties: ties.map(({ gear: tied, loss, error }) => ({ gear: tied, loss, error })),
			slots,
			tested,
			twins: this.pool.twins,
			useItems: [...this.setup.useItems].filter(id => winner.some(piece => piece?.id === id)),
			setBonuses: [...model.sets.values()].flatMap(set => set.bonuses.filter(bonus => winner.filter(piece => piece?.item.setName === set.name).length >= bonus.count).map(bonus => bonus.name)),
			settings: this.setup.settings(winner),
			values,
			iterations: this.iterations,
			problems: [],
		};
	}
}

/**
 * Searches every style of the profile and compares the winners.
 * @param character an imported character, or null for the default one
 * @param starts gear by style to start from, such as an earlier winner
 * @param samples runs kept from earlier searches, by style, race, professions and zone
 */
async function search({ engine, data, sources, profile: input, mode = 'quick', character = null, starts = {}, samples = new Map(), signal, onProgress = () => {} }) {
	const profile = normalizeProfile(input);
	const filters = new Filters(profile, sources);
	const started = Date.now();
	const results = [];
	for (const style of profile.styles) {
		const context = `${style}/${profile.race}/${[...profile.professions].sort()}/${profile.zone}`;
		if (!samples.has(context)) samples.set(context, new Map());
		const styleSearch = new StyleSearch({ engine, data, profile, filters, style, effort: EFFORTS[mode], character, signal, samples: samples.get(context), start: starts[style], onProgress });
		results.push(await styleSearch.run());
	}
	const ranked = results.filter(result => result.gear).sort((a, b) => b.mean - a.mean);
	if (ranked.length > 1) {
		const { mean, error } = difference(ranked[0].values, ranked[1].values);
		ranked[1].behind = { loss: mean, error };
	}
	for (const result of results) delete result.values;
	return { mode, profile, version: engine.version, engine: engine.kind, seconds: (Date.now() - started) / 1000, best: ranked[0]?.style ?? null, results };
}

module.exports = { search, StyleSearch, EFFORTS, STYLES, RING_2, TRINKET_2, OTHER_SLOT };
