// The sim engine: the fast build of this checkout, or the official exe when that build fails. Both answer the same
// requests.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');
const { encode, decode } = require('./proto');
const { REPO_DIR } = require('./data');

const run = promisify(execFile);
const ENGINE_DIR = path.join(__dirname, '..', '.engine');
const EXE = process.platform === 'win32' ? '.exe' : '';
const FAST_EXE = path.join(ENGINE_DIR, `gearfinder${EXE}`);
const STAMP_FILE = path.join(ENGINE_DIR, 'gearfinder.json');
const BUILT_FROM = ['sim', 'proto', 'cmd/gearfinder', 'go.mod', 'go.sum'];

const git = async (...args) => (await run('git', ['-C', REPO_DIR, ...args], { maxBuffer: 1 << 28 })).stdout.trim();

// Names the state of the files the engine is built from, uncommitted edits included.
async function sourceStamp() {
	const files = await git('ls-files', '-s', '--', ...BUILT_FROM);
	const edits = await git('diff', 'HEAD', '--', ...BUILT_FROM);
	return crypto
		.createHash('sha256')
		.update(files + edits)
		.digest('hex');
}

// The tools in .engine come first. GOAMD64=v2 keeps the floats the same as the official build's.
function buildEnvironment() {
	const env = { ...process.env, CGO_ENABLED: '0', GOAMD64: 'v2', GOTELEMETRY: 'off' };
	const tools = ['go', 'protoc'].map(tool => path.join(ENGINE_DIR, tool, 'bin')).concat(path.join(ENGINE_DIR, 'bin'));
	const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
	env[pathKey] = [...tools.filter(dir => fs.existsSync(dir)), env[pathKey]].join(path.delimiter);
	if (fs.existsSync(path.join(ENGINE_DIR, 'go'))) {
		Object.assign(env, { GOROOT: path.join(ENGINE_DIR, 'go'), GOPATH: path.join(ENGINE_DIR, 'gopath'), GOCACHE: path.join(ENGINE_DIR, 'gocache'), GOENV: 'off', GOTOOLCHAIN: 'local' });
	}
	return { env, go: [...tools.map(dir => path.join(dir, `go${EXE}`)), 'go'].find(file => file === 'go' || fs.existsSync(file)) };
}

async function simVersion() {
	return (await git('describe', '--tags', '--abbrev=0', '--match', 'v*')) || 'development';
}

/** Builds the fast engine unless it is already built from these sources. */
async function buildFastEngine(log) {
	const stamp = await sourceStamp();
	const built = fs.existsSync(STAMP_FILE) ? JSON.parse(fs.readFileSync(STAMP_FILE, 'utf8')) : {};
	if (built.stamp === stamp && fs.existsSync(FAST_EXE)) return;
	log('Building the sim engine. This takes a minute or two.');
	const { env, go } = buildEnvironment();
	const options = { cwd: REPO_DIR, env, maxBuffer: 1 << 26 };
	const protos = fs.readdirSync(path.join(REPO_DIR, 'proto')).filter(file => file.endsWith('.proto'));
	await run('protoc', ['-I=./proto', '--go_out=./sim/core', ...protos.map(file => `proto/${file}`)], options);
	await run(go, ['build', '-trimpath', '-ldflags', `-s -w -X main.Version=${await simVersion()}`, '-o', FAST_EXE, './cmd/gearfinder'], options);
	fs.writeFileSync(STAMP_FILE, JSON.stringify({ stamp }));
}

/** The exe to run, with the arguments it takes. */
async function findEngine(downloaded, log) {
	const official = { kind: 'official', args: ['-launch=false', '-nvc'] };
	if (downloaded) return { ...official, exe: downloaded.exe, version: downloaded.version };
	const version = await simVersion();
	try {
		await buildFastEngine(log);
		return { exe: FAST_EXE, kind: 'fast', version, args: ['-until-stdin-closes'] };
	} catch (error) {
		const exe = path.join(ENGINE_DIR, 'official', version, `wowsimforever${EXE}`);
		const reason = String(error.stderr || error.message).split('\n')[0];
		if (!fs.existsSync(exe)) throw new Error(`The sim engine did not build: ${reason}`);
		log(`The fast engine did not build, so the slower official one runs: ${reason}`);
		return { ...official, exe, version };
	}
}

const freePort = () =>
	new Promise((resolve, reject) => {
		const server = net.createServer();
		server.on('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address();
			server.close(() => resolve(port));
		});
	});

class Aborted extends Error {
	constructor() {
		super('Stopped');
		this.name = 'Aborted';
	}
}

class Engine {
	#agent = new http.Agent({ keepAlive: true });
	#waiting = [];
	#running = 0;

	constructor({ base, threads, child = null, kind = 'fast', version = '' }) {
		Object.assign(this, { base, threads, child, kind, version });
	}

	/** @param downloaded a sim from lib/update.js to run in place of this checkout's */
	static async start({ threads = Math.max(1, os.cpus().length - 2), downloaded = null, log = () => {} } = {}) {
		const { exe, kind, version, args } = await findEngine(downloaded, log);
		const host = `127.0.0.1:${await freePort()}`;
		const child = spawn(exe, [...args, '-host', host], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, GOMAXPROCS: String(threads) } });
		const engine = new Engine({ base: `http://${host}`, threads, child, kind, version });
		let exited = null;
		child.on('error', error => (exited = error.message));
		child.on('exit', code => (exited ??= `exit code ${code}`));
		for (let attempt = 0; attempt < 150; attempt++) {
			if (exited) throw new Error(`The sim engine stopped at its start: ${exited}`);
			try {
				await engine.#post('/abortById', encode('AbortRequest', { requestId: 'none' }));
				return engine;
			} catch {
				await new Promise(resolve => setTimeout(resolve, 100));
			}
		}
		engine.stop();
		throw new Error('The sim engine did not answer');
	}

	get running() {
		return this.child !== null && this.child.exitCode === null && !this.child.killed;
	}

	stop() {
		this.#agent.destroy();
		this.child?.kill();
	}

	#post(route, body) {
		return new Promise((resolve, reject) => {
			const headers = { 'Content-Type': 'application/x-protobuf', 'Content-Length': body.length };
			const request = http.request(this.base + route, { method: 'POST', agent: this.#agent, headers }, response => {
				const chunks = [];
				response.on('data', chunk => chunks.push(chunk));
				response.on('error', reject);
				response.on('end', () => {
					const bytes = Buffer.concat(chunks);
					if (response.statusCode === 200) resolve(bytes);
					else reject(new Error(`Sim engine ${route}: HTTP ${response.statusCode} ${bytes.toString('utf8').slice(0, 300)}`));
				});
			});
			request.on('error', reject);
			request.end(body);
		});
	}

	// Runs at most one single-thread request for each thread at a time.
	async #onThread(task, signal) {
		if (this.#running >= this.threads) await new Promise(resolve => this.#waiting.push(resolve));
		this.#running++;
		try {
			if (signal?.aborted) throw new Aborted();
			return await task();
		} finally {
			this.#running--;
			this.#waiting.shift()?.();
		}
	}

	/** Sims one set on one thread. */
	raidSim(request, { signal } = {}) {
		return this.#onThread(async () => {
			const result = decode('RaidSimResult', await this.#post('/raidSim', encode('RaidSimRequest', request)));
			if (result.error) throw new Error(`Sim error: ${result.error.message.split('\n')[0]}`);
			return result.raidMetrics.parties[0].players[0];
		}, signal);
	}

	computeStats(raid, encounter) {
		return this.#onThread(async () => {
			const result = decode('ComputeStatsResult', await this.#post('/computeStats', encode('ComputeStatsRequest', { raid, encounter, skipRotation: true })));
			if (result.errorResult) throw new Error(`Sim error: ${result.errorResult.split('\n')[0]}`);
			return result.raidStats.parties[0].players[0];
		});
	}
}

module.exports = { Engine, Aborted, ENGINE_DIR, simVersion };
