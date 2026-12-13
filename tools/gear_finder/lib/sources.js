// Where items come from. Every source has a key path such as raid/2717/11502, so a filter can turn off a whole kind
// of source, one place, or one boss.
'use strict';
const fs = require('fs');
const path = require('path');
const places = require('../data/places.json');

const ALLIANCE = 1;
const HORDE = 2;
const PROFESSIONS = { 1: 'Alchemy', 2: 'Blacksmithing', 3: 'Enchanting', 4: 'Engineering', 5: 'Herbalism', 6: 'Inscription', 8: 'Leatherworking', 9: 'Mining', 10: 'Skinning', 11: 'Tailoring' };
const REP_LEVELS = { 1: 'Hated', 2: 'Hostile', 3: 'Unfriendly', 4: 'Neutral', 5: 'Friendly', 6: 'Honored', 7: 'Revered', 8: 'Exalted' };
const KINDS = {
	raid: 'Raids',
	dungeon: 'Dungeons',
	world: 'World and open-world drops',
	quest: 'Quests',
	crafted: 'Crafting',
	vendor: 'Vendors',
	rep: 'Reputation',
	battleground: 'Battlegrounds',
	rank: 'PvP rank gear',
	unknown: 'Unknown source',
};
const DUNGEON_ZONE = 1;
const RAID_ZONE = 2;

const WOWHEAD_NPC = 1;
const WOWHEAD_PROFESSIONS = { 164: 2, 165: 8, 171: 1, 186: 9, 197: 11, 202: 4, 333: 3 };

const battleground = (key, side, what = '') => ({ path: ['battleground', key], label: `Battleground: ${places.battlegrounds[key].name}${what}`, side });
const battlegroundAt = zoneId => Object.keys(places.battlegrounds).find(key => places.battlegrounds[key].zone === zoneId);

class Sources {
	/** @param wowhead ids to lookup results, for the items the sim's database has no source for. */
	constructor(data, wowhead = new Map()) {
		this.data = data;
		this.wowhead = wowhead;
		this.cache = new Map();
	}

	setWowhead(results) {
		this.wowhead = results;
		this.cache.clear();
	}

	/** Every way to get an item or enchant row: {path, label, side}, where side is 0 for both factions. */
	of(entry) {
		const key = entry.effectId ? `e${entry.effectId}:${entry.type}:${entry.phase}` : entry.id;
		let found = this.cache.get(key);
		if (!found) {
			const listed = entry.sources?.length ? this.#fromDatabase(entry) : this.#fromWowhead(entry);
			found = listed.length ? listed : [{ path: ['unknown'], label: 'No known source', side: 0 }];
			this.cache.set(key, found);
		}
		return found;
	}

	#fromDatabase(entry) {
		const pvp = entry.sources.some(source => source.pvp);
		const found = entry.sources.map(source => this.#source(source, entry.sources, pvp)).filter(Boolean);
		if (pvp && !found.some(({ path: [kind] }) => kind === 'battleground')) {
			const named = Object.entries(places.battlegrounds).find(([, { itemNames }]) => new RegExp(itemNames).test(entry.name));
			const side = this.#pvpSide(entry);
			found.push(named ? battleground(named[0], side) : { path: ['rank'], label: 'PvP rank gear', side });
		}
		return found;
	}

	// The faction that can buy a PvP item: the one its sellers name, or the one with the rank in its name or its set's.
	#pvpSide(entry) {
		const sellers = new Set(entry.sources.map(source => source.soldBy?.faction ?? source.rep?.factionId).filter(Boolean));
		if (entry.factionRestriction) return entry.factionRestriction;
		if (sellers.size === 1) return [...sellers][0];
		for (const name of [entry.name, entry.setName ?? '']) {
			const named = Object.entries(places.pvpNames).find(([, names]) => new RegExp(names).test(name));
			if (named) return Number(named[0]);
		}
		return 0;
	}

	#soldBy({ npcName, zoneId }) {
		return `${npcName}${zoneId ? ` (${this.data.zoneName(zoneId)})` : ''}`;
	}

	#source(source, all, pvp) {
		if (source.drop) {
			const { npcId, otherName, category } = source.drop;
			const npc = this.data.npcs.get(npcId);
			return this.#drop(source.drop.zoneId || npc?.zoneId, npcId, npc?.name ?? category ?? otherName);
		}
		if (source.quest) return this.#quest(source.quest);
		if (source.crafted) {
			const { profession } = source.crafted;
			return { path: ['crafted', String(profession)], label: `Crafted: ${PROFESSIONS[profession] ?? 'unknown profession'}`, side: 0 };
		}
		const seller = Object.entries(places.battlegrounds).find(([, { vendors, factions }]) => vendors[source.soldBy?.npcId] || factions.includes(source.rep?.repFactionId));
		if (seller) return battleground(seller[0], source.soldBy?.faction ?? source.rep?.factionId ?? 0);
		// Any other vendor or reputation that sells PvP gear is how the PvP source hands it out.
		if (pvp) return null;
		if (source.soldBy) {
			// The vendor of reputation gear is how the reputation hands it out, so it is no source of its own.
			if (all.some(({ rep }) => rep)) return null;
			return { path: ['vendor', String(source.soldBy.zoneId ?? 0)], label: `Vendor: ${this.#soldBy(source.soldBy)}`, side: source.soldBy.faction ?? 0 };
		}
		if (source.rep) {
			const { repFactionId, repLevel, factionId } = source.rep;
			const name = this.data.factions.get(repFactionId)?.name ?? places.raidFactions[repFactionId] ?? `Faction ${repFactionId}`;
			const keyPath = places.raidFactions[repFactionId] ? ['raid', `rep-${repFactionId}`] : ['rep', String(repFactionId)];
			const sellers = all.filter(({ soldBy }) => soldBy).map(({ soldBy }) => this.#soldBy(soldBy));
			const label = `Reputation: ${name}${REP_LEVELS[repLevel] ? ` (${REP_LEVELS[repLevel]})` : ''}${sellers.length ? `, sold by ${sellers.join(' or ')}` : ''}`;
			return { path: keyPath, label, side: factionId ?? 0 };
		}
		return null;
	}

	#drop(zoneId, npcId, who) {
		if (!zoneId && !npcId) return { path: ['world', 'any'], label: 'World drop', side: 0 };
		const from = npcId ? String(npcId) : (who ?? 'other');
		if (battlegroundAt(zoneId)) return battleground(battlegroundAt(zoneId), 0);
		const label = `${who ?? 'Drop'}${zoneId ? ` (${this.data.zoneName(zoneId)})` : ''}`;
		if (places.worldBosses[npcId]) return { path: ['raid', 'world-bosses', from], label, side: 0 };
		const kind = { [DUNGEON_ZONE]: 'dungeon', [RAID_ZONE]: 'raid' }[this.data.zones.get(zoneId)?.instanceType] ?? 'world';
		return { path: [kind, String(zoneId ?? 0), from], label, side: 0 };
	}

	#quest({ name, zoneId, faction }) {
		const label = `Quest: ${name}`;
		const side = faction ?? 0;
		if (battlegroundAt(zoneId)) return battleground(battlegroundAt(zoneId), side, ` (quest: ${name})`);
		if (this.data.zones.get(zoneId)?.instanceType === RAID_ZONE) return { path: ['raid', String(zoneId), 'quests'], label, side };
		if (places.raidQuests.includes(name)) return { path: ['raid', 'quests'], label, side };
		return { path: ['quest', this.data.zones.has(zoneId) ? String(zoneId) : 'other'], label, side };
	}

	// Wowhead's answer in the shape of the sim's own sources, so both are sorted by the same rules.
	#fromWowhead(entry) {
		const result = this.wowhead.get(entry.id);
		if (!result?.found) return [];
		const { source: codes, sourcemore, reputation } = result;
		const sources = codes
			.map((code, index) => {
				const more = sourcemore[index] ?? sourcemore[0] ?? {};
				if (code === 1) return { crafted: { profession: WOWHEAD_PROFESSIONS[more.s] ?? 0 } };
				if (code === 2) return { drop: { npcId: more.t === WOWHEAD_NPC ? more.ti : undefined, otherName: more.n, zoneId: more.z } };
				if (code === 3) return { pvp: {} };
				if (code === 4) return { quest: { name: more.n ?? 'unknown', zoneId: more.z } };
				if (code === 5) return { soldBy: { npcId: more.ti, npcName: more.n ?? 'unknown', zoneId: more.z } };
				return null;
			})
			.filter(Boolean);
		// A drop or a quest reward can need a reputation to wear, which does not make the reputation a way to get it.
		if (reputation && sources.every(({ soldBy, pvp }) => soldBy || pvp)) sources.push({ rep: reputation });
		return this.#fromDatabase({ ...entry, sources }).map(source => ({ ...source, label: `${source.label} (from Wowhead)` }));
	}

	/** The tree of source filters with the number of items under each, for the given items and the sources a side has. */
	tree(items, side = 0) {
		const root = new Map();
		for (const item of items) {
			const counted = new Set();
			for (const { path: keyPath, label, side: only } of this.of(item)) {
				if (side && only && only !== side) continue;
				let level = root;
				keyPath.forEach((key, depth) => {
					const full = keyPath.slice(0, depth + 1).join('/');
					if (!level.has(key)) level.set(key, { key: full, name: this.#nodeName(keyPath, depth, label), count: 0, children: new Map() });
					const node = level.get(key);
					if (!counted.has(full)) node.count++;
					counted.add(full);
					level = node.children;
				});
			}
		}
		const list = level => [...level.values()].map(node => ({ ...node, children: list(node.children).sort((a, b) => a.name.localeCompare(b.name)) }));
		const order = Object.keys(KINDS);
		return list(root).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
	}

	#nodeName(keyPath, depth, label) {
		const [kind, place, who] = keyPath;
		if (depth === 0) return KINDS[kind];
		if (depth === 2) return who === 'quests' ? 'Quests' : /^\d+$/.test(who) ? (this.data.npcs.get(Number(who))?.name ?? label.replace(/ \(.*/, '')) : who;
		if (kind === 'crafted') return PROFESSIONS[place] ?? 'Unknown profession';
		if (kind === 'rep') return this.data.factions.get(Number(place))?.name ?? `Faction ${place}`;
		if (kind === 'battleground') return places.battlegrounds[place].name;
		if (place.startsWith('rep-')) return places.raidFactions[place.slice(4)];
		const named = { any: 'World drops', 'world-bosses': 'World bosses', quests: 'Raid boss quests', other: 'Other quests', 0: 'Unknown place' };
		return named[place] ?? this.data.zoneName(Number(place));
	}
}

// Looks items up on Wowhead by id alone and keeps the answers in a file.
class Wowhead {
	constructor(cacheFile, { fetchPage = fetch, pause = 120 } = {}) {
		this.cacheFile = cacheFile;
		this.fetchPage = fetchPage;
		this.pause = pause;
		this.results = new Map(fs.existsSync(cacheFile) ? Object.entries(JSON.parse(fs.readFileSync(cacheFile, 'utf8'))).map(([id, result]) => [Number(id), result]) : []);
	}

	async #fetch(id) {
		const response = await this.fetchPage(`https://www.wowhead.com/forever/item=${id}&xml`, { headers: { 'User-Agent': 'gear-finder' } });
		if (!response.ok) throw new Error(`Wowhead answered HTTP ${response.status}`);
		const page = await response.text();
		const read = tag => JSON.parse(`{${page.match(new RegExp(`<${tag}><!\\[CDATA\\[(.*?)\\]\\]></${tag}>`, 's'))?.[1] ?? ''}}`);
		try {
			const item = read('json');
			if (!item.name) return { found: false };
			const { reqfaction, reqrep } = read('jsonEquip');
			// Wowhead counts the standings from 0, the sim's data from 1.
			const reputation = reqfaction ? { repFactionId: reqfaction, repLevel: reqrep + 1 } : undefined;
			return { found: true, source: item.source ?? [], sourcemore: item.sourcemore ?? [], reputation };
		} catch {
			return { found: false };
		}
	}

	/** Looks up the ids not yet known, three at a time. Stops at the fifth failure. */
	async lookup(ids, onProgress = () => {}) {
		const todo = ids.filter(id => !this.results.has(id));
		const total = todo.length;
		let done = 0;
		let failures = 0;
		let lastError = null;
		const worker = async () => {
			while (todo.length && failures < 5) {
				const id = todo.shift();
				try {
					this.results.set(id, await this.#fetch(id));
				} catch (error) {
					failures++;
					lastError = error;
				}
				onProgress(++done, total);
				await new Promise(resolve => setTimeout(resolve, this.pause));
			}
		};
		await Promise.all([worker(), worker(), worker()]);
		fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
		fs.writeFileSync(this.cacheFile, JSON.stringify(Object.fromEntries(this.results)));
		if (failures >= 5) throw lastError;
		return { looked: done, failures };
	}
}

module.exports = { Sources, Wowhead, KINDS, PROFESSIONS, ALLIANCE, HORDE };
