// What each item adds to fury damage, measured by simming it in the current best set. A set's damage is close to the sum
// of its items' values, the worth of its total hit and expertise, and its set bonuses.
'use strict';
const { STATS, HIT, EXPERTISE, RATING_PER_PERCENT, HIT_PERCENT, EXPERTISE_PERCENT, MAIN_HAND, OFF_HAND } = require('./data');
const { conflict, enchantFits, gearKey } = require('./rules');
const { curve, bonusesAt, prune } = require('./combine');
const { sharedSlot, enchantSpecial, RING_2, TRINKET_2 } = require('./pool');

// The amount each stat is measured with, and a first guess of what a point is worth. A steady stat moves every iteration
// alike, so a few iterations show its worth.
const STEPS = [
	{ stat: 'Strength', guess: 0.7, amount: 40, steady: true },
	{ stat: 'Agility', guess: 0.55, amount: 60 },
	{ stat: 'Attack Power', guess: 0.33, amount: 80, steady: true },
	{ stat: 'Crit', guess: 0.7, amount: 60 },
	{ stat: 'Haste', guess: 0.6, amount: 60 },
	{ stat: 'Armor Penetration', guess: 0.14, amount: 100, steady: true },
	{ stat: 'Physical Damage', guess: 2, amount: 5, steady: true },
	{ stat: 'Spell Damage', guess: 0.05, amount: 50, steady: true },
	{ stat: 'Fire Damage', guess: 0.05, amount: 50, steady: true },
	{ stat: 'Spell Penetration', guess: 0, amount: 20 },
];
const HIT_POINTS = [0, 20, 40, 60, 80, 100, 130, 170, 220];
const EXPERTISE_POINTS = [0, 10, 20, 30, 45, 65];
// What a point of weapon DPS is worth, for choosing the weapons to sim.
const WEAPON_DPS_WORTH = { dual_wield: { [MAIN_HAND]: 4.2, [OFF_HAND]: 0.9 }, two_handed: { [MAIN_HAND]: 4.6 } };
// A weapon this far behind on damage and stats has no effect that makes up for it.
const WEAPON_REACH = 90;
// A set bonus this far from paying for its pieces is left out of the combining, and no more sets than this go in.
const SET_REACH = 10;
const MOST_SETS = 8;

const RING = 10;
const TRINKET = 12;
const WEAPON_SLOTS = [MAIN_HAND, OFF_HAND];
const OTHER_SLOT = { [RING]: RING_2, [RING_2]: RING, [TRINKET]: TRINKET_2, [TRINKET_2]: TRINKET, [MAIN_HAND]: OFF_HAND, [OFF_HAND]: MAIN_HAND };

const total = (list, read) => list.reduce((sum, entry, index) => sum + read(entry, index), 0);
const pairKey = (slot, a, b) => `${slot}/${slot === MAIN_HAND || a.key < b.key ? `${a.key}|${b.key}` : `${b.key}|${a.key}`}`;
const put = (gear, slot, piece) => gear.map((worn, index) => (index === slot ? piece : worn));
const bare = variant => ({ ...variant, enchant: 0 });

// More hit or expertise never lowers damage, so points that fall through noise are averaged with their neighbors.
function rising(points) {
	const runs = [];
	const mean = run => total(run, point => point.y) / run.length;
	for (const point of points) {
		runs.push([point]);
		while (runs.length > 1 && mean(runs.at(-1)) < mean(runs.at(-2))) runs.at(-2).push(...runs.pop());
	}
	return runs.flatMap(run => run.map(({ x }) => ({ x, y: mean(run) })));
}

class Model {
	#usesChecked = false;
	#screened = false;
	#setsMeasured = false;

	constructor({ meter, data, pool, setup, engine, effort, onStage = () => {} }) {
		Object.assign(this, { meter, data, pool, setup, engine, effort, onStage });
		this.style = setup.style;
		this.weights = STATS.map(({ name }) => STEPS.find(({ stat }) => stat === name)?.guess ?? 0);
		this.hitWorth = curve([{ x: 0, y: 0 }, { x: 100, y: 80 }]);
		this.expertiseWorth = curve([{ x: 0, y: 0 }, { x: 60, y: 45 }]);
		this.extras = new Map(); // what an item adds beyond its stats, by `${slot}/${variant key}`
		this.enchantWorth = new Map(); // by `${slot}/${effect id}`
		this.pairs = new Map(); // what two trinkets or two weapons add beyond their own values, by pairKey
		this.sets = new Map(); // set id to {name, bonuses: [{count, name, value, hit, expertise}]}
	}

	/** Measures the pool around `base`. The sets the model then builds are near it, so it is measured again from the best. */
	async measure(base) {
		this.base = base;
		if (!this.setsRead) await this.#readSets();
		this.setsRead = true;
		await this.#measureStats();
		await this.#checkUses();
		await this.#measureItems();
		await this.#measureEnchants();
		await this.#measureSets();
		await this.#measurePairs(TRINKET, this.effort.trinketPairs);
		if (this.style === 'dual_wield') await this.#measurePairs(MAIN_HAND, this.effort.weaponPairs);
	}

	// --- Reading the model ---

	#plain(variant) {
		return total(variant.stats, (amount, index) => amount * this.weights[index]);
	}

	#bonuses(gear) {
		const counts = new Map();
		for (const piece of gear) if (piece && this.sets.has(piece.item.setId)) counts.set(piece.item.setId, (counts.get(piece.item.setId) ?? 0) + 1);
		return [...counts].flatMap(([id, count]) => bonusesAt(this.sets.get(id), count));
	}

	/** The rating of the gear alone, with its set bonuses. */
	#rating(gear, stat) {
		const field = stat === HIT ? 'hit' : 'expertise';
		return total(gear, piece => piece?.stats[stat] ?? 0) + total(this.#bonuses(gear), bonus => bonus[field]);
	}

	// The worth of a set without its items' extras and pairs.
	#known(gear) {
		const items = total(gear, (piece, slot) => (piece ? this.#plain(piece) + (this.enchantWorth.get(`${slot}/${piece.enchant}`) ?? 0) : 0));
		return items + total(this.#bonuses(gear), bonus => bonus.value) + this.hitWorth(this.#rating(gear, HIT)) + this.expertiseWorth(this.#rating(gear, EXPERTISE));
	}

	#extra(variant, slot) {
		return this.extras.get(`${sharedSlot(slot)}/${variant.key}`) ?? 0;
	}

	/** The worth of a set. Only the difference between two sets means something. */
	predict(gear) {
		const pairs = [TRINKET, MAIN_HAND].filter(slot => gear[slot] && gear[OTHER_SLOT[slot]]);
		return (
			this.#known(gear) +
			total(gear, (piece, slot) => (piece ? this.#extra(piece, slot) : 0)) +
			total(pairs, slot => this.pairs.get(pairKey(slot, gear[slot], gear[OTHER_SLOT[slot]])) ?? 0)
		);
	}

	/**
	 * The same for two sets whose pieces were measured to do the same, such as a sword and an axe with one stat line. An
	 * item that favors a weapon type tells those apart, so a set with one is like no other.
	 */
	likeness(gear) {
		if (gear.some(piece => piece?.item.scalingOptions['0'].weaponSkills?.length)) return gearKey(gear);
		return gear.map((piece, slot) => (piece ? this.#likeness(piece, slot) : '-')).join('|');
	}

	#likeness(piece, slot) {
		const { setId = 0, limitCategory = 0 } = piece.item;
		const measured = this.knows(piece, slot) ? (this.#plain(piece) + this.#extra(piece, slot)).toFixed(6) : piece.key;
		return [measured, piece.stats[HIT], piece.stats[EXPERTISE], setId, limitCategory, piece.enchant].join('/');
	}

	/** Whether the item can be valued: an item with an effect only after it was simmed. */
	knows(variant, slot) {
		return !variant.special || this.extras.has(`${sharedSlot(slot)}/${variant.key}`);
	}

	/** An item's worth on its own in the slot, its hit and expertise counted at what they are worth to the base. */
	worth(variant, slot) {
		const rating = (worthOf, stat) => worthOf(this.baseRating[stat] + variant.stats[stat]) - worthOf(this.baseRating[stat]);
		return this.#plain(variant) + this.#extra(variant, slot) + rating(this.hitWorth, HIT) + rating(this.expertiseWorth, EXPERTISE);
	}

	get baseRating() {
		return { [HIT]: this.#rating(this.base, HIT), [EXPERTISE]: this.#rating(this.base, EXPERTISE) };
	}

	/** A first guess of an item's worth, for a start that nothing is measured for yet. */
	guess(variant, slot) {
		const weapon = variant.dps * (WEAPON_DPS_WORTH[this.style][slot] ?? 0);
		return weapon + this.#plain(variant) + variant.stats[HIT] * 0.8 + variant.stats[EXPERTISE] * 0.75;
	}

	/** The slot's enchants that fit the item, best first, as {row, value}. */
	enchantsFor(variant, slot) {
		return this.pool.enchants[slot]
			.filter(row => enchantFits(row, variant.item, slot))
			.map(row => ({ row, value: this.enchantWorth.get(`${slot}/${row.effectId}`) ?? 0 }))
			.sort((a, b) => b.value - a.value);
	}

	/** The item with its best enchant. */
	dressed(variant, slot) {
		const [best] = this.enchantsFor(variant, slot);
		return { ...variant, enchant: best?.value > 0 ? best.row.effectId : 0 };
	}

	/** The sets whose bonuses come near to making up for the pieces they take, as combine takes them. */
	usefulSets() {
		const ratings = bonus => bonus.hit * 1.5 + bonus.expertise;
		const margin = bonuses => Math.max(...bonuses.filter(bonus => bonus.measured).map(({ count, loss }) => total(bonusesAt({ bonuses }, count), bonus => bonus.value + ratings(bonus)) - loss));
		const useful = [...this.sets].map(([id, set]) => ({ id, set, margin: margin(set.bonuses) })).filter(set => set.margin > -SET_REACH);
		return Object.fromEntries(useful.sort((a, b) => b.margin - a.margin).slice(0, MOST_SETS).map(({ id, set }) => [id, set]));
	}

	// --- Options for combine ---

	#option(slot, variant, useful) {
		const piece = this.dressed(variant, slot);
		return {
			pieces: [[slot, piece]],
			value: this.#plain(variant) + this.#extra(variant, slot) + (this.enchantWorth.get(`${slot}/${piece.enchant}`) ?? 0),
			hit: variant.stats[HIT],
			expertise: variant.stats[EXPERTISE],
			sets: variant.item.setId in useful ? [variant.item.setId] : [],
			limits: variant.item.limitCategory ? [variant.item.limitCategory] : [],
		};
	}

	#singles(slot, useful, depth) {
		const options = this.pool.slots[slot].filter(variant => this.knows(variant, slot)).map(variant => this.#option(slot, variant, useful));
		return options.length ? prune(options, depth) : [{ pieces: [[slot, null]], value: 0, hit: 0, expertise: 0, sets: [], limits: [] }];
	}

	#pairOptions(slot, useful, depth) {
		const [first, second] = [slot, OTHER_SLOT[slot]].map(at => this.#singles(at, useful, depth + 2));
		const seen = new Set();
		const options = [];
		for (const a of first) {
			for (const b of second) {
				const [x, y] = [a.pieces[0][1], b.pieces[0][1]];
				const key = x && y && pairKey(slot, x, y);
				if (x && y && (conflict(x, y) || seen.has(key))) continue;
				seen.add(key);
				options.push({
					pieces: [...a.pieces, ...b.pieces],
					value: a.value + b.value + (this.pairs.get(key) ?? 0),
					hit: a.hit + b.hit,
					expertise: a.expertise + b.expertise,
					sets: [...a.sets, ...b.sets],
					limits: [...a.limits, ...b.limits],
				});
			}
		}
		// Filters can leave only pieces that clash, such as two rings of which one can be worn. Then one is worn alone.
		if (!options.length) options.push(...first.map(option => ({ ...option, pieces: [...option.pieces, [OTHER_SLOT[slot], null]] })));
		return prune(options, depth);
	}

	/** One list of options for each slot, or for each pair of slots whose items depend on each other. */
	groups(depth = 6) {
		const useful = this.usefulSets();
		return this.pool.used
			.filter(slot => ![RING_2, TRINKET_2, OFF_HAND].includes(slot))
			.map(slot => (OTHER_SLOT[slot] && this.pool.used.includes(OTHER_SLOT[slot]) ? this.#pairOptions(slot, useful, depth) : this.#singles(slot, useful, depth)));
	}

	// --- Stats ---

	async #measureStats() {
		this.onStage('Measuring what each stat is worth');
		const { base, meter, effort } = this;
		const gain = (index, amount, n) => meter.gain(base, base, n, { bonus: { [STATS[index].index]: amount } });
		const weights = STATS.map(() => 0);
		const steps = STEPS.map(async ({ stat, amount, steady }) => {
			const index = STATS.findIndex(({ name }) => name === stat);
			const { mean, error } = await gain(index, amount, steady ? 500 : effort.stats);
			weights[index] = mean > 2 * error ? mean / amount : 0;
		});
		const worthOf = async (stat, points) => {
			const now = this.#rating(base, stat);
			return rising(await Promise.all(points.map(async x => ({ x, y: x === now ? 0 : (await gain(stat, x - now, effort.stats)).mean }))));
		};
		const [hitPoints, expertisePoints] = await Promise.all([worthOf(HIT, HIT_POINTS), worthOf(EXPERTISE, EXPERTISE_POINTS), ...steps]);
		Object.assign(this, { weights, hitPoints, expertisePoints, hitWorth: curve(hitPoints), expertiseWorth: curve(expertisePoints) });
	}

	// --- Items ---

	// The base with the variant in the slot, and what to compare it with: the base with the slot empty, or for a weapon
	// the base itself. Anything that cannot be worn with the variant comes off in both.
	#inPlace(variant, slot) {
		const { base } = this;
		if (WEAPON_SLOTS.includes(slot)) {
			const row = base[slot]?.enchant && this.data.enchant(base[slot].enchant, slot);
			const piece = { ...variant, enchant: row && enchantFits(row, variant.item, slot) ? base[slot].enchant : 0 };
			return { variant, reference: base, gear: put(base, slot, piece), clash: Boolean(base[OTHER_SLOT[slot]] && conflict(variant, base[OTHER_SLOT[slot]])) };
		}
		const other = OTHER_SLOT[slot];
		const at = other && base[other] && (base[other].key === variant.key || conflict(variant, base[other])) ? other : slot;
		const reference = base.map((piece, index) => (index === at || (piece && conflict(variant, piece)) ? null : piece));
		return { variant, reference, gear: put(reference, at, bare(variant)) };
	}

	// The rotation uses most on-use items by the stats they raise. Another one goes off only when it is named, so each is
	// simmed named and not, and named from then on where that adds damage.
	async #checkUses() {
		if (this.#usesChecked) return;
		this.#usesChecked = true;
		this.onStage('Checking the on-use items the rotation does not name');
		const { meter, setup, pool } = this;
		const items = new Map();
		for (const slot of pool.used) for (const variant of pool.slots[slot]) if (variant.onUse && !items.has(variant.id)) items.set(variant.id, this.#inPlace(variant, sharedSlot(slot)));
		await Promise.all(
			[...items].map(async ([id, { gear, clash }]) => {
				if (clash) return;
				const gain = n => meter.gain(gear, gear, n, { useItems: [id] }, { useItems: [] });
				// An item the rotation uses already, or one that cannot be used, shows no difference at all.
				const first = await gain(60);
				if (first.error === 0 || first.mean <= -first.error) return;
				const second = await gain(250);
				if (second.mean <= second.error) return;
				const { mean, error } = await gain(1500);
				if (mean > 2 * error) setup.useItems.add(id);
			}),
		);
	}

	// The weapons worth simming: the best by damage and stats, and every weapon in reach that has an effect.
	#weaponsToSim(slot) {
		const ranked = this.pool.slots[slot].map(variant => ({ variant, guess: this.guess(variant, slot) })).sort((a, b) => b.guess - a.guess);
		const { plainWeapons } = this.effort;
		return ranked
			.filter(({ variant: { item }, guess }, rank) => rank < plainWeapons || (ranked[0].guess - guess < WEAPON_REACH && (item.itemEffects?.length || item.setId || item.pseudoStats?.some(Boolean))))
			.map(({ variant }) => variant);
	}

	async #measureItems() {
		const { base, pool, effort } = this;
		// The first base shows which items are worth a closer look. Weapon skill ties an item to a weapon type, so one that
		// gives it is looked at again whatever it showed before.
		const everything = !this.#screened;
		this.#screened = true;
		this.onStage(everything ? 'Simming every item that has an effect' : 'Simming the best items again in the new set');
		const slots = pool.used.filter(slot => sharedSlot(slot) === slot);
		const clashes = [];
		await Promise.all(
			slots.map(async slot => {
				const options = [...new Map([slot, OTHER_SLOT[slot] ?? slot].filter(at => sharedSlot(at) === slot).flatMap(at => pool.slots[at]).map(variant => [variant.key, variant])).values()];
				let variants = WEAPON_SLOTS.includes(slot) ? this.#weaponsToSim(slot) : options.filter(variant => variant.special);
				if (!everything) {
					const known = variants.filter(variant => this.knows(variant, slot)).map(variant => ({ variant, worth: this.worth(variant, slot) }));
					const ranked = known.sort((a, b) => b.worth - a.worth).map(({ variant }) => variant);
					variants = ranked.filter((variant, rank) => rank < effort.keep || variant.item.scalingOptions['0'].weaponSkills?.length);
				}
				const entries = variants.map(variant => this.#inPlace(variant, slot));
				clashes.push(...entries.filter(entry => entry.clash).map(entry => ({ ...entry, slot })));
				await this.#measureEntries(slot, entries.filter(entry => !entry.clash), everything ? effort.start : effort.items / 2);
			}),
		);
		// A unique weapon the base wears in the other hand is simmed next to the best other weapon for that hand.
		for (const { slot, variant } of clashes) {
			const other = OTHER_SLOT[slot];
			const partners = pool.slots[other].filter(partner => this.extras.has(`${other}/${partner.key}`) && !conflict(partner, variant));
			const [partner] = partners.sort((a, b) => this.worth(b, other) - this.worth(a, other));
			if (!partner) continue;
			const { gear } = this.#inPlace(variant, slot);
			const { gear: paired } = this.#inPlace(partner, other);
			const worn = put(gear, other, paired[other]);
			const { mean } = await this.meter.gain(worn, base, effort.items);
			this.extras.set(`${slot}/${variant.key}`, mean - (this.#known(worn) - this.#known(base)) - this.#extra(partner, other) + this.#extra(base[other], other));
		}
	}

	async #measureEntries(slot, entries, start) {
		const { meter, effort } = this;
		const runs = await meter.race(
			entries.map(entry => ({ gear: entry.gear, tag: entry })),
			{ start, max: effort.items, keep: effort.keep, tie: 0 },
		);
		await Promise.all(
			runs.map(async ({ tag: { variant, gear, reference }, n }) => {
				const { mean } = await meter.gain(gear, reference, n);
				this.extras.set(`${slot}/${variant.key}`, mean - (this.#known(gear) - this.#known(reference)));
			}),
		);
	}

	// --- Enchants ---

	async #measureEnchants() {
		this.onStage('Simming the enchants');
		const { base, pool, meter, effort } = this;
		await Promise.all(
			pool.used.map(async slot => {
				const worn = base[slot];
				const special = [];
				for (const row of pool.enchants[slot]) {
					if (enchantSpecial(row) && worn && enchantFits(row, worn.item, slot)) special.push(row);
					else this.enchantWorth.set(`${slot}/${row.effectId}`, total(STATS, ({ index }, at) => (row.stats?.[index] ?? 0) * this.weights[at]));
				}
				if (!special.length) return;
				const runs = await meter.race(
					special.map(row => ({ gear: put(base, slot, { ...worn, enchant: row.effectId }), tag: row })),
					{ start: effort.start, max: effort.items, keep: 2, tie: 0 },
				);
				for (const { gear, tag, n } of runs) this.enchantWorth.set(`${slot}/${tag.effectId}`, (await meter.gain(gear, put(base, slot, bare(worn)), n)).mean);
			}),
		);
	}

	// --- Sets ---

	// The pool's variants of each set by slot, for sets that more than weapons belong to. A bonus that weapons alone
	// complete is part of what the two are measured at as a pair.
	#setPieces() {
		const sets = new Map();
		for (const slot of this.pool.used) {
			for (const variant of this.pool.slots[slot]) {
				const { setId } = variant.item;
				if (!setId) continue;
				if (!sets.has(setId)) sets.set(setId, new Map());
				const slots = sets.get(setId);
				slots.set(slot, [...(slots.get(slot) ?? []), variant]);
			}
		}
		return new Map([...sets].filter(([, slots]) => slots.size > 1 && [...slots.keys()].some(slot => !WEAPON_SLOTS.includes(slot))));
	}

	// Reads from the engine which counts of a set give a bonus, and how much hit and expertise each gives.
	async #readSets() {
		this.onStage('Reading the set bonuses');
		const read = async gear => {
			const { raid, encounter } = this.setup.request(gear, { seed: 1, iterations: 1 });
			const { sets, finalStats } = await this.engine.computeStats(raid, encounter);
			const rating = percent => finalStats.pseudoStats[percent] * RATING_PER_PERCENT;
			return { active: new Set(sets), hit: rating(HIT_PERCENT), expertise: rating(EXPERTISE_PERCENT) };
		};
		await Promise.all(
			[...this.#setPieces()].map(async ([id, slots]) => {
				let gear = this.base.map((piece, slot) => (piece && (piece.item.setId || slots.has(slot)) && !WEAPON_SLOTS.includes(slot) ? null : piece));
				let before = await read(gear);
				const bonuses = [];
				let count = 0;
				for (const [slot, variants] of slots) {
					const variant = variants.find(candidate => !gear.some((piece, index) => piece && index !== slot && conflict(candidate, piece)));
					if (!variant) continue;
					const gained = stat => variant.stats[stat] - (gear[slot]?.stats[stat] ?? 0);
					const [hit, expertise] = [gained(HIT), gained(EXPERTISE)];
					gear = put(gear, slot, bare(variant));
					count++;
					const after = await read(gear);
					const [name] = [...after.active].filter(bonus => bonus === `${variant.item.setName} (${count}pc)`);
					if (name) bonuses.push({ count, name, value: 0, hit: Math.round(after.hit - before.hit - hit), expertise: Math.round(after.expertise - before.expertise - expertise) });
					before = after;
				}
				if (bonuses.length) this.sets.set(id, { name: bonuses[0].name.replace(/ \(\d+pc\)$/, ''), bonuses });
			}),
		);
	}

	// Sims each set that could pay off against the same gear with the pieces' bare stats in place of the pieces. After
	// the first time, only the sets that came near to paying off.
	async #measureSets() {
		this.onStage('Simming the set bonuses');
		const near = this.#setsMeasured && this.usefulSets();
		this.#setsMeasured = true;
		const { base, pool, meter, effort } = this;
		const worth = (variant, slot) => (this.knows(variant, slot) ? this.worth(variant, slot) : -Infinity);
		const best = new Map(pool.used.map(slot => [slot, Math.max(0, ...pool.slots[slot].map(variant => worth(variant, slot)))]));
		await Promise.all(
			[...this.#setPieces()].map(async ([id, slots]) => {
				const { bonuses = [] } = this.sets.get(id) ?? {};
				if (near && !(id in near)) return;
				const choices = [...slots]
					.map(([slot, variants]) => {
						const variant = variants.reduce((a, b) => (worth(b, slot) > worth(a, slot) ? b : a));
						return { slot, variant, loss: best.get(slot) - worth(variant, slot) };
					})
					.sort((a, b) => a.loss - b.loss);
				let before = 0;
				for (const bonus of bonuses) {
					Object.assign(bonus, { value: 0, measured: false, loss: Infinity });
					const worn = [];
					for (const choice of choices) if (worn.length < bonus.count && !worn.some(({ variant }) => conflict(variant, choice.variant))) worn.push(choice);
					const loss = total(worn, choice => choice.loss);
					if (worn.length < bonus.count || loss > effort.setLoss) continue;
					bonus.loss = loss;
					const rest = base.map((piece, slot) => (piece && (piece.item.setId === id || worn.some(choice => choice.slot === slot || conflict(choice.variant, piece))) ? null : piece));
					const gear = [...rest];
					for (const { slot, variant } of worn) gear[slot] = WEAPON_SLOTS.includes(slot) ? this.#inPlace(variant, slot).gear[slot] : bare(variant);
					for (const slot of WEAPON_SLOTS) gear[slot] ??= base[slot];
					const twin = gear.map((piece, slot) => (piece?.item.setId === id && !WEAPON_SLOTS.includes(slot) ? null : piece));
					const swapped = worn.filter(({ slot }) => !WEAPON_SLOTS.includes(slot));
					const stats = Object.fromEntries(STATS.map(({ index }, at) => [index, total(swapped, ({ variant }) => variant.stats[at])]));
					let result;
					for (const n of [250, effort.items]) {
						result = await meter.gain(gear, twin, n, {}, { bonus: stats });
						if (Math.abs(result.mean) < 1e-6 || result.mean + 3 * result.error < loss / 2) break;
					}
					const rating = (worthOf, stat) => worthOf(this.#rating(gear, stat)) - worthOf(this.#rating(twin, stat) + stats[STATS[stat].index]);
					const value = result.mean - total(swapped, ({ variant, slot }) => this.#extra(variant, slot)) - rating(this.hitWorth, HIT) - rating(this.expertiseWorth, EXPERTISE);
					Object.assign(bonus, { value: Math.abs(value - before) > 2 * result.error ? value - before : 0, measured: true });
					before += bonus.value;
				}
			}),
		);
	}

	// --- Pairs ---

	// Sims the pairs that look best until each of the best `count` was simmed as a pair, and the pairs a set bonus joins.
	async #measurePairs(slot, count) {
		const other = OTHER_SLOT[slot];
		if (!this.pool.used.includes(other) || !this.base[slot] || !this.base[other]) return;
		this.onStage(slot === TRINKET ? 'Simming trinket pairs' : 'Simming weapon pairs');
		const { meter, effort, base } = this;
		for (const key of this.pairs.keys()) if (key.startsWith(`${slot}/`)) this.pairs.delete(key);
		const extras = gear => this.#extra(gear[slot], slot) + this.#extra(gear[other], other);
		const worth = option => option.value + this.hitWorth(this.baseRating[HIT] + option.hit) + this.expertiseWorth(this.baseRating[EXPERTISE] + option.expertise);
		for (let round = 0; round < 3; round++) {
			const joined = ({ pieces: [[, a], [, b]] }) => a && b && a.item.setId && a.item.setId === b.item.setId;
			// Pairs that are alike are simmed once.
			const alike = new Map();
			for (const option of this.#pairOptions(slot, {}, 12).sort((a, b) => worth(b) - worth(a))) {
				const key = option.pieces.map(([at, piece]) => piece && this.#likeness(piece, at)).join('|');
				alike.set(key, [...(alike.get(key) ?? []), option]);
			}
			const options = [...alike.values()]
				.filter(([option], rank) => rank < count || joined(option))
				.filter(([{ pieces: [[, a], [, b]] }]) => a && b && !this.pairs.has(pairKey(slot, a, b)));
			if (!options.length) break;
			await Promise.all(
				options.map(async same => {
					const [[, a], [, b]] = same[0].pieces;
					const gear = base.map((piece, index) => (index === slot ? a : index === other ? b : piece && (conflict(a, piece) || conflict(b, piece)) ? null : piece));
					const { mean, error } = await meter.gain(gear, base, effort.items);
					const together = mean - (this.#known(gear) - this.#known(base)) - (extras(gear) - extras(base));
					for (const { pieces } of same) this.pairs.set(pairKey(slot, pieces[0][1], pieces[1][1]), Math.abs(together) > 2 * error ? together : 0);
				}),
			);
		}
	}
}

module.exports = { Model, rising, OTHER_SLOT, put };
