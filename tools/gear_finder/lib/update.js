// Gets a newer sim than this checkout's: the official exe with the item data and message definitions of its version.
// They go into .engine, and the checkout stays as it is.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const run = promisify(execFile);
const REPO = 'wowsims/forever';
const HEADERS = { 'User-Agent': 'gear-finder' };
const ASSET = 'wowsimforever_windows_amd64.zip';
const EXE = 'wowsimforever.exe';
const DATABASE = 'assets/database/db.json';
const MISSING_EFFECTS = 'ui/sim/constants/missing_effects_auto_gen.ts';
const VERSION = /^v\d+\.\d+\.\d+$/;

const numbers = version => version.slice(1).split('.').map(Number);

/** Sorts versions such as v1.0.48 with the newest first. */
function newerFirst(a, b) {
	const [x, y] = [numbers(a), numbers(b)];
	return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
}

const files = dir => ({ exe: path.join(dir, EXE), dbFile: path.join(dir, 'db.json'), missingFile: path.join(dir, 'missing_effects.ts'), protoDir: path.join(dir, 'proto') });

/** The newest complete update in .engine as {version, exe, dbFile, missingFile, protoDir}, or null. */
function downloadedSim(engineDir) {
	const root = path.join(engineDir, 'official');
	if (!fs.existsSync(root)) return null;
	for (const version of fs.readdirSync(root).filter(name => VERSION.test(name)).sort(newerFirst)) {
		const found = files(path.join(root, version));
		if (Object.values(found).every(file => fs.existsSync(file))) return { version, ...found };
	}
	return null;
}

/**
 * Downloads the newest official sim unless it is already here. Returns {version, updated}.
 * @param current the version in use
 */
async function updateSim({ engineDir, current, onStage = () => {}, get = fetch }) {
	if (process.platform !== 'win32') throw new Error('Updating works on Windows only. Elsewhere, merge the newest wowsims/forever into this checkout.');
	const read = async url => {
		const response = await get(url, { headers: HEADERS });
		if (!response.ok) throw new Error(`${new URL(url).host} answered HTTP ${response.status}`);
		return Buffer.from(await response.arrayBuffer());
	};
	onStage('Looking for a newer sim');
	const release = JSON.parse(await read(`https://api.github.com/repos/${REPO}/releases/latest`));
	const version = release.tag_name;
	if (!VERSION.test(version)) throw new Error(`The newest release has an unexpected name: ${version}`);
	if (newerFirst(version, current) >= 0) return { version: current, updated: false };
	const asset = release.assets.find(({ name }) => name === ASSET);
	const digest = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1];
	if (!digest) throw new Error(`Release ${version} has no Windows sim with a checksum`);

	onStage(`Downloading sim ${version}`);
	const archive = await read(`https://github.com/${REPO}/releases/download/${version}/${ASSET}`);
	if (crypto.createHash('sha256').update(archive).digest('hex') !== digest) throw new Error('The download does not match its checksum, so it was not kept');

	onStage(`Downloading the items of ${version}`);
	const raw = file => read(`https://raw.githubusercontent.com/${REPO}/${version}/${file}`);
	const listing = JSON.parse(await read(`https://api.github.com/repos/${REPO}/contents/proto?ref=${version}`));
	const protos = listing.map(({ name }) => name).filter(name => /^\w+\.proto$/.test(name));

	const dir = path.join(engineDir, 'official', version);
	const target = files(dir);
	fs.mkdirSync(target.protoDir, { recursive: true });
	const zip = path.join(dir, ASSET);
	fs.writeFileSync(zip, archive);
	await run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir]);
	fs.rmSync(zip);
	const unpacked = fs.readdirSync(dir).find(name => /^wowsimforever.*\.exe$/.test(name));
	if (!unpacked) throw new Error('The download has no sim in it');
	if (unpacked !== EXE) fs.renameSync(path.join(dir, unpacked), target.exe);
	await Promise.all(protos.map(async name => fs.writeFileSync(path.join(target.protoDir, name), await raw(`proto/${name}`))));
	fs.writeFileSync(target.missingFile, await raw(MISSING_EFFECTS));
	// Last, as an update without its items does not count as one.
	fs.writeFileSync(target.dbFile, await raw(DATABASE));
	return { version, updated: true };
}

module.exports = { updateSim, downloadedSim, newerFirst };
