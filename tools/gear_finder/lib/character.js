// Reads a character out of the sim site's Export > CLI, to search with its race, talents, buffs and rotation in place of
// the default Orc's.
'use strict';

const WARRIOR = 'ClassWarrior';

/** Returns {style, captured, race, professions, gear}. Throws with a message for the user when the text is no fury export. */
function readCharacter(text) {
	let request;
	try {
		request = JSON.parse(text);
	} catch {
		throw new Error('That is not the text of an export. On the sim site, use Export > CLI and copy all of it.');
	}
	const player = request.raid?.parties?.[0]?.players?.[0];
	if (!player?.equipment || !request.encounter) throw new Error('That export has no character and fight in it. On the sim site, use Export > CLI.');
	if (player.class !== WARRIOR || !player.dpsWarrior) throw new Error('That export is not a DPS warrior.');
	if (!player.rotation?.priorityList?.length) throw new Error('That export has no rotation in it. On the sim site, use Export > CLI.');
	const worn = player.equipment.items ?? [];
	const handType = id => player.database?.items?.find(item => item.id === id)?.handType;
	const style = [4, 'HandTypeTwoHand'].includes(handType(worn[14]?.id)) ? 'two_handed' : 'dual_wield';
	return {
		style,
		captured: { raid: request.raid, encounter: request.encounter, simOptions: request.simOptions ?? {} },
		race: player.race,
		professions: [player.profession1, player.profession2].filter(name => name && name !== 'ProfessionUnknown'),
		gear: worn.map(spec => (spec?.id ? { id: spec.id, suffix: spec.randomSuffix ?? 0, enchant: spec.enchant ?? 0 } : null)),
	};
}

const OWN_FIELDS = ['talentsString', 'rotation', 'equipment', 'dpsWarrior'];

/**
 * The setup a style is simmed with: the sim's own, or the character's where one was imported. For the style the
 * character does not play, its buffs, food and fight go on the sim's own talents and rotation.
 */
function capturedFor(style, character) {
	const own = require(`../setups/${style}.json`);
	if (!character) return own;
	const { raid, encounter, simOptions } = character.captured;
	const [party, ...others] = raid.parties;
	const [player] = party.players;
	const [ownPlayer] = own.raid.parties[0].players;
	const merged = { ...player, database: player.database ?? ownPlayer.database };
	if (style !== character.style) {
		for (const field of OWN_FIELDS) merged[field] = ownPlayer[field];
		const { mhImbueId, ohImbueId } = ownPlayer.consumables;
		merged.consumables = { ...player.consumables, mhImbueId, ohImbueId };
		merged.database = { ...merged.database };
		for (const list of ['items', 'enchants', 'consumables', 'spellEffects']) merged.database[list] = [...(ownPlayer.database[list] ?? []), ...(merged.database[list] ?? [])];
	}
	return { raid: { ...raid, parties: [{ ...party, players: [merged] }, ...others] }, encounter, simOptions };
}

module.exports = { readCharacter, capturedFor };
