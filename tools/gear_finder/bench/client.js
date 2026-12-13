// Posts one request to a sim engine and times it.
'use strict';
const http = require('http');
const { encode, decode } = require('../lib/proto');

const agent = new http.Agent({ keepAlive: true });

function post(base, route, body) {
	return new Promise((resolve, reject) => {
		const request = http.request(base + route, { method: 'POST', agent, headers: { 'Content-Type': 'application/x-protobuf', 'Content-Length': body.length } }, response => {
			const chunks = [];
			response.on('data', chunk => chunks.push(chunk));
			response.on('end', () => {
				const bytes = Buffer.concat(chunks);
				if (response.statusCode !== 200) reject(new Error(`${route}: HTTP ${response.statusCode} ${bytes.toString('utf8').slice(0, 300)}`));
				else resolve(bytes);
			});
		});
		request.on('error', reject);
		request.end(body);
	});
}

// Starts an async run and polls it to its final message.
let nextId = 0;
async function runAsync(base, route, body) {
	const requestId = `bench-${process.pid}-${nextId++}`;
	const { progressId } = decode('AsyncAPIResult', await post(base, `${route}?requestId=${requestId}`, body));
	const poll = encode('AsyncAPIResult', { progressId });
	for (;;) {
		const progress = decode('ProgressMetrics', await post(base, '/asyncProgress', poll));
		if (progress.finalRaidResult || progress.finalBulkSimResult) return progress;
		await new Promise(resolve => setTimeout(resolve, 5));
	}
}

// A fixed-count run of `setup` on every core, every iteration at a seed the request's own seed decides.
async function raidSim(base, setup, { iterations, seed, allValues = false, labeled = false }) {
	const request = structuredClone(setup);
	request.simOptions = { iterations, randomSeed: String(seed), saveAllValues: allValues, useLabeledRands: labeled };
	const body = encode('RaidSimRequest', request);
	const start = process.hrtime.bigint();
	const { finalRaidResult: result } = await runAsync(base, '/raidSimAsync', body);
	const seconds = Number(process.hrtime.bigint() - start) / 1e9;
	if (result.error) throw new Error(result.error.message);
	return { seconds, result, player: result.raidMetrics.parties[0].players[0] };
}

module.exports = { post, runAsync, raidSim };
