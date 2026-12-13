// Serves the page and its requests, to this computer only.
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');

const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const MOST_BYTES = 20 * 1024 * 1024;

function readBody(request) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		request.on('data', chunk => {
			size += chunk.length;
			if (size > MOST_BYTES) reject(new Error('That is too large'));
			else chunks.push(chunk);
		});
		request.on('error', reject);
		request.on('end', () => {
			try {
				resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
			} catch {
				reject(new Error('The request is not JSON'));
			}
		});
	});
}

/** Starts the page's server and returns its address. A taken port moves it to the next free one. */
async function serve({ finder, port, webDir }) {
	const listeners = new Set();
	let progress = null;
	const tell = (event, body) => {
		for (const response of listeners) response.write(`event: ${event}\ndata: ${JSON.stringify(body)}\n\n`);
	};

	const start = ({ profile, mode }) => {
		const began = Date.now();
		progress = { stage: 'Starting', iterations: {}, began };
		let told = 0;
		finder
			.run({
				profile,
				mode: mode === 'thorough' ? 'thorough' : 'quick',
				onProgress: ({ stage, style, styleName, iterations }) => {
					if (stage) Object.assign(progress, { stage, styleName });
					if (iterations) progress.iterations[style] = iterations;
					if (!stage && Date.now() - told < 250) return;
					told = Date.now();
					tell('progress', { ...progress, seconds: (Date.now() - began) / 1000 });
				},
			})
			.then(report => tell('done', report))
			.catch(error => tell(error.name === 'Aborted' ? 'stopped' : 'failed', { message: error.message }))
			.finally(() => (progress = null));
	};

	const routes = {
		'GET /api/state': () => finder.state(),
		'POST /api/sources': ({ profile }) => finder.sourceTree(profile),
		'POST /api/items': ({ text, ids, profile }) => (ids ? finder.itemsById(ids, profile) : finder.findItems(text ?? '', profile)),
		'POST /api/profile': ({ name }) => finder.loadProfile(name),
		'POST /api/profile/save': ({ name, profile }) => {
			finder.saveProfile(name, profile);
			return { profiles: finder.profiles() };
		},
		'POST /api/profile/delete': ({ name }) => {
			finder.deleteProfile(name);
			return { profiles: finder.profiles() };
		},
		'POST /api/run': body => {
			if (progress) throw new Error('A search is already running');
			start(body);
			return {};
		},
		'POST /api/stop': () => {
			finder.stop();
			return {};
		},
		'POST /api/character': ({ text }) => finder.importCharacter(text),
		'POST /api/character/clear': () => {
			finder.clearCharacter();
			return {};
		},
		'POST /api/wowhead': ({ profile }) => finder.lookUpSources(profile, (done, total) => tell('wowhead', { done, total })),
		'POST /api/update': () => finder.updateSim(stage => tell('update', { stage })),
	};

	const server = http.createServer(async (request, response) => {
		const { host = '', origin } = request.headers;
		const here = `127.0.0.1:${server.address().port}`;
		const send = (status, body) => {
			response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
			response.end(JSON.stringify(body));
		};
		// Another site's page can reach this address through the browser, so only this page's own requests are answered.
		if (![here, here.replace('127.0.0.1', 'localhost')].includes(host) || (origin && origin !== `http://${host}`)) return send(403, { message: 'Not from here' });
		const { pathname } = new URL(request.url, `http://${host}`);
		if (request.method === 'GET' && FILES[pathname]) {
			const [file, type] = FILES[pathname];
			response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
			return response.end(fs.readFileSync(path.join(webDir, file)));
		}
		if (request.method === 'GET' && pathname === '/api/events') {
			response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
			response.write(`event: hello\ndata: ${JSON.stringify(progress && { ...progress, seconds: (Date.now() - progress.began) / 1000 })}\n\n`);
			listeners.add(response);
			return request.on('close', () => listeners.delete(response));
		}
		const route = routes[`${request.method} ${pathname}`];
		if (!route) return send(404, { message: 'Not found' });
		try {
			if (request.method === 'POST' && !request.headers['content-type']?.startsWith('application/json')) return send(415, { message: 'Send JSON' });
			send(200, await route(request.method === 'POST' ? await readBody(request) : {}));
		} catch (error) {
			send(400, { message: error.message });
		}
	});

	for (let at = port; ; at++) {
		try {
			await new Promise((resolve, reject) => server.once('error', reject).listen(at, '127.0.0.1', resolve));
			return `http://127.0.0.1:${at}/`;
		} catch (error) {
			if (error.code !== 'EADDRINUSE' || at >= port + 20) throw error;
		}
	}
}

module.exports = { serve };
