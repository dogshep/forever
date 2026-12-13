// Iterations per second of one CPU core per engine build, the best of several turns, so other programs on the PC
// disturb it little. Starts each build itself, held to one thread.
//   node bench/core.js .engine/base.exe .engine/fast.exe [--iterations 1500] [--runs 8] [--env GOGC=400]
'use strict';
const path = require('path');
const { spawn } = require('child_process');
const { parseArgs } = require('util');
const { raidSim } = require('./client');

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { iterations: { type: 'string', default: '1500' }, runs: { type: 'string', default: '8' }, setup: { type: 'string', multiple: true, default: ['dual_wield', 'two_handed'] } },
});
const iterations = Number(values.iterations);

(async () => {
	const engines = positionals.map((exe, index) => {
		const port = 3450 + index;
		const child = spawn(path.resolve(exe), ['-host', `localhost:${port}`], { windowsHide: true, stdio: 'ignore', env: { ...process.env, GOMAXPROCS: '1' } });
		return { name: path.basename(exe, '.exe'), url: `http://localhost:${port}`, child };
	});
	try {
		await new Promise(resolve => setTimeout(resolve, 1500));
		for (const setupName of values.setup) {
			const setup = require(path.join(__dirname, '..', 'setups', `${setupName}.json`));
			const best = engines.map(() => 0);
			for (let run = 0; run <= Number(values.runs); run++) {
				for (const [index, { url }] of engines.entries()) {
					const { seconds } = await raidSim(url, setup, { iterations, seed: 500 });
					if (run > 0) best[index] = Math.max(best[index], iterations / seconds);
				}
			}
			console.log(`${setupName.padEnd(11)} ${engines.map(({ name }, i) => `${name} ${best[i].toFixed(0)} (x${(best[i] / best[0]).toFixed(3)})`).join('   ')}`);
		}
	} finally {
		for (const { child } of engines) child.kill();
	}
	process.exit(0);
})();
