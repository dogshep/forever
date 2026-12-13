#!/usr/bin/env node
// Finds the best fury warrior gear. With no arguments it opens the page. See README.md.
'use strict';
const path = require('path');
const { parseArgs } = require('util');
const { GameData } = require('./lib/data');
const { Sources, Wowhead } = require('./lib/sources');
const { Engine, ENGINE_DIR, simVersion } = require('./lib/engine');
const { downloadedSim, newerFirst, updateSim } = require('./lib/update');
const { useProtoDir } = require('./lib/proto');
const { Finder } = require('./lib/finder');
const { printReport } = require('./lib/report');
const { serve } = require('./lib/server');

const USAGE = `Usage: node gear_finder.js [options]

  (no options)        open the page
  --run <profile>     search with a saved profile, or "default", and print the result
  --thorough          search longer and prove it more closely
  --threads <n>       sim on n threads (default: all but two)
  --port <n>          serve the page on this port (default: 3350)
  --no-open           do not open the browser
  --help              show this text`;

async function main() {
	const { values } = parseArgs({
		options: {
			run: { type: 'string' },
			thorough: { type: 'boolean', default: false },
			threads: { type: 'string' },
			port: { type: 'string', default: '3350' },
			'no-open': { type: 'boolean', default: false },
			help: { type: 'boolean', default: false },
		},
	});
	if (values.help) return console.log(USAGE);

	const own = await simVersion();
	const downloaded = [downloadedSim(ENGINE_DIR)].find(sim => sim && newerFirst(sim.version, own) < 0) ?? null;
	if (downloaded) useProtoDir(downloaded.protoDir);
	const data = new GameData(downloaded ?? {});
	const wowhead = new Wowhead(path.join(ENGINE_DIR, 'wowhead.json'));
	const sources = new Sources(data, wowhead.results);
	const threads = values.threads ? Math.max(1, Number(values.threads) || 1) : undefined;
	const version = downloaded?.version ?? own;
	const finder = new Finder({
		data,
		sources,
		wowhead,
		version,
		directory: __dirname,
		startEngine: options => Engine.start({ threads, downloaded, ...options }),
		update: onStage => updateSim({ engineDir: ENGINE_DIR, current: version, onStage }),
	});
	process.on('exit', () => finder.close());
	for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));

	if (values.run !== undefined) {
		const profile = values.run === 'default' ? {} : finder.loadProfile(values.run);
		let stage = '';
		const report = await finder.run({
			profile,
			mode: values.thorough ? 'thorough' : 'quick',
			onProgress: progress => {
				if (progress.stage && progress.stage !== stage) process.stderr.write(`${progress.styleName ? `${progress.styleName}: ` : ''}${(stage = progress.stage)}\n`);
			},
		});
		console.log(printReport(report));
		process.exit(0);
	}
	const url = await serve({ finder, port: Number(values.port), webDir: path.join(__dirname, 'web') });
	console.log(`Gear finder: ${url}\nPress Ctrl+C to stop it.`);
	if (!values['no-open']) {
		const { spawn } = require('child_process');
		const [command, args] = { win32: ['cmd', ['/c', 'start', '', url]], darwin: ['open', [url]] }[process.platform] ?? ['xdg-open', [url]];
		spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
	}
}

main().catch(error => {
	console.error(error.message);
	process.exit(1);
});
