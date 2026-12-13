'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Meter, difference } = require('../lib/meter');

// A meter whose sets do the damage their own list gives, one number for each iteration.
const meterOf = runs => {
	const setup = { useItems: new Set(), request: (gear, { seed, iterations }) => ({ from: seed - 1, iterations, name: gear[0].id }) };
	const asked = {};
	const engine = {
		async raidSim({ from, iterations, name }) {
			asked[name] = (asked[name] ?? 0) + iterations;
			return { dps: { allValues: Array.from({ length: iterations }, (_, i) => runs[name](from + i)) } };
		},
	};
	return { meter: new Meter({ engine, setup }), asked };
};
const gear = id => [{ id, suffix: 0, enchant: 0 }];
const names = runs => runs.map(run => run.gear[0].id);

test('iterations already run are not run again', async () => {
	const { meter, asked } = meterOf({ a: i => i });
	assert.deepEqual(await meter.values(gear('a'), 3), [0, 1, 2]);
	assert.deepEqual(await meter.values(gear('a'), 5), [0, 1, 2, 3, 4]);
	assert.deepEqual(await meter.values(gear('a'), 2), [0, 1]);
	assert.equal(asked.a, 5);
});

test('the difference between two sets leaves out the luck they share', () => {
	const luck = [10, -40, 25, 5];
	const { mean, error } = difference(
		luck.map(roll => 103 + roll),
		luck.map(roll => 100 + roll),
	);
	assert.deepEqual([mean, error], [3, 0]);
});

test('a race drops what falls behind and keeps the winner first', async () => {
	// Early on the late bloomer trails both others. The lucky set is dropped by then, ahead of the winner on what it ran.
	const { meter, asked } = meterOf({
		leader: i => (i < 100 ? 110 : 90),
		lucky: i => (i < 100 ? 105 : 80),
		late: i => (i < 100 ? 104 + (i % 2 ? 40 : -40) : 120),
	});
	const runs = await meter.race(['leader', 'lucky', 'late'].map(name => ({ gear: gear(name) })), { start: 100, max: 800, tie: 0 });
	assert.equal(names(runs)[0], 'late');
	assert.equal(asked.lucky, 100);
});

test('sets that are there to be measured run to the end', async () => {
	const { meter, asked } = meterOf({ a: () => 100, b: i => 90 + (i % 2), c: () => 10 });
	await meter.race(['a', 'b', 'c'].map(name => ({ gear: gear(name) })), { start: 50, max: 400, keep: 2, tie: 0 });
	assert.deepEqual(asked, { a: 400, b: 400, c: 50 });
	const alone = meterOf({ a: () => 100 });
	await alone.meter.race([{ gear: gear('a') }], { start: 50, max: 400, keep: 2, tie: 0 });
	assert.equal(alone.asked.a, 400);
});

test('a race ends early once the sets left are as good as equal', async () => {
	const { meter, asked } = meterOf({ a: () => 100, b: () => 100.1 });
	await meter.race([{ gear: gear('a') }, { gear: gear('b') }], { start: 50, max: 5000, tie: 0.5 });
	assert.deepEqual(asked, { a: 50, b: 50 });
});
