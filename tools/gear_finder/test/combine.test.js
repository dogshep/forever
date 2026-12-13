'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { combine, curve, prune, bonusesAt } = require('../lib/combine');

// A repeatable stream of numbers from 0 to 1.
const dice = seed => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const HIT = [{ x: 0, y: 0 }, { x: 60, y: 90 }, { x: 90, y: 110 }, { x: 200, y: 160 }];
const EXPERTISE = [{ x: 0, y: 0 }, { x: 20, y: 20 }, { x: 60, y: 20 }];

// Every set there is, by trying them all.
function exhaustive(groups, sets) {
	const [hitWorth, expertiseWorth] = [curve(HIT), curve(EXPERTISE)];
	let found = [[]];
	for (const options of groups) found = found.flatMap(set => options.map(option => [...set, option]));
	return found
		.filter(set => {
			const limits = set.flatMap(option => option.limits);
			return new Set(limits).size === limits.length;
		})
		.map(options => {
			const bonuses = Object.entries(sets).flatMap(([id, set]) => bonusesAt(set, options.flatMap(option => option.sets).filter(worn => String(worn) === id).length));
			const total = field => [...options, ...bonuses].reduce((sum, part) => sum + part[field], 0);
			return { options, score: total('value') + hitWorth(total('hit')) + expertiseWorth(total('expertise')) };
		})
		.sort((a, b) => b.score - a.score);
}

test('finds the sets an exhaustive search finds', () => {
	for (let seed = 1; seed <= 25; seed++) {
		const roll = dice(seed * 7919);
		const sets = {
			1: { bonuses: [{ count: 2, value: 15 * roll(), hit: 20, expertise: 0 }] },
			2: { bonuses: [{ count: 2, value: 5, hit: 0, expertise: 0 }, { count: 4, value: 40 * roll(), hit: 0, expertise: 10 }] },
		};
		const groups = Array.from({ length: 7 }, (_, group) =>
			Array.from({ length: 5 }, (_, index) => ({
				name: `${group}.${index}`,
				value: Math.round(40 * roll()),
				hit: Math.round(3 * roll()) * 10,
				expertise: roll() < 0.2 ? 10 : 0,
				sets: roll() < 0.3 ? [1] : roll() < 0.5 ? [2] : [],
				limits: roll() < 0.15 ? [99] : [],
			})),
		);
		const expected = exhaustive(groups, sets);
		const actual = combine(groups, { sets, hit: HIT, expertise: EXPERTISE, top: 8 });
		const scores = list => list.slice(0, 8).map(set => set.score.toFixed(6));
		assert.deepEqual(scores(actual), scores(expected), `seed ${seed}`);
	}
});

test('pruning keeps an option until enough others beat it', () => {
	const option = (value, hit, fields = {}) => ({ value, hit, expertise: 0, sets: [], limits: [], ...fields });
	const weak = option(1, 0);
	assert.ok(prune([option(5, 0), weak], 2).includes(weak));
	assert.ok(!prune([option(5, 0), option(4, 0), weak], 2).includes(weak));
	assert.ok(prune([option(5, 0), option(4, 0), option(1, 5)], 2).length === 3);
	const piece = option(1, 0, { sets: [7] });
	assert.ok(prune([option(5, 0), option(4, 0), piece], 2).includes(piece));
	const limited = [option(5, 0, { limits: [3] }), option(4, 0, { limits: [3] })];
	assert.ok(prune([...limited, weak], 2).includes(weak));
});

test('a curve goes on past its ends at its last slope', () => {
	const worth = curve(HIT);
	assert.equal(worth(30), 45);
	assert.equal(worth(-10), -15);
	assert.ok(Math.abs(worth(310) - 210) < 1e-9);
});
