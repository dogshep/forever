package core

import (
	"math"
	"slices"
	"time"

	"github.com/wowsims/forever/sim/core/proto"
)

// A rotation pass looks for the first ready line of the priority list (getNextAction in apl.go), and of a group's
// actions through a group reference. It calls readyInPass on each line, which leaves out reads that could not make
// the line ready. Three things decide which lines and conditions a pass reads:
//
//   - A line that is never ready is left out, and a constant condition goes unread (neverReady and skipCondition,
//     set by foldCondition). IsReady skips them too, as a constant reads the same unread.
//   - While the GCD runs beyond the spell queue window, a pass reads only the lines that can go then (passLines).
//     It leaves out a cast whose pass gate finds it waiting on the GCD, and a group whose actions are all left out.
//   - A pass gate finds a line waiting without reading its condition: a cast on its GCD or cooldown, a Strict
//     Sequence on the GCD or a Strict Multidot whose dots are up (passGate). A line has one only when its condition
//     changes no state (readOnlyValue), so the read it skips changes nothing.
//   - A line also has limits it cannot go outside, which a pass compares ahead of the gate (passLine): its spell's
//     cooldowns, the rage its condition asks for, and a time its condition cannot be true before (falseUntil).
//
// A pass reads the operands of a condition that changes no state in any order, the one that decided it last time
// first (readInPass).
//
// Every other caller uses IsReady, which reads each condition that is not constant. The check for a major cooldown
// ahead of the spell queued after a hardcast is one. A Strict Sequence that drops its queued spell needs those reads
// to fill the variable caches.

// What a pass reads to find a line waiting without reading its condition. At most one of spell, sequence and group
// is set.
type passGate struct {
	spell    *Spell                       // The spell a cast or Multidot casts, which waits on its GCD and cooldown.
	sequence *APLActionStrictSequence     // The Strict Sequence, which waits on the GCD.
	group    *APLActionGroupReference     // The group reference, left out during the GCD when all its actions are.
	canCast  []*Spell                     // The spells whose Can Cast the condition reads. With any, only the GCD makes the line wait.
	expects  []*APLValueSpellExpectedDpet // The expected damage the condition reads, which logs and runs the target's absorbs.
	dots     *APLActionStrictMultidot     // The Strict Multidot, which also waits while its dots are up on every target it reads.
}

// IsReady for a pass. A line its pass gate finds waiting is not ready, and a group reference reads its actions as
// a pass does.
func (line *passLine) readyInPass(sim *Simulation, action *APLAction) bool {
	if gate := action.gate; gate != nil {
		waits := gate.spell != nil && gate.waitsOnTimers(sim) || gate.sequence != nil && gate.sequenceWaitsOnGCD(sim)
		if waits && (gate.expects == nil || gate.expectedDamageLeavesNoTrace(sim)) {
			return false
		}
	}
	if !line.limited {
		if !action.conditionHolds(sim) {
			return false
		}
	} else if action.condition != nil && !action.skipCondition && !readInPass(action.condition, sim) {
		if line.timed && sim.CurrentTime >= line.askAt {
			line.wakeAt = falseUntil(action.condition, sim)
			line.askAt = sim.CurrentTime + falseUntilInterval
		}
		return false
	}
	if group, ok := action.impl.(*APLActionGroupReference); ok {
		return group.readyInPass(sim)
	}
	return action.impl.IsReady(sim)
}

// IsReady for a pass, which reads the group's actions as a pass over the priority list does.
func (action *APLActionGroupReference) readyInPass(sim *Simulation) bool {
	if action.group == nil {
		return false
	}
	return action.passLines.firstReady(sim, action.rot.unit, action.group.actions, nil) != nil
}

// Whether the expected damage the condition reads would leave no trace: the sim does not log, where each one logs
// its damage, and no target has a damage taken modifier, where an absorb would take it off its shield.
func (gate *passGate) expectedDamageLeavesNoTrace(sim *Simulation) bool {
	if sim.Log != nil {
		return false
	}
	for _, value := range gate.expects {
		if target := value.targetRef.Get(); target != nil && len(target.DynamicDamageTakenModifiers) > 0 {
			return false
		}
	}
	return true
}

// The GCD and cooldown checks CanQueue starts with. For a spell that starts the GCD, a Can Cast the condition
// reads stops at the same GCD check, ahead of the cost check that writes the spell's current cost. A Strict
// Multidot also waits while its dots are up, unless the condition reads a Can Cast, which would reach the cost check.
func (gate *passGate) waitsOnTimers(sim *Simulation) bool {
	spell := gate.spell
	if spell.DefaultCast.GCD > 0 && spell.Unit.GCD.TimeToReady(sim) > MaxSpellQueueWindow {
		return gate.canCastStopsAtGCD()
	}
	return len(gate.canCast) == 0 && (spell.rotationTimeToReady(sim) > MaxSpellQueueWindow ||
		gate.dots != nil && gate.dots.dotsUp(sim))
}

// The GCD check a Strict Sequence's IsReady starts with. Its IsReady clears inSequence, which a false condition
// leaves as it is, so the sequence waits only while inSequence is clear.
func (gate *passGate) sequenceWaitsOnGCD(sim *Simulation) bool {
	unit := gate.sequence.unit
	return !unit.Rotation.inSequence && unit.GCD.TimeToReady(sim) > MaxSpellQueueWindow && gate.canCastStopsAtGCD()
}

// Whether every Can Cast the condition reads stops at its GCD check while the GCD runs.
func (gate *passGate) canCastStopsAtGCD() bool {
	for _, canCast := range gate.canCast {
		if canCast.DefaultCast.GCD <= 0 {
			return false
		}
	}
	return true
}

// Whether a pass finds the line not ready whenever the unit's GCD runs beyond the spell queue window, reading only
// what changes no state: a line never ready, a cast its pass gate finds waiting on the GCD, or a group reference
// whose actions all are left out.
func (action *APLAction) passedOverOnGCD(unit *Unit) bool {
	if action.neverReady {
		return true
	}
	gate := action.gate
	// Whether reading the expected damage leaves a trace is known only at the pass.
	if gate == nil || gate.expects != nil {
		return false
	}
	if group := gate.group; group != nil {
		return group.group != nil && gate.canCastStopsAtGCD() && !slices.ContainsFunc(group.group.actions, func(groupAction *APLAction) bool {
			return !groupAction.passedOverOnGCD(unit)
		})
	}
	spell := gate.spell
	return spell != nil && spell.Unit == unit && spell.DefaultCast.GCD > 0 && gate.canCastStopsAtGCD()
}

// The lines a pass reads, built once and again after a spell mod changes the GCD of one of the unit's spells.
// Nothing a pass reads starts the GCD, so a pass that starts on the GCD stays on it.
type passLines struct {
	lines   []passLine // All lines but those neverReady, read while the GCD is ready or within the spell queue window.
	changes uint32     // The unit's gcdChanges the lines were built at.
	built   bool
}

// A line as a pass reads it. Outside its limits it cannot go, whatever else its condition and its cast read.
type passLine struct {
	wakeAt           time.Duration // The line cannot go before it. falseUntil sets it and a new iteration clears it.
	askAt            time.Duration // When the next false read asks falseUntil again.
	cd, sharedCD     *Timer        // The cooldowns of the spell the line casts.
	minRage, maxRage float64

	index   int       // The line's index in its list, or of the group reference the line belongs to.
	inGroup int       // The line's index in group.
	group   *APLGroup // The group of a reference without a condition, whose lines stand in its place.
	onGCD   bool      // Read while the GCD runs beyond the spell queue window: not passedOverOnGCD.
	limited bool      // Whether the line has limits: its condition changes no state, so it may go unread.
	timed   bool      // Whether falseUntil can tell when the condition may turn true.
}

// The time between two questions to falseUntil for a line. Most answers hold for the rest of the iteration.
const falseUntilInterval = 5 * time.Second

// The cooldown of a line without one. It is never set.
var alwaysReady = Timer(startingCDTime)

// The first line of actions that is ready, nil without one. A line about to be read is written to lookLine.
func (lines *passLines) firstReady(sim *Simulation, unit *Unit, actions []*APLAction, lookLine *int) *APLAction {
	if !lines.built || lines.changes != unit.gcdChanges {
		lines.build(unit, actions)
	}
	held := unit.queuedSpellHoldsCasts(sim)
	now := sim.CurrentTime
	windowEnd := now + MaxSpellQueueWindow
	onGCD := unit.GCD.ReadyAt() > windowEnd
	rage := unit.currentRage
	for i := range lines.lines {
		line := &lines.lines[i]
		if line.wakeAt > now || line.cd.ReadyAt() > windowEnd || line.sharedCD.ReadyAt() > windowEnd ||
			rage < line.minRage || rage > line.maxRage || onGCD && !line.onGCD {
			continue
		}
		if lookLine != nil {
			*lookLine = line.index
		}
		action := actions[line.index]
		if line.group != nil {
			action = line.group.actions[line.inGroup]
		}
		if !(held && action.heldByQueuedSpell(sim)) && line.readyInPass(sim, action) {
			return actions[line.index]
		}
	}
	return nil
}

// Clears what the lines learned in the iteration before.
func (lines *passLines) wake() {
	for i := range lines.lines {
		lines.lines[i].wakeAt, lines.lines[i].askAt = startingCDTime, startingCDTime
	}
}

func (lines *passLines) build(unit *Unit, actions []*APLAction) {
	lines.lines = lines.lines[:0]
	for i, action := range actions {
		lines.add(unit, action, passLine{index: i})
	}
	lines.changes, lines.built = unit.gcdChanges, true
}

// Adds the line of an action, or those of the group a reference without a condition runs. at holds the line's place.
func (lines *passLines) add(unit *Unit, action *APLAction, at passLine) {
	if action.neverReady {
		return
	}
	switch impl := action.impl.(type) {
	case *APLActionCastAllStatBuffCooldowns:
		if len(impl.allSubactions) == 0 {
			return
		}
	case *APLActionGroupReference:
		if at.group == nil && impl.group != nil && (action.condition == nil || action.skipCondition) {
			for i, groupAction := range impl.group.actions {
				lines.add(unit, groupAction, passLine{index: at.index, group: impl.group, inGroup: i})
			}
			return
		}
	}

	line := at
	line.wakeAt, line.askAt = startingCDTime, startingCDTime
	line.cd, line.sharedCD = &alwaysReady, &alwaysReady
	line.minRage, line.maxRage = math.Inf(-1), math.Inf(1)
	line.onGCD = !action.passedOverOnGCD(unit)
	if gate := action.gate; gate != nil && gate.expects == nil && !slices.ContainsFunc(gate.canCast, checkWritesMana) {
		line.limited = true
		line.timed = readsTime(action.condition)
		line.minRage, line.maxRage = rageLimits(action.condition, unit)
		if gate.spell != nil {
			line.cd = Ternary(gate.spell.CD.Timer != nil, gate.spell.CD.Timer, line.cd)
			line.sharedCD = Ternary(gate.spell.SharedCD.Timer != nil, gate.spell.SharedCD.Timer, line.sharedCD)
		}
	}
	lines.lines = append(lines.lines, line)
}

// Whether a Can Cast of the spell can mark the pass as waiting on mana. The current cost a cost check also writes
// is worked out again by the cast, the only reader of it.
func checkWritesMana(spell *Spell) bool {
	if spell.Cost == nil {
		return false
	}
	_, mana := spell.Cost.ResourceCostImpl.(*ManaCost)
	return mana
}

// GetBool for a condition that changes no state, the operand that decided an And or Or the last time read first.
func readInPass(value APLValue, sim *Simulation) bool {
	switch value := value.(type) {
	case *APLValueAnd:
		return value.readInPass(sim)
	case *APLValueOr:
		return value.readInPass(sim)
	case *APLValueNot:
		return !readInPass(value.val, sim)
	case *APLValueVariableRef:
		return value.readInPass(sim)
	}
	return value.GetBool(sim)
}

func (value *APLValueAnd) readInPass(sim *Simulation) bool {
	if !value.folded {
		return value.GetBool(sim)
	}
	last := value.lastFalse
	if last < len(value.readVals) && !readInPass(value.readVals[last], sim) {
		return false
	}
	for i, val := range value.readVals {
		if i != last && !readInPass(val, sim) {
			value.lastFalse = i
			return false
		}
	}
	return value.result
}

func (value *APLValueOr) readInPass(sim *Simulation) bool {
	if !value.folded {
		return value.GetBool(sim)
	}
	last := value.lastTrue
	if last < len(value.readVals) && readInPass(value.readVals[last], sim) {
		return true
	}
	for i, val := range value.readVals {
		if i != last && readInPass(val, sim) {
			value.lastTrue = i
			return true
		}
	}
	return value.result
}

func (v *APLValueVariableRef) readInPass(sim *Simulation) bool {
	if v.resolved == nil {
		return false
	}
	c := v.cache
	if gen := v.rot.evalGeneration; c.boolGeneration != gen {
		c.boolCache, c.boolGeneration = readInPass(v.resolved, sim), gen
	}
	return c.boolCache
}

// The least and most rage the condition can be true at.
func rageLimits(value APLValue, unit *Unit) (least, most float64) {
	least, most = math.Inf(-1), math.Inf(1)
	switch value := value.(type) {
	case *APLValueVariableRef:
		return rageLimits(value.resolved, unit)
	case *APLValueCompare:
		if rage, ok := value.lhs.(*APLValueCurrentRage); !ok || rage.unit != unit || !value.rhsConstant {
			return least, most
		}
		switch value.op {
		case proto.APLValueCompare_OpEq:
			return value.rhsFloat, value.rhsFloat
		case proto.APLValueCompare_OpLt, proto.APLValueCompare_OpLe:
			return least, value.rhsFloat
		case proto.APLValueCompare_OpGt, proto.APLValueCompare_OpGe:
			return value.rhsFloat, most
		}
	case *APLValueAnd:
		for _, val := range value.vals {
			valLeast, valMost := rageLimits(val, unit)
			least, most = max(least, valLeast), min(most, valMost)
		}
	case *APLValueOr:
		if len(value.vals) == 0 {
			return least, most
		}
		least, most = most, least
		for _, val := range value.vals {
			valLeast, valMost := rageLimits(val, unit)
			least, most = min(least, valLeast), max(most, valMost)
		}
	}
	return least, most
}

// Whether falseUntil reads anything in the value.
func readsTime(value APLValue) bool {
	switch value := value.(type) {
	case nil:
		return false
	case *APLValueVariableRef:
		return readsTime(value.resolved)
	case *APLValueCompare:
		switch value.lhs.(type) {
		case *APLValueRemainingTime, *APLValueNumberTargets:
			return value.rhsConstant
		}
	case *APLValueActionGroupUsed:
		return true
	case *APLValueAnd:
		return slices.ContainsFunc(value.vals, readsTime)
	case *APLValueOr:
		return slices.ContainsFunc(value.vals, readsTime)
	}
	return false
}

// The earliest time the value can read true: now when it reads true or can turn true at any time, and
// NeverExpires when nothing left in the iteration makes it true.
func falseUntil(value APLValue, sim *Simulation) time.Duration {
	switch value := value.(type) {
	case *APLValueVariableRef:
		return falseUntil(value.resolved, sim)
	case *APLValueActionGroupUsed:
		return TernaryDuration(value.GetBool(sim), sim.CurrentTime, NeverExpires)
	case *APLValueCompare:
		if !value.rhsConstant {
			break
		}
		switch value.lhs.(type) {
		case *APLValueRemainingTime:
			if value.GetBool(sim) {
				break
			}
			switch value.op {
			case proto.APLValueCompare_OpLt, proto.APLValueCompare_OpLe:
				return max(sim.CurrentTime, sim.Duration-value.rhsDuration)
			case proto.APLValueCompare_OpGt, proto.APLValueCompare_OpGe:
				return NeverExpires
			}
		case *APLValueNumberTargets:
			// The encounter holds every target it can bring up from the start.
			most := int32(len(sim.Encounter.AllTargetUnits))
			if value.op == proto.APLValueCompare_OpGt && value.rhsInt >= most ||
				value.op == proto.APLValueCompare_OpGe && value.rhsInt > most {
				return NeverExpires
			}
		}
	case *APLValueAnd:
		until := sim.CurrentTime
		for _, val := range value.vals {
			until = max(until, falseUntil(val, sim))
		}
		return until
	case *APLValueOr:
		until := NeverExpires
		for _, val := range value.vals {
			until = min(until, falseUntil(val, sim))
		}
		return until
	}
	return sim.CurrentTime
}

// Gives a cast, a Multidot, a Strict Sequence or a group reference whose condition changes no state its pass
// gate. Runs once the rotation is built, as a group reference replaces its group's conditions while it finalizes.
func (action *APLAction) setPassGate() {
	gate := passGate{}
	var unit *Unit
	switch impl := action.impl.(type) {
	case *APLActionCastSpell:
		gate.spell, unit = impl.spell, impl.spell.Unit
	case *APLActionCastFriendlySpell:
		gate.spell, unit = impl.spell, impl.spell.Unit
	case *APLActionMultidot, *APLActionStrictMultidot:
		// Each target's cast waits on the same timers. The max overlap is read ahead of them.
		gate.spell = castSpellOf(impl)
		unit = gate.spell.Unit
		for _, value := range impl.GetAPLValues() {
			if !readOnlyValue(value, unit, &gate.canCast, &gate.expects) {
				return
			}
		}
		gate.dots, _ = impl.(*APLActionStrictMultidot)
	case *APLActionStrictSequence:
		// A sequence that casts nothing does not wait on the GCD.
		if len(impl.subactionSpells) == 0 {
			return
		}
		gate.sequence, unit = impl, impl.unit
	case *APLActionGroupReference:
		gate.group, unit = impl, impl.rot.unit
	default:
		return
	}
	if action.condition != nil && !readOnlyValue(action.condition, unit, &gate.canCast, &gate.expects) {
		return
	}
	action.gate = &gate
}
