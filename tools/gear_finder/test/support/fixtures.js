// A small item database in the shape of assets/database/db.json.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { GameData } = require('../../lib/data');

let nextId = 1000;
const item = (fields = {}) => ({ id: nextId++, name: `Item ${nextId}`, type: 1, armorType: 4, phase: 1, quality: 4, reqLvl: 60, sources: [{ drop: { otherName: 'World Drop' } }], scalingOptions: { 0: { ilvl: 60, stats: {} } }, ...fields });

function gameData(items, { enchants = [], randomSuffixes = [] } = {}) {
	const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gear-finder-')), 'db.json');
	fs.writeFileSync(
		file,
		JSON.stringify({
			items,
			enchants,
			randomSuffixes,
			zones: [
				{ id: 2717, name: 'Molten Core', instanceType: 2 },
				{ id: 1584, name: 'Blackrock Depths', instanceType: 1 },
				{ id: 45, name: 'Arathi Highlands' },
				{ id: 16, name: 'Azshara' },
				{ id: 1637, name: 'Orgrimmar' },
			],
			npcs: [
				{ id: 11502, name: 'Ragnaros', zoneId: 2717 },
				{ id: 9019, name: 'Emperor Dagran Thaurissan', zoneId: 1584 },
				{ id: 6109, name: 'Azuregos', zoneId: 16 },
			],
			factions: [{ id: 529, name: 'Argent Dawn' }],
		}),
	);
	return new GameData({ dbFile: file, missingFile: 'none' });
}

module.exports = { item, gameData };
