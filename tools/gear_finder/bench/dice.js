// How many fewer iterations matched dice need: for one-item swaps on both fury setups, the spread of the DPS
// difference per iteration with and without labeled dice, and whether both agree on the DPS.
//   node bench/dice.js http://localhost:3404 [--swaps 12] [--iterations 10000]
'use strict';
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const { raidSim } = require('./client');
const { type } = require('../lib/proto');

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { swaps: { type: 'string', default: '12' }, iterations: { type: 'string', default: '10000' } },
});
const url = positionals[0];
const iterations = Number(values.iterations);
const mean = list => list.reduce((sum, value) => sum + value, 0) / list.length;
const variance = list => {
	const m = mean(list);
	return list.reduce((sum, value) => sum + (value - m) ** 2, 0) / (list.length - 1);
};

let state = 4242;
const random = n => {
	state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
	return (state >>> 8) % n;
};

function items() {
	const db = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'assets', 'database', 'db.json'), 'utf8'));
	const fields = Object.keys(type('SimItem').fields);
	return db.items
		.filter(item => !item.classAllowlist?.length || item.classAllowlist.includes(1))
		.filter(item => (item.phase || 1) === 1 && item.quality >= 3 && (item.scalingOptions?.['0']?.ilvl || 0) >= 55)
		.filter(item => ['0', '1', '14', '17', '18'].some(stat => item.scalingOptions?.['0']?.stats?.[stat]))
		.map(item => Object.fromEntries(fields.filter(field => field in item).map(field => [field, item[field]])));
}

(async () => {
	const pool = items();
	const slotTypes = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11], [12, 12]];
	const ratios = [];
	for (const name of ['dual_wield', 'two_handed']) {
		const setup = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'setups', `${name}.json`), 'utf8'));
		const runs = async s => {
			const out = {};
			for (const labeled of [false, true]) out[labeled] = (await raidSim(url, s, { iterations, seed: 99000, allValues: true, labeled })).player.dps.allValues;
			return out;
		};
		const base = await runs(setup);
		const agree = (a, b) => `${mean(a).toFixed(2)} / ${mean(b).toFixed(2)}  (${((mean(a) - mean(b)) / Math.sqrt((variance(a) + variance(b)) / iterations)).toFixed(1)} standard errors apart)`;
		console.log(`${name}: DPS without and with labeled dice ${agree(base.false, base.true)}`);
		for (let i = 0; i < Number(values.swaps); i++) {
			const [slot, itemType] = slotTypes[i % slotTypes.length];
			const options = pool.filter(item => item.type === itemType);
			const item = options[random(options.length)];
			const swapped = structuredClone(setup);
			const player = swapped.raid.parties[0].players[0];
			player.equipment.items[slot] = { ...player.equipment.items[slot], id: item.id };
			player.database.items.push(item);
			const other = await runs(swapped);
			const spread = labeled => variance(other[labeled].map((value, k) => value - base[labeled][k]));
			const gain = labeled => mean(other[labeled]) - mean(base[labeled]);
			const ratio = spread(false) / spread(true);
			const apart = (gain(false) - gain(true)) / Math.sqrt((spread(false) + spread(true)) / iterations);
			ratios.push(ratio);
			console.log(`  ${item.name.padEnd(34)} gain ${gain(false).toFixed(2).padStart(7)} / ${gain(true).toFixed(2).padStart(7)} DPS (${apart.toFixed(1).padStart(4)} SE apart)  spread ${Math.sqrt(spread(false)).toFixed(1)} / ${Math.sqrt(spread(true)).toFixed(1)}  ${ratio.toFixed(2)}x fewer iterations`);
		}
	}
	ratios.sort((a, b) => a - b);
	console.log(`median ${ratios[Math.floor(ratios.length / 2)].toFixed(2)}x fewer iterations (${ratios[0].toFixed(2)}x to ${ratios.at(-1).toFixed(2)}x)`);
	process.exit(0);
})();
