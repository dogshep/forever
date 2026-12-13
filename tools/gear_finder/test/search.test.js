// Runs the whole search against a stand-in engine whose damage is a known formula, so the best set can be worked out by
// trying every one.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { search } = require('../lib/search');
const { Sources } = require('../lib/sources');
const { SLOTS } = require('../lib/data');
const { illegal, gearKey } = require('../lib/rules');
const { item, gameData } = require('./support/fixtures');

const SET = { id: 900, name: 'Test Plate' };
const PROC = [{ effectId: 1 }];

const wearsSet = pieces => pieces.filter(piece => piece.setId === SET.id).length >= 2;
const ratingOf = (pieces, bonus, index) => pieces.reduce((sum, piece) => sum + (piece.scalingOptions[0].stats[index] ?? 0), 0) + (bonus[index] ?? 0);
// Two pieces of the set give 2% hit, which the engine reports in percent only.
const hitPercent = (pieces, bonus) => ratingOf(pieces, bonus, 17) / 10 + (wearsSet(pieces) ? 2 : 0);

// Damage of a set by formula: hit stops paying at 8%, two pieces of the set add damage, and an effect adds its worth.
function formula(pieces, bonus, worthOf) {
	const stat = index => ratingOf(pieces, bonus, index);
	const set = wearsSet(pieces) ? 15 : 0;
	const weapons = pieces.filter(piece => piece.type === 13).reduce((sum, piece, index) => sum + ((piece.scalingOptions[0].weaponDamageMin ?? 0) / piece.weaponSpeed) * (index ? 1 : 4), 0);
	const effects = pieces.reduce((sum, piece) => sum + (worthOf.get(piece.id) ?? 0), 0);
	return 300 + stat(0) * 0.7 + stat(18) * 0.6 + Math.min(hitPercent(pieces, bonus), 8) * 15 + set + weapons + effects;
}

// Rolls the same noise for an iteration of every set, with a little that differs between sets.
const noise = seed => Math.sin(seed * 12.9898) * 43758.5453 - Math.floor(Math.sin(seed * 12.9898) * 43758.5453) - 0.5;

function standIn(worthOf) {
	const read = ({ equipment, database, bonusStats }) => {
		const items = new Map(database.items.map(entry => [entry.id, entry]));
		return { pieces: equipment.items.filter(spec => spec.id).map(spec => items.get(spec.id)), bonus: bonusStats.stats };
	};
	return {
		version: 'test',
		kind: 'test',
		async raidSim({ raid, simOptions }) {
			const { pieces, bonus } = read(raid.parties[0].players[0]);
			const damage = formula(pieces, bonus, worthOf);
			const own = pieces.reduce((sum, piece) => sum + piece.id, 0);
			const seed = Number(simOptions.randomSeed);
			return { dps: { allValues: Array.from({ length: simOptions.iterations }, (_, i) => damage + 60 * noise(seed + i) + 10 * noise(seed + i + own * 7.7)) } };
		},
		async computeStats(raid) {
			const { pieces, bonus } = read(raid.parties[0].players[0]);
			const stats = Array.from({ length: 40 }, (_, index) => ratingOf(pieces, bonus, index));
			const pseudoStats = new Array(40).fill(0).with(12, hitPercent(pieces, bonus)).with(27, stats[21] / 10);
			return { sets: wearsSet(pieces) ? [`${SET.name} (2pc)`] : [], finalStats: { stats, pseudoStats } };
		},
	};
}

// Three items for seven slots and one for the rest, with traps: a set whose pieces are poor alone, hit past the cap,
// and two strong rings that cannot be worn together.
function smallPool() {
	const worthOf = new Map();
	const items = [];
	const add = (type, stats, fields = {}, worth = 0) => {
		const made = item({ type, armorType: type === 13 ? undefined : 4, ...fields, scalingOptions: { 0: { ilvl: 60, stats, ...fields.scaling } } });
		delete made.scaling;
		if (worth) worthOf.set(made.id, worth);
		items.push(made);
		return made;
	};
	const weapon = (damage, handType, fields) => ({ weaponType: 9, handType, weaponSpeed: 2, scaling: { weaponDamageMin: damage, weaponDamageMax: damage }, ...fields });
	for (const type of [1, 3, 5]) {
		add(type, { 0: 30 });
		add(type, { 17: 35 });
		add(type, { 0: 14 }, { setId: SET.id, setName: SET.name });
	}
	for (const type of [2, 4, 6, 8, 9, 10]) add(type, { 0: 10 });
	add(7, { 0: 20 });
	add(7, { 0: 5 }, { itemEffects: PROC }, 12);
	add(11, { 0: 25 }, { limitCategory: 5 });
	add(11, { 18: 28 }, { limitCategory: 5 });
	add(11, { 0: 12 }, { unique: true });
	add(12, { 0: 1 }, { itemEffects: PROC, unique: true }, 20);
	add(12, { 17: 15 }, { unique: true });
	add(12, { 18: 30 }, { unique: true });
	add(13, { 0: 5 }, weapon(120, 1));
	add(13, { 0: 1 }, weapon(124, 1));
	add(13, {}, weapon(90, 3));
	add(14, { 0: 4 }, { rangedWeaponType: 1, armorType: undefined });
	return { items, worthOf };
}

function everySet(data, style) {
	const { fits } = require('../lib/rules');
	let sets = [[]];
	for (let slot = 0; slot < SLOTS.length; slot++) {
		const options = [...data.items.values()].filter(entry => fits(entry, slot, style)).flatMap(entry => data.variants(entry));
		sets = sets.flatMap(gear => options.map(option => [...gear, option]));
	}
	return sets.filter(gear => !illegal(gear, style));
}

const run = async (pool, profile = {}) => {
	const data = gameData(pool.items);
	const result = await search({ engine: standIn(pool.worthOf), data, sources: new Sources(data), profile: { styles: ['dual_wield'], ...profile } });
	return { data, result: result.results[0] };
};
const damageOf = (gear, worthOf) => formula(gear.filter(Boolean).map(piece => piece.item), {}, worthOf);

test('finds the set that trying every one finds', async () => {
	const pool = smallPool();
	const { data, result } = await run(pool);
	const [best] = everySet(data, 'dual_wield').sort((a, b) => damageOf(b, pool.worthOf) - damageOf(a, pool.worthOf));
	assert.deepEqual(result.problems, []);
	assert.equal(damageOf(result.gear, pool.worthOf).toFixed(3), damageOf(best, pool.worthOf).toFixed(3), gearKey(best));
});

test('a ban and a lock hold in the result', async () => {
	const pool = smallPool();
	const first = await run(pool);
	const head = first.result.gear[0];
	const ring = pool.items.find(entry => entry.type === 11 && entry.unique);
	const { result } = await run(pool, { bannedItems: [head.id], locks: { 10: { id: ring.id } } });
	assert.notEqual(result.gear[0].id, head.id);
	assert.equal(result.gear[10].id, ring.id);
	assert.equal(illegal(result.gear, 'dual_wield'), null);
});

test('one ring is worn alone when the rings left cannot be worn together', async () => {
	const pool = smallPool();
	const limited = pool.items.filter(entry => entry.type === 11 && entry.limitCategory);
	pool.items = pool.items.filter(entry => entry.type !== 11 || entry.limitCategory);
	const { result } = await run(pool);
	const rings = [result.gear[10], result.gear[11]].filter(Boolean);
	const damage = ring => damageOf([{ item: ring }], pool.worthOf);
	assert.deepEqual(rings.map(ring => ring.id), [limited.sort((a, b) => damage(b) - damage(a))[0].id]);
});

test('a style without a weapon left says so', async () => {
	const pool = smallPool();
	const { result } = await run(pool, { styles: ['two_handed'] });
	assert.match(result.problems[0], /No weapon is left for Main Hand/);
});
