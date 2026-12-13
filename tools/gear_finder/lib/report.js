// Turns a search's result into plain data for the page, the report file and the command line.
'use strict';
const { SLOTS, STATS } = require('./data');
const { STYLES } = require('./filters');

const ENCHANT_PREFIX = /^Enchant (2H Weapon|\w+) - /;

function describeResult(result, { data, filters, names = {} }) {
	const enchantName = (effectId, slot) => data.enchant(effectId, slot)?.name.replace(ENCHANT_PREFIX, '') ?? '';
	const piece = (worn, slot) => {
		if (!worn) return null;
		const open = filters.openSources(worn.item);
		const twins = (result.twins?.get(worn.key) ?? []).map(twin => ({ id: twin.id, suffix: twin.suffix, name: twin.name }));
		return {
			id: worn.id,
			suffix: worn.suffix,
			name: worn.name,
			plainName: worn.item.name,
			icon: worn.item.icon,
			quality: worn.item.quality ?? 0,
			ilvl: worn.ilvl,
			phase: worn.item.phase ?? 1,
			sources: [...new Set((open.length ? open : filters.sources.of(worn.item)).map(source => source.label))],
			enchant: worn.enchant ? { id: worn.enchant, name: enchantName(worn.enchant, slot) } : null,
			onUse: result.useItems.includes(worn.id),
			owned: filters.owned.has(worn.id),
			locked: filters.profile.locks[slot]?.id === worn.id,
			warnings: data.warnings(worn.item, result.settings.encounter.areaTypes),
			twins,
		};
	};
	if (!result.gear) return { style: result.style, name: STYLES[result.style], problems: result.problems };
	const changes = tied => tied.map((worn, slot) => ({ worn, slot })).filter(({ worn, slot }) => worn && `${worn.key}/${worn.enchant}` !== `${result.gear[slot]?.key}/${result.gear[slot]?.enchant}`);
	return {
		style: result.style,
		name: names[result.style] ?? STYLES[result.style],
		dps: result.mean,
		// Two standard errors, so the true number is inside it 95 times in 100.
		margin: 2 * result.error,
		iterations: result.iterations,
		checks: result.tested,
		behind: result.behind ? { loss: result.behind.loss, margin: 2 * result.behind.error } : null,
		setBonuses: result.setBonuses,
		stats: STATS.slice(0, 8).map(({ name }, index) => ({ name, amount: result.gear.reduce((sum, worn) => sum + (worn?.stats[index] ?? 0), 0) })),
		slots: result.slots.map(({ slot, piece: worn, alternatives }) => ({
			slot,
			slotName: SLOTS[slot].name,
			piece: piece(worn, slot),
			alternatives: alternatives.map(other => ({ ...piece(other.piece, slot), gain: other.gain, margin: 2 * other.error })),
		})),
		ties: result.ties.map(({ gear, loss, error }) => ({
			loss,
			margin: 2 * error,
			changes: changes(gear).map(({ worn, slot }) => ({ slotName: SLOTS[slot].name, name: worn.name, enchant: worn.enchant ? enchantName(worn.enchant, slot) : '' })),
		})),
		gear: result.gear.map(worn => (worn ? { id: worn.id, suffix: worn.suffix, enchant: worn.enchant } : null)),
		settings: result.settings,
		problems: [],
	};
}

/** The report as text for the command line. */
function printReport(report) {
	const lines = [];
	for (const result of report.results) {
		lines.push('', `${result.name}${result.style === report.best && report.results.length > 1 ? '  (best overall)' : ''}`);
		if (result.problems.length) {
			lines.push(...result.problems.map(problem => `  ${problem}`));
			continue;
		}
		lines.push(`  ${result.dps.toFixed(1)} DPS ± ${result.margin.toFixed(1)}`);
		for (const { slotName, piece } of result.slots) {
			const enchant = piece?.enchant ? ` + ${piece.enchant.name}` : '';
			lines.push(`  ${slotName.padEnd(10)} ${piece ? `${piece.name}${enchant}  [${piece.sources[0]}]` : '(empty)'}`);
			for (const warning of piece?.warnings ?? []) lines.push(`             ! ${warning}`);
		}
		if (result.ties.length) {
			lines.push('  As good within the margin of error:');
			for (const tie of result.ties) lines.push(`    ${tie.changes.map(change => `${change.slotName}: ${change.name}${change.enchant ? ` + ${change.enchant}` : ''}`).join(', ')}`);
		}
	}
	lines.push('', `Sim ${report.version} (${report.engine} engine), ${report.mode} search, ${Math.round(report.seconds)} seconds`);
	return lines.join('\n');
}

module.exports = { describeResult, printReport };
