// The gear finder's page: filters on the left, the last search's result on the right.

const $ = selector => document.querySelector(selector);

/** An element with properties, then children. Text goes in as text, never as markup. */
function h(tag, props = {}, ...children) {
	const element = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (value === undefined || value === null || value === false) continue;
		if (key.startsWith('on')) element.addEventListener(key.slice(2).toLowerCase(), value);
		else if (key === 'class') element.className = value;
		else if (key in element && typeof value !== 'string') element[key] = value;
		else element.setAttribute(key, value === true ? '' : value);
	}
	element.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
	return element;
}

async function call(route, body) {
	const options = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
	const response = await fetch(route, options);
	const answer = await response.json();
	if (!response.ok) throw new Error(answer.message);
	return answer;
}

let toastTimer;
function toast(message) {
	$('#toast').textContent = message;
	$('#toast').classList.add('show');
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4000);
}

const guard =
	action =>
	async (...args) => {
		try {
			await action(...args);
		} catch (error) {
			toast(error.message);
		}
	};

const PROFILE_KEY = 'gear-finder-profile';
const MODE_KEY = 'gear-finder-mode';
let state;
let profile;
let mode = localStorage.getItem(MODE_KEY) ?? 'quick';
let shownStyle = null;
let progress = null;
let problem = null;
let searched = null;
const open = new Set(['raid', 'section:sources']);
const known = new Map(); // item id to what the server says of it

const button = (label, onClick, props = {}) => h('button', { type: 'button', onClick, ...props }, label);
const quiet = (...text) => h('p', { class: 'quiet' }, ...text);

// --- Profile changes ---

const filtersOf = ({ name, ...filters }) => JSON.stringify(filters);

function change(update) {
	update();
	localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
	drawFilters();
	drawResults();
	refreshSources();
}

const toggled = (list, value, on = !list.includes(value)) => {
	const without = list.filter(entry => entry !== value);
	return on ? [...without, value] : without;
};

const baseName = item => item.plainName ?? item.name;
const isBanned = item => profile.bannedItems.includes(item.id) || profile.bannedNames.includes(baseName(item));
const isOwned = item => profile.owned.includes(item.id);

// An item picked from the result is named in the lists on the left without asking the server for it.
function remember(item) {
	if (!known.has(item.id)) known.set(item.id, { ...item, name: baseName(item) });
}

const ban = item =>
	change(() => {
		remember(item);
		const banned = isBanned(item);
		profile.bannedItems = toggled(profile.bannedItems, item.id, !banned);
		if (banned) profile.bannedNames = toggled(profile.bannedNames, baseName(item), false);
		else for (const [slot, lock] of Object.entries(profile.locks)) if (lock.id === item.id) delete profile.locks[slot];
	});

const own = item =>
	change(() => {
		remember(item);
		profile.owned = toggled(profile.owned, item.id);
	});

const lockedSlot = item => Object.entries(profile.locks).find(([, lock]) => lock.id === item.id)?.[0];

const lock = (item, slot) =>
	change(() => {
		remember(item);
		if (profile.locks[slot]?.id === item.id) delete profile.locks[slot];
		else profile.locks[slot] = { id: item.id, suffix: item.suffix ?? 0 };
	});

// --- Sources ---

let sourceInfo = null;
let sourceTurn = 0;
let refreshTimer;

function refreshSources() {
	clearTimeout(refreshTimer);
	refreshTimer = setTimeout(
		guard(async () => {
			const turn = ++sourceTurn;
			const answer = await call('/api/sources', { profile });
			if (turn !== sourceTurn) return;
			sourceInfo = answer;
			drawTree();
		}),
		120,
	);
}

const parents = key => {
	const parts = key.split('/');
	return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'));
};
const isOff = key => [...parents(key), key].some(part => profile.sourcesOff.includes(part));

function findNode(nodes, key) {
	for (const node of nodes) {
		if (node.key === key) return node;
		if (key.startsWith(`${node.key}/`)) return findNode(node.children, key);
	}
	return null;
}

// Only what is off is listed. Turning one place on under a kind that is off turns the kind on and lists the others.
function toggleSource(key) {
	const off = isOff(key);
	let list = profile.sourcesOff.filter(entry => entry !== key && !entry.startsWith(`${key}/`));
	if (!off) list.push(key);
	const path = [...parents(key), key];
	path.slice(0, -1).forEach((parent, depth) => {
		if (!off || !list.includes(parent)) return;
		const others = findNode(sourceInfo.tree, parent).children.map(child => child.key);
		list = list.filter(entry => entry !== parent).concat(others.filter(other => other !== path[depth + 1]));
	});
	change(() => {
		profile.sourcesOff = list;
	});
}

function treeNode(node) {
	const off = isOff(node.key);
	const unfolded = open.has(node.key);
	const box = h('input', { type: 'checkbox', checked: !off, onChange: () => toggleSource(node.key) });
	box.indeterminate = !off && profile.sourcesOff.some(entry => entry.startsWith(`${node.key}/`));
	const fold = () => {
		if (unfolded) open.delete(node.key);
		else open.add(node.key);
		drawTree();
	};
	return h(
		'li',
		{},
		h(
			'div',
			{},
			button('›', fold, {
				class: node.children.length ? 'fold' : 'fold none',
				'aria-expanded': String(unfolded),
				'aria-label': `Show what is in ${node.name}`,
			}),
			h('label', { class: 'check' }, box, node.name),
			h('span', { class: 'count' }, node.count.toLocaleString()),
		),
		unfolded && node.children.length ? h('ul', {}, node.children.map(treeNode)) : null,
	);
}

function drawTree() {
	const place = $('#sources');
	if (!place || !sourceInfo) return;
	const { tree, allowed, unknown } = sourceInfo;
	const lookUp = guard(async event => {
		event.target.disabled = true;
		const { looked, found } = await call('/api/wowhead', { profile });
		toast(`Looked up ${looked} items. ${found} of the unknown ones now have a source.`);
		refreshSources();
	});
	place.replaceChildren(
		h('ul', { class: 'tree' }, tree.map(treeNode)),
		quiet(`${allowed.toLocaleString()} items pass all filters. An item stays while one of its sources is on.`),
		...(unknown > 0 ? [button('Look up unknown sources on Wowhead', lookUp), quiet(`Asks Wowhead about ${unknown.toLocaleString()} items by their id, once.`)] : []),
	);
}

// --- Items ---

const itemLink = item =>
	h('a', { class: `item q${item.quality}`, href: `https://www.wowhead.com/forever/item=${item.id}`, target: '_blank', rel: 'noreferrer' }, item.name);

function toggleButton(on, [offLabel, onLabel], onClick, title) {
	return button(on ? onLabel : offLabel, onClick, { class: on ? 'small on' : 'small', 'aria-pressed': String(on), title });
}

function itemActions(item, slots) {
	const at = lockedSlot(item);
	const single = at !== undefined || slots.length === 1;
	return h(
		'div',
		{ class: 'actions' },
		toggleButton(isBanned(item), ['Ban', 'Banned'], () => ban(item)),
		single
			? toggleButton(at !== undefined, ['Lock', 'Locked'], () => lock(item, at ?? slots[0]))
			: slots.map(slot => button(`Lock: ${state.slots[slot]}`, () => lock(item, slot), { class: 'small' })),
		toggleButton(isOwned(item), ['Own', 'Owned'], () => own(item), 'Allowed whatever its source'),
	);
}

let searchText = '';
let searchTurn = 0;

const drawFound = guard(async () => {
	const turn = ++searchTurn;
	const items = searchText.trim() ? await call('/api/items', { text: searchText, profile }) : [];
	if (turn !== searchTurn || !$('#found')) return;
	for (const item of items) known.set(item.id, item);
	const line = item => `${item.slotName}, item level ${item.ilvl}. ${item.out ? `Filtered out: ${item.out.toLowerCase()}.` : item.sources[0]}`;
	$('#found').replaceChildren(
		...items.map(item => h('div', {}, h('div', {}, itemLink(item)), quiet(line(item)), itemActions(item, item.slots))),
		...(searchText.trim() && !items.length ? [quiet('No item has that name.')] : []),
	);
});

function pickedItems() {
	const row = (id, note, remove, extra) => {
		const item = known.get(id);
		return h(
			'div',
			{ class: 'row' },
			item ? itemLink(item) : `Item ${id}`,
			note && h('span', { class: 'quiet' }, note),
			extra,
			button('Remove', () => change(remove), { class: 'link' }),
		);
	};
	const banEveryVersion = id =>
		button(
			'Ban every version',
			() =>
				change(() => {
					profile.bannedItems = toggled(profile.bannedItems, id, false);
					profile.bannedNames = toggled(profile.bannedNames, known.get(id).name, true);
				}),
			{ class: 'link' },
		);
	const unban = id => () => {
		profile.bannedItems = toggled(profile.bannedItems, id, false);
	};
	const unbanName = name => () => {
		profile.bannedNames = toggled(profile.bannedNames, name, false);
	};
	const unlock = slot => () => {
		delete profile.locks[slot];
	};
	const disown = id => () => {
		profile.owned = toggled(profile.owned, id, false);
	};
	const banned = [
		...profile.bannedItems.map(id => row(id, null, unban(id), known.has(id) && banEveryVersion(id))),
		...profile.bannedNames.map(name =>
			h('div', { class: 'row' }, name, h('span', { class: 'quiet' }, 'every version'), button('Remove', () => change(unbanName(name)), { class: 'link' })),
		),
	];
	const locked = Object.entries(profile.locks).map(([slot, { id }]) => row(id, state.slots[slot], unlock(slot)));
	const owned = profile.owned.map(id => row(id, null, disown(id)));
	return [
		['Banned', banned],
		['Locked', locked],
		['Owned', owned],
	]
		.filter(([, rows]) => rows.length)
		.map(([title, rows]) => h('div', { class: 'picked' }, h('h3', {}, title), rows));
}

async function loadPicked() {
	const ids = [...profile.bannedItems, ...profile.owned, ...Object.values(profile.locks).map(({ id }) => id)].filter(id => !known.has(id));
	if (!ids.length) return;
	for (const item of await call('/api/items', { ids, profile })) known.set(item.id, item);
	drawFilters();
}

// --- The filter panel ---

const check = (label, checked, onChange, props = {}) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onChange, ...props }), label);
const field = (label, control) => h('label', { class: 'field' }, label, control);

function pickList(value, options, onChange) {
	const items = options.map(([key, label]) => h('option', { value: String(key) }, label));
	const list = h('select', { onChange: event => onChange(event.target.value) }, items);
	list.value = String(value);
	return list;
}

function numberField(label, name) {
	const onChange = event =>
		change(() => {
			profile[name] = Number(event.target.value) || 0;
		});
	return field(label, h('input', { type: 'number', id: name, min: '0', max: '200', placeholder: 'any', value: String(profile[name] || ''), onChange }));
}

function checkRow(title, entries, isOn, onToggle) {
	return h('div', {}, quiet(title), h('div', { class: 'row' }, entries.map(([key, label]) => check(label, isOn(key), () => change(() => onToggle(key))))));
}

function section(key, title, ...body) {
	const onToggle = event => {
		if (event.target.open) open.add(`section:${key}`);
		else open.delete(`section:${key}`);
	};
	const details = h('details', { onToggle }, h('summary', {}, title), h('div', { class: 'body' }, body));
	details.open = open.has(`section:${key}`);
	return details;
}

function runPanel() {
	const main = progress
		? button('Stop the search', guard(() => call('/api/stop', {})), { class: 'primary' })
		: button('Find the best gear', guard(run), { class: 'primary' });
	const modeRadio = (value, label) => check(label, mode === value, () => setMode(value), { type: 'radio', name: 'mode' });
	return h(
		'div',
		{ class: 'run' },
		h('div', { class: 'row' }, main),
		h(
			'div',
			{ class: 'row' },
			modeRadio('quick', 'Quick'),
			modeRadio('thorough', 'Thorough'),
			h('span', { class: 'quiet' }, mode === 'quick' ? 'About 6 minutes for both styles' : 'About 35 minutes, finds smaller differences'),
		),
	);
}

function itemsSection() {
	const onInput = event => {
		searchText = event.target.value;
		drawFound();
	};
	return section(
		'items',
		'Ban, lock or own items',
		h('input', { type: 'search', id: 'item-search', placeholder: 'Item name', 'aria-label': 'Item name', value: searchText, onInput }),
		h('div', { id: 'found', class: 'found' }),
		pickedItems(),
	);
}

function limitsSection() {
	const phases = [
		[1, 'Only what is out now'],
		[2, 'Phase 2 as well'],
		[9, 'Everything in the data'],
	];
	const setPhase = value =>
		change(() => {
			profile.maxPhase = Number(value);
		});
	const setZone = value =>
		change(() => {
			profile.zone = Number(value);
		});
	return section(
		'limits',
		'Limits',
		field('Where the fight is', pickList(profile.zone, [[0, 'As the sim sets it (Hyjal Summit)'], ...state.zones], setZone)),
		quiet('Some items are stronger in certain kinds of places.'),
		field('Content phase', pickList(profile.maxPhase, phases, setPhase)),
		h('div', { class: 'row' }, numberField('Lowest item level', 'minIlvl'), numberField('Highest item level', 'maxIlvl')),
		checkRow(
			'Quality',
			Object.entries(state.qualities),
			quality => profile.qualities.includes(Number(quality)),
			quality => {
				profile.qualities = toggled(profile.qualities, Number(quality));
			},
		),
		checkRow(
			'Weapon types',
			Object.entries(state.weaponTypes),
			type => !profile.weaponTypesOff.includes(Number(type)),
			type => {
				profile.weaponTypesOff = toggled(profile.weaponTypesOff, Number(type));
			},
		),
		check('Random “of the …” items', profile.randomSuffixes, () =>
			change(() => {
				profile.randomSuffixes = !profile.randomSuffixes;
			}),
		),
	);
}

function characterSection() {
	const profession = index =>
		pickList(profile.professions[index] ?? '', [['', 'None'], ...state.professions.map(name => [name, name])], value =>
			change(() => {
				const chosen = [...profile.professions];
				chosen[index] = value;
				profile.professions = [...new Set(chosen.filter(Boolean))];
			}),
		);
	const setRace = value =>
		change(() => {
			profile.race = value;
		});
	const { character } = state;
	const imported = character && [
		h('p', {}, `Using your imported ${character.race} (${character.style.toLowerCase()}): its talents, buffs, food and rotation.`),
		button('Use the sim’s default character', guard(clearCharacter)),
	];
	const importer = [
		quiet('The sim’s raid-buffed fury warrior is used. To use your own, paste the text of the sim site’s Export > CLI.'),
		h('textarea', { id: 'export-text', rows: '3', 'aria-label': 'Text of the export' }),
		button('Import character', guard(importCharacter)),
	];
	return section(
		'character',
		'Character',
		checkRow(
			'Weapons',
			Object.entries(state.styles),
			style => profile.styles.includes(style),
			style => {
				profile.styles = toggled(profile.styles, style);
			},
		),
		field('Race', pickList(profile.race, Object.entries(state.races), setRace)),
		h('div', { class: 'row' }, field('Profession', profession(0)), field('Profession', profession(1))),
		imported || importer,
	);
}

function profilesSection() {
	const saved = state.profiles.map(name =>
		h('div', { class: 'row' }, name, button('Load', guard(() => loadProfile(name)), { class: 'small' }), button('Delete', guard(() => deleteProfile(name)), { class: 'link' })),
	);
	const name = profile.name === state.defaults.name ? '' : profile.name;
	const reset = () =>
		change(() => {
			profile = structuredClone(state.defaults);
		});
	return section(
		'profiles',
		'Saved filter sets',
		saved,
		h('div', { class: 'row' }, field('Name', h('input', { type: 'text', id: 'profile-name', maxlength: '60', value: name })), button('Save these filters', guard(saveProfile))),
		button('Reset every filter', reset, { class: 'link' }),
	);
}

function updateSection() {
	const update = guard(async event => {
		event.target.disabled = true;
		const { message } = await call('/api/update', {});
		toast(message);
		drawFilters();
	});
	return section('sim', 'Sim version', h('p', {}, `Items and engine: ${state.version}`), quiet('Updating downloads the newest official sim from its GitHub page, about 20 MB.'), button('Update sim', update));
}

function drawFilters() {
	const panel = $('#filters');
	const scroll = panel.scrollTop;
	const { id, selectionStart } = document.activeElement ?? {};
	const exported = $('#export-text')?.value;
	panel.replaceChildren(
		runPanel(),
		section('sources', 'Where gear comes from', h('div', { id: 'sources' }, quiet('Counting items'))),
		itemsSection(),
		limitsSection(),
		characterSection(),
		profilesSection(),
		updateSection(),
	);
	drawTree();
	if (searchText) drawFound();
	if (exported && $('#export-text')) $('#export-text').value = exported;
	panel.scrollTop = scroll;
	const focused = id ? document.getElementById(id) : null;
	focused?.focus({ preventScroll: true });
	if (focused?.type === 'search') focused.setSelectionRange(selectionStart, selectionStart);
}

function setMode(value) {
	mode = value;
	localStorage.setItem(MODE_KEY, mode);
	drawFilters();
}

async function loadProfile(name) {
	const loaded = await call('/api/profile', { name });
	change(() => {
		profile = { ...loaded, name };
	});
	await loadPicked();
	toast(`Loaded ${name}`);
}

async function saveProfile() {
	const name = $('#profile-name').value.trim();
	if (!name) return toast('Give the filters a name first');
	({ profiles: state.profiles } = await call('/api/profile/save', { name, profile }));
	change(() => {
		profile.name = name;
	});
	toast(`Saved ${name}`);
}

async function deleteProfile(name) {
	if (!confirm(`Delete the saved filters "${name}"?`)) return;
	({ profiles: state.profiles } = await call('/api/profile/delete', { name }));
	drawFilters();
}

async function importCharacter() {
	const { race, professions, style } = await call('/api/character', { text: $('#export-text').value });
	state.character = { race: state.races[race] ?? race, style: state.styles[style] };
	change(() => {
		if (race in state.races) profile.race = race;
		profile.professions = professions;
	});
	toast('Character imported');
}

async function clearCharacter() {
	await call('/api/character/clear', {});
	state.character = null;
	drawFilters();
}

// --- Searching ---

async function run() {
	await call('/api/run', { profile, mode });
	problem = null;
	searched = filtersOf(profile);
	progress ??= { stage: 'Starting', iterations: {} };
	drawFilters();
	drawResults();
}

function listen() {
	const events = new EventSource('/api/events');
	const on = (name, action) => events.addEventListener(name, event => action(JSON.parse(event.data)));
	const ended = message => {
		progress = null;
		problem = message;
		drawFilters();
		drawResults();
	};
	on('hello', running => {
		if (Boolean(running) === Boolean(progress)) return;
		progress = running;
		drawFilters();
		drawResults();
	});
	on('progress', update => {
		const first = !progress;
		progress = update;
		if (first) drawFilters();
		drawProgress();
	});
	on('done', report => {
		state.last = report;
		shownStyle = report.best;
		ended(null);
	});
	on('stopped', () => ended(null));
	on('failed', ({ message }) => ended(message));
	on('wowhead', ({ done, total }) => toast(`Looked up ${done} of ${total}`));
	on('update', ({ stage }) => toast(stage));
}

// --- Results ---

const number = value => value.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const clock = seconds => (seconds < 90 ? `${Math.round(seconds)} seconds` : `${Math.round(seconds / 60)} minutes`);

function drawProgress() {
	const place = $('#progress');
	if (!place) return;
	place.hidden = !progress;
	if (!progress) return;
	const { stage, styleName, iterations = {}, seconds } = progress;
	const fights = Object.values(iterations).reduce((sum, count) => sum + count, 0);
	place.replaceChildren(
		h('div', {}, styleName ? `${styleName}: ${stage[0].toLowerCase()}${stage.slice(1)}` : stage),
		h('div', { class: 'bar' }),
		h('div', { class: 'quiet' }, `${fights.toLocaleString()} fights simmed${seconds ? ` in ${clock(seconds)}` : ''}`),
	);
}

function itemBlock(item) {
	const more = item.sources.length > 2 ? ` and ${item.sources.length - 2} more` : '';
	const twins = [...new Set(item.twins.map(twin => twin.name))];
	return h(
		'div',
		{},
		h('div', {}, itemLink(item), item.enchant && h('span', { class: 'enchant' }, ` ${item.enchant.name}`)),
		quiet(`Item level ${item.ilvl}. ${item.sources.slice(0, 2).join('; ')}${more}`),
		twins.length > 0 && quiet(`Same damage: ${twins.slice(0, 4).join(', ')}${twins.length > 4 ? ' and more' : ''}`),
		item.onUse && quiet('Use this item whenever it is ready. The sim’s own rotation leaves it out, so this search added it.'),
		item.warnings.map(warning => h('p', { class: 'warn' }, warning)),
	);
}

function gainText({ gain, margin }) {
	if (Math.abs(gain) <= margin) return 'about equal';
	return `${gain > 0 ? '+' : '−'}${number(Math.abs(gain))}`;
}

function slotRow({ slot, slotName, piece, alternatives }) {
	const other = item =>
		h('div', { class: 'other' }, h('div', { class: 'gain', title: `± ${number(item.margin)} DPS` }, gainText(item)), itemBlock(item), itemActions(item, [slot]));
	return h(
		'div',
		{ class: 'slot' },
		h('div', { class: 'name' }, slotName),
		piece ? itemBlock(piece) : quiet('Nothing passes the filters'),
		piece ? itemActions(piece, [slot]) : h('div'),
		alternatives.length > 0 && h('details', {}, h('summary', {}, `Next best: ${alternatives[0].name} (${gainText(alternatives[0])})`), alternatives.map(other)),
	);
}

async function copySettings({ settings, style }) {
	const text = JSON.stringify(settings);
	try {
		await navigator.clipboard.writeText(text);
		toast('Copied. On the sim site, use Import > JSON and paste it.');
	} catch {
		h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: `fury-${style}.json` }).click();
		toast('Saved as a file. On the sim site, use Import > JSON.');
	}
}

function styleResult(result) {
	if (result.problems.length) {
		return h('div', { class: 'notice problem' }, result.problems.map(text => h('p', {}, text)), quiet('Loosen the filters or remove a lock, then search again.'));
	}
	const change = ({ slotName, name, enchant }) => `${slotName}: ${name}${enchant ? `, ${enchant}` : ''}`;
	const { singles, doubles } = result.checks;
	return h(
		'div',
		{},
		h(
			'div',
			{ class: 'summary' },
			result.stats.filter(({ amount }) => amount).map(({ name, amount }) => h('span', {}, h('b', {}, String(amount)), ` ${name.toLowerCase()}`)),
			result.setBonuses.map(name => h('span', {}, name)),
			button('Copy for the sim site', () => copySettings(result), { class: 'small' }),
		),
		result.slots.map(slotRow),
		h(
			'section',
			{ class: 'block' },
			h('h2', {}, 'Sets that are as good'),
			result.ties.length
				? [quiet('These differ by less than the sim can tell apart. Each line is what to change.'), h('ul', {}, result.ties.map(tie => h('li', {}, tie.changes.map(change).join('; '))))]
				: quiet('None of the sets tried came close enough to call it a tie.'),
		),
		h(
			'section',
			{ class: 'block' },
			h('h2', {}, 'How sure this is'),
			quiet(`${result.iterations.toLocaleString()} fights simmed. At the end, none of ${singles} single swaps and ${doubles} double swaps beat this set.`),
		),
	);
}

function styleTab(result, shown, best) {
	const onClick = () => {
		shownStyle = result.style;
		drawResults();
	};
	const several = state.last.results.length > 1;
	return h(
		'button',
		{ type: 'button', role: 'tab', 'aria-selected': String(result === shown), onClick },
		h('span', {}, `${result.name}${several && result.style === best ? ', best overall' : ''}`),
		h('span', { class: 'dps' }, result.problems.length ? 'No set' : [number(result.dps), h('small', {}, ` DPS ± ${number(result.margin)}`)]),
		result.behind && h('span', { class: 'quiet' }, `${number(result.behind.loss)} behind`),
	);
}

function drawResults() {
	const { last } = state;
	const results = last?.results ?? [];
	const shown = results.find(({ style }) => style === shownStyle) ?? results.find(({ style }) => style === last.best) ?? results[0];
	const changed = last && searched && searched !== filtersOf(profile) && !progress;
	$('#version').textContent = last ? `Last search: sim ${last.version}, ${last.mode}, ${clock(last.seconds)}` : '';
	const parts = [
		h('div', { id: 'progress', class: 'progress', hidden: true }),
		problem && h('div', { class: 'notice problem' }, problem),
		changed && h('div', { class: 'notice row' }, 'The filters changed since this result.', button('Search again', guard(run), { class: 'small' })),
		!last &&
			h(
				'div',
				{ class: 'empty' },
				h('h2', {}, 'No search yet'),
				h(
					'p',
					{},
					'Turn off the sources you don’t want, ban or lock items, then press “Find the best gear”. With nothing changed, it searches everything you can get now, raids and PvP included.',
				),
			),
		last && h('div', { class: 'styles', role: 'tablist' }, results.map(result => styleTab(result, shown, last.best))),
		shown && styleResult(shown),
	];
	$('#results').replaceChildren(...parts.filter(Boolean));
	drawProgress();
}

// --- Start ---

async function main() {
	state = await call('/api/state');
	profile = structuredClone(state.defaults);
	try {
		Object.assign(profile, JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '{}'));
	} catch {
		localStorage.removeItem(PROFILE_KEY);
	}
	if (state.last) searched = filtersOf(state.last.profile);
	drawFilters();
	drawResults();
	refreshSources();
	listen();
	await loadPicked();
}

main().catch(error => {
	$('#results').replaceChildren(h('div', { class: 'notice problem' }, `The page could not start: ${error.message}`));
});
