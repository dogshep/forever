// Checks the search against trying everything. It draws a small pool out of the last search's winner and next best items,
// sims every set the pool allows, and searches the same pool.
//   node bench/exhaustive.js [dual_wield|two_handed] [rounds] [first seed]
'use strict';
const fs = require('fs');
const path = require('path');
const { GameData, SLOTS } = require('../lib/data');
const { Sources, KINDS } = require('../lib/sources');
const { Filters, normalizeProfile } = require('../lib/filters');
const { buildPool } = require('../lib/pool');
const { Engine } = require('../lib/engine');
const { Meter } = require('../lib/meter');
const { Setup } = require('../lib/setup');
const { capturedFor } = require('../lib/character');
const { illegal, gearKey } = require('../lib/rules');
const { search } = require('../lib/search');

// A ring, trinket or one-hander can go in either slot, so a pool allows several times this many sets.
const MOST_CHOICES = 64;
const [style = 'dual_wield', rounds = '3', firstSeed = '1'] = process.argv.slice(2);

const dice = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

async function main() {
	const last = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'out', 'last.json'), 'utf8'));
	const found = last.results.find(result => result.style === style && result.gear);
	if (!found) throw new Error(`The last search has no ${style} set. Run a search first.`);
	const data = new GameData();
	const sources = new Sources(data);
	const engine = await Engine.start({ log: console.error });
	process.on('exit', () => engine.stop());

	for (let round = 0; round < Number(rounds); round++) {
		const seed = Number(firstSeed) + round;
		const roll = dice(seed * 7919);
		// Two items for as many slots as leave few enough sets to try, and one for the rest.
		const chosen = new Map();
		let choices = 1;
		const order = found.slots.map(slot => ({ slot, at: roll() })).sort((a, b) => a.at - b.at);
		for (const { slot: { slot, piece, alternatives } } of order) {
			const options = [piece, ...alternatives].filter(Boolean).map(option => ({ option, at: roll() })).sort((a, b) => a.at - b.at);
			const count = choices * 2 <= MOST_CHOICES ? 2 : 1;
			choices *= count;
			chosen.set(slot, options.slice(0, count).map(({ option }) => option.id));
		}
		const profile = normalizeProfile({ ...last.profile, styles: [style], sourcesOff: Object.keys(KINDS), owned: [...chosen.values()].flat(), bannedItems: [], bannedNames: [], locks: {} });
		const filters = new Filters(profile, sources);
		const pool = buildPool({ data, filters, style });

		const result = (await search({ engine, data, sources, profile, mode: 'quick' })).results[0];
		if (!result.gear) {
			console.log(`seed ${seed}: ${result.problems}`);
			continue;
		}
		// Every set, each piece with the enchant the search gives that slot.
		let every = [[]];
		for (let slot = 0; slot < SLOTS.length; slot++) {
			const options = pool.slots[slot].length ? pool.slots[slot].map(variant => ({ ...variant, enchant: result.gear[slot]?.enchant ?? 0 })) : [null];
			every = every.flatMap(gear => options.map(option => [...gear, option]));
		}
		const legal = [...new Map(every.filter(gear => !illegal(gear, style)).map(gear => [gearKey(gear), gear])).values()];
		const setup = new Setup(style, data, profile, capturedFor(style, null));
		setup.useItems = new Set(result.useItems);
		const meter = new Meter({ engine, setup, seed: 900000001 + seed * 1000000 });
		const runs = await meter.race(
			legal.map(gear => ({ gear })),
			{ start: 250, max: 32000, tie: 0.5 },
		);
		const { mean: behind, error } = await meter.gain(runs[0].gear, result.gear, 32000);
		const same = gearKey(runs[0].gear) === gearKey(result.gear);
		const rank = runs.findIndex(run => gearKey(run.gear) === gearKey(result.gear)) + 1;
		const changed = runs[0].gear.filter((piece, slot) => piece && piece.key !== result.gear[slot]?.key).map(piece => piece.name);
		console.log(`seed ${seed}: ${legal.length} sets. ${same ? 'The search found the best one.' : `The search's set is number ${rank}, ${behind.toFixed(2)} ± ${(2 * error).toFixed(2)} DPS behind (${changed.join(', ')}).`}`);
	}
	process.exit(0);
}

main().catch(error => {
	console.error(error);
	process.exit(1);
});
