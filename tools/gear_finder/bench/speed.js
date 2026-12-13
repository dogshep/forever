// Iterations per second of each engine on both fury setups, the engines taking turns.
//   node bench/speed.js official=http://localhost:3391 fast=http://localhost:3393 [--iterations 20000] [--runs 5]
'use strict';
const path = require('path');
const { parseArgs } = require('util');
const { raidSim } = require('./client');

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { iterations: { type: 'string', default: '20000' }, runs: { type: 'string', default: '5' }, labeled: { type: 'boolean', default: false } },
});
const engines = positionals.map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]);
const iterations = Number(values.iterations);
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

(async () => {
	for (const setupName of ['dual_wield', 'two_handed']) {
		const setup = require(path.join(__dirname, '..', 'setups', `${setupName}.json`));
		const speeds = new Map(engines.map(([name]) => [name, []]));
		const dps = new Map();
		for (const [name, url] of engines) await raidSim(url, setup, { iterations: 2000, seed: 1 });
		for (let run = 0; run < Number(values.runs); run++) {
			for (const [name, url] of engines) {
				const { seconds, player } = await raidSim(url, setup, { iterations, seed: 1000 + run, labeled: values.labeled });
				speeds.get(name).push(iterations / seconds);
				dps.set(name, player.dps.avg);
			}
		}
		console.log(setupName);
		const first = median(speeds.get(engines[0][0]));
		for (const [name] of engines) {
			const list = speeds.get(name);
			console.log(
				`  ${name.padEnd(14)} ${median(list).toFixed(0).padStart(7)} it/s  (${Math.min(...list).toFixed(0)}-${Math.max(...list).toFixed(0)})  x${(median(list) / first).toFixed(3)}  DPS ${dps.get(name).toFixed(4)}`,
			);
		}
	}
	process.exit(0);
})();
