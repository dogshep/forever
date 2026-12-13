'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { updateSim, downloadedSim, newerFirst } = require('../lib/update');

const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gear-finder-'));

// A stand-in for GitHub with one release whose archive holds a file named as the sim.
function release(version, { digest } = {}) {
	const dir = temporary();
	fs.writeFileSync(path.join(dir, 'wowsimforever.exe'), 'sim');
	execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', 'sim.zip', 'wowsimforever.exe'], { cwd: dir });
	const archive = fs.readFileSync(path.join(dir, 'sim.zip'));
	const sha = digest ?? crypto.createHash('sha256').update(archive).digest('hex');
	const asked = [];
	const get = async (url, { headers }) => {
		asked.push({ url, agent: headers['User-Agent'] });
		const answer = url.includes('/releases/latest')
			? JSON.stringify({ tag_name: version, assets: [{ name: 'wowsimforever_windows_amd64.zip', digest: `sha256:${sha}` }] })
			: url.includes('/contents/proto')
				? JSON.stringify([{ name: 'api.proto' }, { name: '../escape.proto' }])
				: url.endsWith('.zip')
					? archive
					: 'file';
		return new Response(answer);
	};
	return { get, asked };
}

const windows = { skip: process.platform !== 'win32' };

test('an update brings the exe, the items and the messages of one version', windows, async () => {
	const engineDir = temporary();
	const { get, asked } = release('v1.0.50');
	assert.deepEqual(await updateSim({ engineDir, current: 'v1.0.48', get }), { version: 'v1.0.50', updated: true });
	const sim = downloadedSim(engineDir);
	assert.equal(sim.version, 'v1.0.50');
	assert.equal(fs.readFileSync(sim.exe, 'utf8'), 'sim');
	assert.deepEqual(fs.readdirSync(sim.protoDir), ['api.proto']);
	assert.ok(asked.every(({ agent }) => agent === 'gear-finder'));
	assert.ok(asked.filter(({ url }) => url.includes('raw.')).every(({ url }) => url.includes('/v1.0.50/')));
});

test('a download that does not match its checksum is not kept', windows, async () => {
	const engineDir = temporary();
	await assert.rejects(updateSim({ engineDir, current: 'v1.0.48', get: release('v1.0.50', { digest: '0'.repeat(64) }).get }), /checksum/);
	assert.equal(downloadedSim(engineDir), null);
});

test('the newest version is left alone', windows, async () => {
	const { get, asked } = release('v1.0.48');
	assert.deepEqual(await updateSim({ engineDir: temporary(), current: 'v1.0.48', get }), { version: 'v1.0.48', updated: false });
	assert.equal(asked.length, 1);
});

test('versions sort by number', () => {
	assert.deepEqual(['v1.0.9', 'v1.0.10', 'v1.1.0', 'v0.9.9'].sort(newerFirst), ['v1.1.0', 'v1.0.10', 'v1.0.9', 'v0.9.9']);
});
