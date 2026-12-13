// Checks that two engines give the same numbers: every iteration's DPS, threat and damage taken, and each action's
// totals, for both fury setups and for sets mixed from random items. Ends with an error at the first difference.
//   node bench/same.js http://localhost:3391 http://localhost:3393 [--sets 10] [--iterations 2000] [--dps-only]
'use strict';
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { raidSim } = require('./client');
const { type } = require('../lib/proto');

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { sets: { type: 'string', default: '10' }, iterations: { type: 'string', default: '2000' }, 'dps-only': { type: 'boolean', default: false } },
});
const [urlA, urlB] = positionals;
const iterations = Number(values.iterations);

const setups = ['dual_wield', 'two_handed'].map(name => ({ name, setup: JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'setups', `${name}.json`), 'utf8')) }));

let state = 12345;
const random = n => {
	state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
	return (state >>> 8) % n;
};

// Every head, chest, ring and so on a warrior can wear that has an effect, a set, or a melee stat, as the sim reads it.
function warriorItems() {
	const { items } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'assets', 'database', 'db.json'), 'utf8'));
	const fields = Object.keys(type('SimItem').fields);
	const meleeStats = ['0', '1', '14', '17', '18', '19', '20', '21'];
	return items
		.filter(item => !item.classAllowlist?.length || item.classAllowlist.includes(1))
		.filter(item => item.itemEffects?.length || item.setId || meleeStats.some(stat => item.scalingOptions?.['0']?.stats?.[stat]))
		.map(item => Object.fromEntries(fields.filter(field => field in item).map(field => [field, item[field]])));
}

// The setup in a random pick of armor and jewelry of the items, weapons and enchants kept.
function mixed({ name, setup }, items, index) {
	const mix = structuredClone(setup);
	const player = mix.raid.parties[0].players[0];
	const slotTypes = { 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7, 7: 8, 8: 9, 9: 10, 10: 11, 12: 12 };
	for (const [slot, itemType] of Object.entries(slotTypes)) {
		const pool = items.filter(item => item.type === itemType);
		if (!pool.length || random(3) === 0) continue;
		const item = pool[random(pool.length)];
		player.equipment.items[slot] = { ...player.equipment.items[slot], id: item.id };
		if (!player.database.items.some(known => known.id === item.id)) player.database.items.push(item);
	}
	return { name: `${name} mix ${index}`, setup: mix };
}

function firstDifference(a, b) {
	if (a.length !== b.length) return `${a.length} values against ${b.length}`;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `iteration ${i}: ${a[i]} against ${b[i]}`;
	return '';
}

(async () => {
	const items = warriorItems();
	const cases = [...setups];
	for (let i = 0; i < Number(values.sets); i++) cases.push(mixed(setups[i % 2], items, i));
	let compared = 0;
	for (const [index, { name, setup }] of cases.entries()) {
		const options = { iterations, seed: 7000 + index * 100003, allValues: true, labeled: index % 3 === 2 };
		const [a, b] = [await raidSim(urlA, setup, options), await raidSim(urlB, setup, options)];
		const metrics = values['dps-only'] ? ['dps'] : ['dps', 'threat', 'dtps', 'hps'];
		for (const metric of metrics) {
			const difference = firstDifference(a.player[metric].allValues, b.player[metric].allValues);
			if (difference) {
				console.error(`DIFFERENT ${name} ${metric}: ${difference}`);
				process.exit(1);
			}
		}
		if (!values['dps-only']) {
			const actions = player => JSON.stringify(player.actions.map(action => JSON.stringify(action)).sort());
			if (actions(a.player) !== actions(b.player)) {
				console.error(`DIFFERENT ${name}: the action totals`);
				process.exit(1);
			}
		}
		compared += a.player.dps.allValues.length;
		console.log(`same  ${name.padEnd(20)} ${a.player.dps.avg.toFixed(6)} DPS${options.labeled ? '  (labeled dice)' : ''}`);
	}
	console.log(`${compared} iterations identical across ${cases.length} sets`);
	process.exit(0);
})();
