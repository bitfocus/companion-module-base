import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
	CompanionActionDefinition,
	CompanionBooleanFeedbackDefinition,
	CompanionLayeredButtonPresetDefinition,
	CompanionOptionValues,
	CompanionPresetDefinition,
	CompanionPresetDefinitions,
	CompanionPresetGroup,
	CompanionPresetLocalVariableInputField,
	CompanionPresetSection,
	CompanionSimplePresetDefinition,
	InstanceTypes,
	SomeButtonGraphicsElement,
} from '@companion-module/base'
import type { ActionManager } from '../actions.js'
import { getModuleApiFeatures } from '../api-features.js'
import type { FeedbackManager } from '../feedback.js'
import { sanitisePresetDefinitions } from '../presets.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal action definition with the given option ids */
function makeActionDef(...optionIds: string[]): CompanionActionDefinition {
	return {
		name: 'Action',
		options: optionIds.map((id) => ({ type: 'textinput' as const, id, label: id })),
		callback: vi.fn(),
	}
}

/** Minimal boolean feedback definition with the given option ids */
function makeFeedbackDef(...optionIds: string[]): CompanionBooleanFeedbackDefinition<CompanionOptionValues> {
	return {
		type: 'boolean',
		name: 'Feedback',
		defaultStyle: {},
		options: optionIds.map((id) => ({ type: 'textinput' as const, id, label: id })),
		callback: vi.fn(),
	}
}

function makeManagers(
	actions: Record<string, CompanionActionDefinition> = {},
	feedbacks: Record<string, CompanionBooleanFeedbackDefinition<CompanionOptionValues>> = {},
): { actionsManager: ActionManager; feedbacksManager: FeedbackManager } {
	return {
		actionsManager: {
			getDefinitionIds: () => Object.keys(actions),
			getDefinition: (id: string) => actions[id],
		} as unknown as ActionManager,
		feedbacksManager: {
			getDefinitionIds: () => Object.keys(feedbacks),
			getDefinition: (id: string) => feedbacks[id],
		} as unknown as FeedbackManager,
	}
}

const NO_STRUCTURE: CompanionPresetSection<InstanceTypes>[] = []

function run(
	presets: CompanionPresetDefinitions<InstanceTypes>,
	actions: Record<string, CompanionActionDefinition> = {},
	feedbacks: Record<string, CompanionBooleanFeedbackDefinition<CompanionOptionValues>> = {},
	structure: CompanionPresetSection<InstanceTypes>[] = NO_STRUCTURE,
	moduleApiVersion = '2.1.0',
): ReturnType<typeof sanitisePresetDefinitions> {
	const { actionsManager, feedbacksManager } = makeManagers(actions, feedbacks)
	return sanitisePresetDefinitions(
		actionsManager,
		feedbacksManager,
		structure,
		presets,
		getModuleApiFeatures(moduleApiVersion).presets,
	)
}

function validSimple(
	overrides: {
		name?: string
		feedbacks?: CompanionSimplePresetDefinition<InstanceTypes>['feedbacks']
		steps?: CompanionSimplePresetDefinition<InstanceTypes>['steps']
	} = {},
): CompanionSimplePresetDefinition<InstanceTypes> {
	return {
		type: 'simple',
		name: overrides.name ?? 'My Preset',
		style: { text: '', size: 'auto', color: 0xffffff, bgcolor: 0 },
		feedbacks: overrides.feedbacks ?? [],
		steps: overrides.steps ?? [{ down: [], up: [] }],
	}
}

function validLayered(
	overrides: {
		name?: string
		elements?: CompanionLayeredButtonPresetDefinition<InstanceTypes>['elements']
		feedbacks?: CompanionLayeredButtonPresetDefinition<InstanceTypes>['feedbacks']
		steps?: CompanionLayeredButtonPresetDefinition<InstanceTypes>['steps']
	} = {},
): CompanionLayeredButtonPresetDefinition<InstanceTypes> {
	return {
		type: 'layered',
		name: overrides.name ?? 'My Layered Preset',
		// { type: 'box' } is the simplest valid element (all other fields are optional)
		elements: overrides.elements ?? [{ type: 'box', id: 'el1' }],
		feedbacks: overrides.feedbacks ?? [],
		steps: overrides.steps ?? [{ down: [], up: [] }],
	}
}

/** Build a section that directly references every given preset ID, suppressing cross-ref warnings. */
function structureFor(...ids: string[]): CompanionPresetSection<InstanceTypes>[] {
	return [{ id: 's1', name: 'Section', definitions: ids }]
}

// ---------------------------------------------------------------------------
// Logger capture
// ---------------------------------------------------------------------------

afterEach(() => {
	global.COMPANION_LOGGER = undefined
})

/** Returns all warn messages emitted during the call */
function runCapture(
	presets: CompanionPresetDefinitions<InstanceTypes>,
	actions: Record<string, CompanionActionDefinition> = {},
	feedbacks: Record<string, CompanionBooleanFeedbackDefinition<CompanionOptionValues>> = {},
	structure: CompanionPresetSection<InstanceTypes>[] = NO_STRUCTURE,
	moduleApiVersion = '2.1.0',
): string[] {
	const messages: string[] = []
	const prev = global.COMPANION_LOGGER
	global.COMPANION_LOGGER = (_source, level, message) => {
		if (level === 'warn') messages.push(message)
	}
	try {
		run(presets, actions, feedbacks, structure, moduleApiVersion)
	} finally {
		global.COMPANION_LOGGER = prev
	}
	return messages
}

/** Returns both warn messages and the sanitised result */
function runSanitise(
	presets: CompanionPresetDefinitions<InstanceTypes>,
	actions: Record<string, CompanionActionDefinition> = {},
	feedbacks: Record<string, CompanionBooleanFeedbackDefinition<CompanionOptionValues>> = {},
	structure: CompanionPresetSection<InstanceTypes>[] = NO_STRUCTURE,
	moduleApiVersion = '2.1.0',
): { result: ReturnType<typeof sanitisePresetDefinitions>; msgs: string[] } {
	const msgs: string[] = []
	const prev = global.COMPANION_LOGGER
	global.COMPANION_LOGGER = (_source, level, message) => {
		if (level === 'warn') msgs.push(message)
	}
	let result: ReturnType<typeof sanitisePresetDefinitions>
	try {
		result = run(presets, actions, feedbacks, structure, moduleApiVersion)
	} finally {
		global.COMPANION_LOGGER = prev
	}
	return { result, msgs }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('validatePresetDefinitions', () => {
	describe('skipping', () => {
		it('does not warn for an empty preset map', () => {
			const msgs = runCapture({})
			expect(msgs).toHaveLength(0)
		})

		it('skips null/undefined preset entries silently (no errors/feedback/action warnings)', () => {
			// undefined entries are skipped but their key still appears in cross-ref; use matching structure
			const { result, msgs } = runSanitise({ p1: undefined }, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('errors') || m.includes('feedback') || m.includes('action'))).toBe(false)
			expect(result.presets).not.toHaveProperty('p1')
		})

		it('skips presets with an unrecognised type silently (no errors/feedback/action warnings)', () => {
			const unknown = {
				type: 'unknown',
				name: 'X',
				feedbacks: [],
				steps: [],
			} as unknown as CompanionPresetDefinition<InstanceTypes>
			const { result, msgs } = runSanitise({ p1: unknown }, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('errors') || m.includes('feedback') || m.includes('action'))).toBe(false)
			expect(result.presets).not.toHaveProperty('p1')
		})
	})

	describe('banned prop IDs', () => {
		it('flags a preset keyed on __proto__ (constructed via defineProperty)', () => {
			// Object literal syntax { __proto__: x } sets the prototype, not an own property,
			// so we must use defineProperty to create an enumerable own key named '__proto__'.
			const presets: CompanionPresetDefinitions<InstanceTypes> = {}
			Object.defineProperty(presets, '__proto__', {
				value: validSimple({ name: 'Evil' }),
				enumerable: true,
				configurable: true,
			})
			const msgs = runCapture(presets)
			expect(msgs.some((m) => m.includes('Evil') || m.includes('__proto__'))).toBe(true)
		})

		it('flags a preset keyed on constructor', () => {
			// 'constructor' is a valid string key in a Record type
			const presets: CompanionPresetDefinitions<InstanceTypes> = { constructor: validSimple({ name: 'Bad' }) }
			const msgs = runCapture(presets)
			expect(msgs.some((m) => m.includes('Bad') || m.includes('constructor'))).toBe(true)
		})
	})

	describe('simple preset — structural validation', () => {
		it('passes a fully valid simple preset without warnings', () => {
			const msgs = runCapture(
				{ p1: validSimple() },
				{ myAction: makeActionDef() },
				{ myFeedback: makeFeedbackDef() },
				structureFor('p1'),
			)
			expect(msgs).toHaveLength(0)
		})

		it('fails when steps is missing', () => {
			const bad = { ...validSimple(), steps: undefined as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('My Preset') && m.includes('errors'))).toBe(true)
		})

		it('fails when steps is not an array', () => {
			const bad = { ...validSimple(), steps: 'bad' as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})

		it('fails when feedbacks is missing', () => {
			const bad = { ...validSimple(), feedbacks: undefined as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})

		it('fails when style is missing', () => {
			const bad = { ...validSimple(), style: undefined as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})

		it('fails when style is a non-object', () => {
			const bad = { ...validSimple(), style: 'bad' as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})
	})

	describe('simple preset — feedback ID validation', () => {
		it('warns when a feedback references an unknown feedback definition', () => {
			const msgs = runCapture({
				p1: validSimple({
					feedbacks: [{ feedbackId: 'missing', options: {} }],
				}),
			})
			expect(msgs.some((m) => m.includes('unknown feedback definitions') && m.includes('My Preset'))).toBe(true)
		})

		it('does not warn when a feedback references a known definition', () => {
			const msgs = runCapture(
				{ p1: validSimple({ feedbacks: [{ feedbackId: 'fb1', options: {} }] }) },
				{},
				{ fb1: makeFeedbackDef() },
			)
			expect(msgs.some((m) => m.includes('unknown feedback definitions'))).toBe(false)
		})
	})

	describe('simple preset — feedback option key validation', () => {
		it('warns when a feedback uses an option key not in the definition', () => {
			const msgs = runCapture(
				{ p1: validSimple({ feedbacks: [{ feedbackId: 'fb1', options: { unknownKey: 'val' } }] }) },
				{},
				{ fb1: makeFeedbackDef('validKey') },
			)
			expect(msgs.some((m) => m.includes('unknown feedback option keys') && m.includes('My Preset'))).toBe(true)
		})

		it('does not warn when feedback options only use declared keys', () => {
			const msgs = runCapture(
				{ p1: validSimple({ feedbacks: [{ feedbackId: 'fb1', options: { validKey: 'val' } }] }) },
				{},
				{ fb1: makeFeedbackDef('validKey') },
			)
			expect(msgs.some((m) => m.includes('unknown feedback option keys'))).toBe(false)
		})
	})

	describe('simple preset — action ID validation', () => {
		it('warns when a down action references an unknown action definition', () => {
			const msgs = runCapture({
				p1: validSimple({
					steps: [{ down: [{ actionId: 'missing', options: {} }], up: [] }],
				}),
			})
			expect(msgs.some((m) => m.includes('unknown action definitions') && m.includes('My Preset'))).toBe(true)
		})

		it('warns when an up action references an unknown action definition', () => {
			const msgs = runCapture({
				p1: validSimple({
					steps: [{ down: [], up: [{ actionId: 'nope', options: {} }] }],
				}),
			})
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(true)
		})

		it('warns when a rotate_left action is unknown', () => {
			const msgs = runCapture({
				p1: validSimple({
					steps: [{ down: [], up: [], rotate_left: [{ actionId: 'bad', options: {} }] }],
				}),
			})
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(true)
		})

		it('warns when a rotate_right action is unknown', () => {
			const msgs = runCapture({
				p1: validSimple({
					steps: [{ down: [], up: [], rotate_right: [{ actionId: 'bad', options: {} }] }],
				}),
			})
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(true)
		})

		it('warns when a numbered delay-group action (array form) is unknown', () => {
			const msgs = runCapture({
				p1: validSimple({
					steps: [{ down: [], up: [], 500: [{ actionId: 'missing', options: {} }] }],
				}),
			})
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(true)
		})

		it('warns when a numbered delay-group action (object form) is unknown', () => {
			const msgs = runCapture({
				p1: validSimple({
					steps: [{ down: [], up: [], 500: { actions: [{ actionId: 'missing', options: {} }] } }],
				}),
			})
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(true)
		})

		it('does not warn when all actions are known', () => {
			const msgs = runCapture(
				{
					p1: validSimple({
						steps: [{ down: [{ actionId: 'act1', options: {} }], up: [] }],
					}),
				},
				{ act1: makeActionDef() },
			)
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(false)
		})
	})

	describe('simple preset — action option key validation', () => {
		it('warns when an action uses an option key not in the definition', () => {
			const msgs = runCapture(
				{
					p1: validSimple({
						steps: [{ down: [{ actionId: 'act1', options: { unknownKey: 'val' } }], up: [] }],
					}),
				},
				{ act1: makeActionDef('validKey') },
			)
			expect(msgs.some((m) => m.includes('unknown action option keys') && m.includes('My Preset'))).toBe(true)
		})

		it('does not warn when action options only use declared keys', () => {
			const msgs = runCapture(
				{
					p1: validSimple({
						steps: [{ down: [{ actionId: 'act1', options: { validKey: 'val' } }], up: [] }],
					}),
				},
				{ act1: makeActionDef('validKey') },
			)
			expect(msgs.some((m) => m.includes('unknown action option keys'))).toBe(false)
		})

		it('warns for a bad option key in a numbered delay group', () => {
			const msgs = runCapture(
				{
					p1: validSimple({
						steps: [{ down: [], up: [], 200: [{ actionId: 'act1', options: { bad: 'x' } }] }],
					}),
				},
				{ act1: makeActionDef('good') },
			)
			expect(msgs.some((m) => m.includes('unknown action option keys'))).toBe(true)
		})
	})

	describe('layered preset — structural validation', () => {
		it('passes a fully valid layered preset without warnings', () => {
			const msgs = runCapture({ p1: validLayered() }, {}, {}, structureFor('p1'))
			expect(msgs).toHaveLength(0)
		})

		it('fails when elements is missing', () => {
			const bad = { ...validLayered(), elements: undefined as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})

		it('fails when elements is not an array', () => {
			const bad = { ...validLayered(), elements: 'bad' as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})

		it('fails when steps is missing', () => {
			const bad = { ...validLayered(), steps: undefined as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})

		it('fails when feedbacks is missing', () => {
			const bad = { ...validLayered(), feedbacks: undefined as any }
			const msgs = runCapture({ p1: bad })
			expect(msgs.some((m) => m.includes('errors'))).toBe(true)
		})
	})

	describe('layered preset — element type validation', () => {
		it('does not warn for all valid element types at top level', () => {
			// Cast required: composite.options can't be satisfied with bare literals;
			// this test exercises the runtime type validator, not TypeScript completeness.
			const elements: SomeButtonGraphicsElement[] = [
				{ type: 'text', text: { value: '', isExpression: false } },
				{ type: 'image', base64Image: { value: null, isExpression: false } },
				{ type: 'box' },
				{ type: 'line' },
				{ type: 'circle' },
				{ type: 'composite', elementId: 'x', options: {} },
				{ type: 'group', children: [] },
			]
			const msgs = runCapture({ p1: validLayered({ elements }) })
			expect(msgs.some((m) => m.includes('unrecognised types'))).toBe(false)
		})

		it('warns when an element has an unrecognised type', () => {
			// Deliberately invalid element type — cast required
			const elements: SomeButtonGraphicsElement[] = [{ type: 'rectangle' as any }]
			const msgs = runCapture({ p1: validLayered({ elements }) })
			expect(msgs.some((m) => m.includes('invalid elements') && m.includes('My Layered Preset'))).toBe(true)
		})

		it('warns for an unrecognised type nested inside a group', () => {
			// Deliberately invalid child type — cast required
			const badChild: SomeButtonGraphicsElement[] = [{ type: 'bad_child' as any }]
			const msgs = runCapture({
				p1: validLayered({ elements: [{ type: 'group', children: badChild }] }),
			})
			expect(msgs.some((m) => m.includes('invalid elements'))).toBe(true)
		})

		it('does not warn for valid types nested inside a group', () => {
			const children: SomeButtonGraphicsElement[] = [
				{ type: 'text', text: { value: '', isExpression: false } },
				{ type: 'box' },
			]
			const msgs = runCapture({
				p1: validLayered({
					elements: [{ type: 'group', children }],
				}),
			})
			expect(msgs.some((m) => m.includes('unrecognised types'))).toBe(false)
		})
	})

	describe('layered preset — style override element ID validation', () => {
		it('does not warn when styleOverride elementId matches a declared element', () => {
			const msgs = runCapture(
				{
					p1: validLayered({
						elements: [{ type: 'box', id: 'el1' }],
						feedbacks: [
							{
								feedbackId: 'fb1',
								options: {},
								styleOverrides: [
									{ elementId: 'el1', elementProperty: 'color', override: { isExpression: false as const, value: 0 } },
								],
							},
						],
					}),
				},
				{},
				{ fb1: makeFeedbackDef() },
			)
			expect(msgs.some((m) => m.includes('unknown element IDs'))).toBe(false)
		})

		it('warns when styleOverride elementId does not match any declared element', () => {
			const msgs = runCapture(
				{
					p1: validLayered({
						elements: [{ type: 'box', id: 'el1' }],
						feedbacks: [
							{
								feedbackId: 'fb1',
								options: {},
								styleOverrides: [
									{
										elementId: 'nonexistent',
										elementProperty: 'color',
										override: { isExpression: false as const, value: 0 },
									},
								],
							},
						],
					}),
				},
				{},
				{ fb1: makeFeedbackDef() },
			)
			expect(msgs.some((m) => m.includes('unknown element IDs') && m.includes('My Layered Preset'))).toBe(true)
		})

		it('resolves element IDs nested inside group children', () => {
			const msgs = runCapture(
				{
					p1: validLayered({
						elements: [{ type: 'group', children: [{ type: 'box', id: 'nested' }] }],
						feedbacks: [
							{
								feedbackId: 'fb1',
								options: {},
								styleOverrides: [
									{
										elementId: 'nested',
										elementProperty: 'color',
										override: { isExpression: false as const, value: 0 },
									},
								],
							},
						],
					}),
				},
				{},
				{ fb1: makeFeedbackDef() },
			)
			expect(msgs.some((m) => m.includes('unknown element IDs'))).toBe(false)
		})
	})

	describe('layered preset — feedback and action validation (same as simple)', () => {
		it('warns on unknown feedback ID in a layered preset', () => {
			const msgs = runCapture({
				p1: validLayered({ feedbacks: [{ feedbackId: 'missing', options: {}, styleOverrides: [] }] }),
			})
			expect(msgs.some((m) => m.includes('unknown feedback definitions'))).toBe(true)
		})

		it('warns on unknown action ID in a layered preset step', () => {
			const msgs = runCapture({
				p1: validLayered({ steps: [{ down: [{ actionId: 'gone', options: {} }], up: [] }] }),
			})
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(true)
		})
	})

	describe('cross-reference validation (structure ↔ presets)', () => {
		it('does not warn when all presets are referenced and all references resolve', () => {
			const msgs = runCapture({ p1: validSimple() }, {}, {}, [{ id: 's1', name: 'Section', definitions: ['p1'] }])
			expect(msgs.some((m) => m.includes('not referenced') || m.includes('do not exist'))).toBe(false)
		})

		it('warns when a preset exists but is not referenced by structure', () => {
			const msgs = runCapture({ p1: validSimple() }, {}, {}, [{ id: 's1', name: 'Section', definitions: [] }])
			expect(msgs.some((m) => m.includes('not referenced by structure') && m.includes('p1'))).toBe(true)
		})

		it('warns when structure references a preset ID that does not exist', () => {
			const msgs = runCapture({}, {}, {}, [{ id: 's1', name: 'Section', definitions: ['p1'] }])
			expect(msgs.some((m) => m.includes('do not exist in presets') && m.includes('p1'))).toBe(true)
		})

		it('does not warn "not referenced" for undefined preset entries', () => {
			const msgs = runCapture({ p1: undefined }, {}, {}, [{ id: 's1', name: 'Section', definitions: [] }])
			expect(msgs.some((m) => m.includes('not referenced by structure'))).toBe(false)
		})

		it('warns when structure references a key whose preset value is undefined', () => {
			const msgs = runCapture({ p1: undefined }, {}, {}, [{ id: 's1', name: 'Section', definitions: ['p1'] }])
			expect(msgs.some((m) => m.includes('do not exist in presets') && m.includes('p1'))).toBe(true)
		})

		it('resolves preset references inside simple groups', () => {
			const msgs = runCapture({ p1: validSimple() }, {}, {}, [
				{
					id: 's1',
					name: 'Section',
					definitions: [{ id: 'g1', type: 'simple', name: 'Group', presets: ['p1'] }],
				},
			])
			expect(msgs.some((m) => m.includes('not referenced by structure'))).toBe(false)
		})

		it('resolves preset references inside template groups', () => {
			const msgs = runCapture({ p1: validSimple() }, {}, {}, [
				{
					id: 's1',
					name: 'Section',
					definitions: [
						{
							id: 'g1',
							type: 'template',
							name: 'Template',
							presetId: 'p1',
							templateVariableName: 'v',
							templateValues: [],
						},
					],
				},
			])
			expect(msgs.some((m) => m.includes('not referenced by structure'))).toBe(false)
		})
	})

	describe('duplicate structure ids', () => {
		const presets = { p1: validSimple(), p2: validSimple() }

		function templateGroup(id: string, presetId: string): CompanionPresetGroup<InstanceTypes> {
			return { id, type: 'template', name: 'Template', presetId, templateVariableName: 'v', templateValues: [] }
		}

		it('does not warn when all ids are unique', () => {
			const msgs = runCapture(presets, {}, {}, [
				{ id: 's1', name: 'Section 1', definitions: [templateGroup('g1', 'p1'), templateGroup('g2', 'p2')] },
				// Definition ids only need to be unique within their section
				{ id: 's2', name: 'Section 2', definitions: [templateGroup('g1', 'p1')] },
			])
			expect(msgs).toHaveLength(0)
		})

		it('warns when a section id is used more than once', () => {
			const msgs = runCapture(presets, {}, {}, [
				{ id: 's1', name: 'Section 1', definitions: ['p1'] },
				{ id: 's1', name: 'Section 2', definitions: ['p2'] },
			])
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('section ids are used more than once')
			expect(msgs[0]).toContain('s1')
		})

		it('warns when a group id is used more than once within a section', () => {
			const msgs = runCapture(presets, {}, {}, [
				{
					id: 's1',
					name: 'Section',
					definitions: [
						templateGroup('g1', 'p1'),
						{ id: 'g1', type: 'simple', name: 'Group', presets: ['p2'] },
						templateGroup('g2', 'p1'),
					],
				},
			])
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('definition ids are used more than once')
			expect(msgs[0]).toContain('s1/g1')
			expect(msgs[0]).not.toContain('g2')
		})

		it('warns when a preset reference is used more than once within a section', () => {
			const msgs = runCapture(presets, {}, {}, [{ id: 's1', name: 'Section', definitions: ['p1', 'p2', 'p1'] }])
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('definition ids are used more than once')
			expect(msgs[0]).toContain('s1/p1')
		})
	})

	describe('multiple presets', () => {
		it('reports all invalid presets in a single warning message', () => {
			const msgs = runCapture({
				p1: validSimple({ name: 'Alpha', feedbacks: [{ feedbackId: 'bad', options: {} }] }),
				p2: validSimple({ name: 'Beta', feedbacks: [{ feedbackId: 'bad', options: {} }] }),
			})
			const warn = msgs.find((m) => m.includes('unknown feedback definitions'))
			expect(warn).toBeDefined()
			expect(warn).toContain('Alpha')
			expect(warn).toContain('Beta')
		})
	})

	describe('return value', () => {
		it('returns empty presets and given structure for empty input', () => {
			const { result } = runSanitise({})
			expect(result.presets).toEqual({})
			expect(result.structure).toStrictEqual([])
		})

		it('includes valid simple presets in result', () => {
			const { result } = runSanitise({ p1: validSimple() }, {}, {}, structureFor('p1'))
			expect(result.presets).toHaveProperty('p1')
		})

		it('includes valid layered presets in result', () => {
			const { result } = runSanitise({ p1: validLayered() }, {}, {}, structureFor('p1'))
			expect(result.presets).toHaveProperty('p1')
		})

		it('excludes presets that fail structural validation', () => {
			const bad = { ...validSimple(), steps: undefined as any }
			const { result } = runSanitise({ p1: bad })
			expect(result.presets).not.toHaveProperty('p1')
		})

		it('excludes presets with invalid elements', () => {
			const { result } = runSanitise({
				p1: validLayered({ elements: [{ type: 'rectangle' as any }] }),
			})
			expect(result.presets).not.toHaveProperty('p1')
		})

		it('excludes banned-id presets from result', () => {
			const { result } = runSanitise({ constructor: validSimple() })
			expect(result.presets).not.toHaveProperty('constructor')
		})

		it('uses Zod-parsed elements in returned layered preset', () => {
			const elements: SomeButtonGraphicsElement[] = [{ type: 'box', id: 'el1' }]
			const { result } = runSanitise({ p1: validLayered({ elements }) }, {}, {}, structureFor('p1'))
			const returned = result.presets['p1'] as CompanionLayeredButtonPresetDefinition<InstanceTypes>
			expect(returned.elements).toEqual(elements)
		})

		it('passes structure through to result', () => {
			const structure = structureFor('p1')
			const { result } = runSanitise({ p1: validSimple() }, {}, {}, structure)
			expect(result.structure).toStrictEqual(structure)
		})
	})

	describe('internal action/feedback references', () => {
		it('forwards an allowed internal action without flagging it as unknown', () => {
			const presets = {
				p1: validSimple({
					steps: [
						{
							down: [
								{ actionId: 'internal:wait', options: { time: 500 } },
								{ actionId: 'my-action', options: { opt1: 'val' } },
							],
							up: [],
						},
					],
				}),
			} as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, { 'my-action': makeActionDef('opt1') }, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(false)
			expect(msgs.some((m) => m.includes('have been removed'))).toBe(false)
			const returned = result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>
			expect(returned.steps[0].down.map((a) => a.actionId)).toEqual(['internal:wait', 'my-action'])
		})

		it('forwards an allowed internal feedback without flagging it as unknown', () => {
			const presets = {
				p1: validSimple({
					feedbacks: [{ feedbackId: 'internal:checkExpression', options: { expression: '1 > 0' }, style: {} }],
				}),
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('unknown feedback definitions'))).toBe(false)
			const returned = result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>
			expect(returned.feedbacks.map((f) => f.feedbackId)).toEqual(['internal:checkExpression'])
		})

		it('drops an internal action the module is too old to use, and warns', () => {
			const presets = {
				p1: validSimple({
					steps: [{ down: [{ actionId: 'internal:wait', options: { time: 500 } }], up: [] }],
				}),
			} as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'), '2.0.0')
			expect(msgs.some((m) => m.includes('have been removed') && m.includes('My Preset'))).toBe(true)
			const returned = result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>
			expect(returned.steps[0].down).toHaveLength(0)
		})

		it('drops an unknown internal id regardless of version, and warns', () => {
			const presets = {
				p1: validSimple({
					feedbacks: [{ feedbackId: 'internal:nonexistent', options: {}, style: {} }],
				}),
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('have been removed'))).toBe(true)
			const returned = result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>
			expect(returned.feedbacks).toHaveLength(0)
		})

		it('drops disallowed internal actions in numbered delay groups too', () => {
			const presets = {
				p1: validSimple({
					steps: [{ down: [], up: [], 1000: [{ actionId: 'internal:nope', options: {} }] }],
				}),
			} as CompanionPresetDefinitions<InstanceTypes>
			const { result } = runSanitise(presets, {}, {}, structureFor('p1'))
			const returned = result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>
			expect((returned.steps[0] as any)[1000]).toHaveLength(0)
		})

		it('forwards an allowed building block and keeps its allowed internal children', () => {
			const presets = {
				p1: {
					type: 'simple',
					name: 'My Preset',
					style: { text: '', size: 'auto', color: 0xffffff, bgcolor: 0 },
					feedbacks: [],
					steps: [
						{
							down: [
								{
									actionId: 'internal:logicIf',
									options: {},
									children: {
										condition: [{ feedbackId: 'internal:checkExpression', options: { expression: '1 > 0' } }],
										actions: [{ actionId: 'internal:wait', options: { time: 1 } }],
									},
								},
							],
							up: [],
						},
					],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('have been removed'))).toBe(false)
			const block = (result.presets['p1'] as any).steps[0].down[0]
			expect(block.children.actions.map((a: any) => a.actionId)).toEqual(['internal:wait'])
			expect(block.children.condition.map((f: any) => f.feedbackId)).toEqual(['internal:checkExpression'])
		})

		it('drops a disallowed internal entry nested inside a building block child group, and warns', () => {
			const presets = {
				p1: {
					type: 'simple',
					name: 'My Preset',
					style: { text: '', size: 'auto', color: 0xffffff, bgcolor: 0 },
					feedbacks: [],
					steps: [
						{
							down: [
								{
									actionId: 'internal:logicIf',
									options: {},
									children: {
										condition: [{ feedbackId: 'internal:checkExpression', options: { expression: '1 > 0' } }],
										actions: [
											{ actionId: 'internal:wait', options: { time: 1 } },
											{ actionId: 'internal:nope', options: {} },
										],
									},
								},
							],
							up: [],
						},
					],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('have been removed') && m.includes('My Preset'))).toBe(true)
			const block = (result.presets['p1'] as any).steps[0].down[0]
			expect(block.children.actions).toHaveLength(1)
			expect(block.children.actions[0].actionId).toBe('internal:wait')
		})

		it('drops a disallowed internal entry nested two levels deep', () => {
			const presets = {
				p1: {
					type: 'simple',
					name: 'My Preset',
					style: { text: '', size: 'auto', color: 0xffffff, bgcolor: 0 },
					feedbacks: [],
					steps: [
						{
							down: [
								{
									actionId: 'internal:logicIf',
									options: {},
									children: {
										condition: [],
										actions: [
											{
												actionId: 'internal:actionGroup',
												options: {},
												children: {
													default: [
														{ actionId: 'internal:nope', options: {} },
														{ actionId: 'internal:wait', options: { time: 1 } },
													],
												},
											},
										],
									},
								},
							],
							up: [],
						},
					],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('have been removed'))).toBe(true)
			const group = (result.presets['p1'] as any).steps[0].down[0].children.actions[0]
			expect(group.children.default).toHaveLength(1)
			expect(group.children.default[0].actionId).toBe('internal:wait')
		})
	})

	describe('module entries nested in building-block children', () => {
		/** A preset with a single internal:logicIf block containing the given child groups */
		function presetWithBlockChildren(children: Record<string, unknown[]>): CompanionPresetDefinitions<InstanceTypes> {
			return {
				p1: {
					type: 'simple',
					name: 'My Preset',
					style: { text: '', size: 'auto', color: 0xffffff, bgcolor: 0 },
					feedbacks: [],
					steps: [
						{
							down: [{ actionId: 'internal:logicIf', options: {}, children }],
							up: [],
						},
					],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
		}

		it('warns for an unknown module action nested inside building-block children', () => {
			const presets = presetWithBlockChildren({
				condition: [],
				actions: [{ actionId: 'missing-action', options: {} }],
			})
			const msgs = runCapture(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('unknown action definitions') && m.includes('My Preset'))).toBe(true)
		})

		it('warns for an unknown module feedback nested inside a condition group', () => {
			const presets = presetWithBlockChildren({
				condition: [{ feedbackId: 'missing-feedback', options: {} }],
				actions: [],
			})
			const msgs = runCapture(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('unknown feedback definitions') && m.includes('My Preset'))).toBe(true)
		})

		it('warns for unknown option keys on a nested module action', () => {
			const presets = presetWithBlockChildren({
				condition: [],
				actions: [{ actionId: 'my-action', options: { nope: 1 } }],
			})
			const msgs = runCapture(presets, { 'my-action': makeActionDef('opt1') }, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('unknown action option keys') && m.includes('My Preset'))).toBe(true)
		})

		it('warns for unknown option keys on a nested module feedback', () => {
			const presets = presetWithBlockChildren({
				condition: [{ feedbackId: 'my-feedback', options: { nope: 1 } }],
				actions: [],
			})
			const msgs = runCapture(presets, {}, { 'my-feedback': makeFeedbackDef('opt1') }, structureFor('p1'))
			expect(msgs.some((m) => m.includes('unknown feedback option keys') && m.includes('My Preset'))).toBe(true)
		})

		it('does not warn for valid module entries nested inside building-block children', () => {
			const presets = presetWithBlockChildren({
				condition: [{ feedbackId: 'my-feedback', options: { opt1: 'a' } }],
				actions: [{ actionId: 'my-action', options: { opt1: 'b' } }],
			})
			const msgs = runCapture(
				presets,
				{ 'my-action': makeActionDef('opt1') },
				{ 'my-feedback': makeFeedbackDef('opt1') },
				structureFor('p1'),
			)
			expect(msgs).toHaveLength(0)
		})

		it('does not validate the children of a dropped internal entry', () => {
			const presets = {
				p1: {
					type: 'simple',
					name: 'My Preset',
					style: { text: '', size: 'auto', color: 0xffffff, bgcolor: 0 },
					feedbacks: [],
					steps: [
						{
							down: [
								{
									actionId: 'internal:nope',
									options: {},
									children: { actions: [{ actionId: 'missing-action', options: {} }] },
								},
							],
							up: [],
						},
					],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const msgs = runCapture(presets, {}, {}, structureFor('p1'))
			// The whole block is dropped, so its children must not produce unknown-id warnings
			expect(msgs.some((m) => m.includes('have been removed'))).toBe(true)
			expect(msgs.some((m) => m.includes('unknown action definitions'))).toBe(false)
		})
	})

	describe('action storeResult', () => {
		const actions = {
			'with-result': { ...makeActionDef(), hasResult: true },
			'without-result': makeActionDef(),
		} as Record<string, CompanionActionDefinition>

		const storeOut = { type: 'local-variable', variableName: 'out' }

		function presetWithActions(down: unknown[]): CompanionPresetDefinitions<InstanceTypes> {
			return {
				p1: {
					...validSimple({ steps: [{ down: down as any, up: [] }] }),
					localVariables: [
						{ variableName: 'out', variableType: 'simple', startupValue: 0 },
						{ variableName: 'fb', variableType: 'feedback', feedbackId: 'my-feedback', options: {} },
					],
				},
			}
		}

		function returnedDown(result: ReturnType<typeof sanitisePresetDefinitions>): any[] {
			return (result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>).steps[0].down
		}

		it('keeps a valid storeResult without warning', () => {
			const { result, msgs } = runSanitise(
				presetWithActions([{ actionId: 'with-result', options: {}, storeResult: storeOut }]),
				actions,
				{},
				structureFor('p1'),
				'2.2.0',
			)
			expect(msgs).toHaveLength(0)
			expect(returnedDown(result)[0].storeResult).toEqual(storeOut)
		})

		it.each([
			['an action without a result', { actionId: 'without-result', options: {}, storeResult: storeOut }],
			['an internal action', { actionId: 'internal:wait', options: { time: 1 }, storeResult: storeOut }],
			[
				'an undeclared local variable',
				{ actionId: 'with-result', options: {}, storeResult: { type: 'local-variable', variableName: 'other' } },
			],
			[
				'a non-local variable',
				{ actionId: 'with-result', options: {}, storeResult: { type: 'custom-variable', variableName: 'out' } },
			],
			[
				'a feedback local variable',
				{ actionId: 'with-result', options: {}, storeResult: { type: 'local-variable', variableName: 'fb' } },
			],
			['a malformed value', { actionId: 'with-result', options: {}, storeResult: 'out' }],
		])('drops storeResult for %s, keeping the action, and warns', (_desc, action) => {
			const { result, msgs } = runSanitise(presetWithActions([action]), actions, {}, structureFor('p1'), '2.2.0')
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('storing their result')
			expect(msgs[0]).toContain('My Preset')
			const down = returnedDown(result)
			expect(down).toHaveLength(1)
			expect(down[0].actionId).toBe(action.actionId)
			expect(down[0]).not.toHaveProperty('storeResult')
		})

		it('drops an otherwise valid storeResult when the module api version is too old, and warns', () => {
			const { result, msgs } = runSanitise(
				presetWithActions([{ actionId: 'with-result', options: {}, storeResult: storeOut }]),
				actions,
				{},
				structureFor('p1'),
				'2.1.0',
			)
			expect(msgs.some((m) => m.includes('storing their result'))).toBe(true)
			expect(returnedDown(result)[0]).not.toHaveProperty('storeResult')
		})

		it('sanitises storeResult nested in building-block children', () => {
			const { result, msgs } = runSanitise(
				presetWithActions([
					{
						actionId: 'internal:actionGroup',
						options: {},
						children: {
							default: [
								{ actionId: 'with-result', options: {}, storeResult: storeOut },
								{ actionId: 'without-result', options: {}, storeResult: storeOut },
							],
						},
					},
				]),
				actions,
				{},
				structureFor('p1'),
				'2.2.0',
			)
			expect(msgs.some((m) => m.includes('storing their result'))).toBe(true)
			const children = returnedDown(result)[0].children.default
			expect(children[0].storeResult).toEqual(storeOut)
			expect(children[1]).not.toHaveProperty('storeResult')
		})

		it('drops storeResult targeting an expression local variable, and warns', () => {
			const presets = presetWithActions([
				{ actionId: 'with-result', options: {}, storeResult: { type: 'local-variable', variableName: 'expr' } },
			])
			const preset = presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>
			preset.localVariables!.push({ variableName: 'expr', variableType: 'expression', expression: '1 + 2' })

			const { result, msgs } = runSanitise(presets, actions, {}, structureFor('p1'), '2.3.0')
			expect(msgs.some((m) => m.includes('storing their result'))).toBe(true)
			expect(returnedDown(result)[0]).not.toHaveProperty('storeResult')
		})
	})

	describe('expression local variables', () => {
		const exprVar = { variableName: 'expr', variableType: 'expression', expression: '$(this:a) + 1' } as const
		const simpleVar = { variableName: 'a', variableType: 'simple', startupValue: 1 } as const

		function presetWithLocalVariables(localVariables: unknown[]): CompanionPresetDefinitions<InstanceTypes> {
			return { p1: { ...validSimple(), localVariables: localVariables as any } }
		}

		function returnedLocalVariables(result: ReturnType<typeof sanitisePresetDefinitions>): unknown[] | undefined {
			return (result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>).localVariables
		}

		it('keeps an expression local variable without warning', () => {
			const { result, msgs } = runSanitise(
				presetWithLocalVariables([simpleVar, exprVar]),
				{},
				{},
				structureFor('p1'),
				'2.3.0',
			)
			expect(msgs).toHaveLength(0)
			expect(returnedLocalVariables(result)).toEqual([simpleVar, exprVar])
		})

		it('drops expression local variables when the module api version is too old, and warns', () => {
			const { result, msgs } = runSanitise(
				presetWithLocalVariables([simpleVar, exprVar]),
				{},
				{},
				structureFor('p1'),
				'2.2.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('expression local variables')
			expect(msgs[0]).toContain('My Preset')
			expect(returnedLocalVariables(result)).toEqual([simpleVar])
		})

		it('drops a malformed expression local variable, and warns', () => {
			const { result, msgs } = runSanitise(
				presetWithLocalVariables([simpleVar, { variableName: 'expr', variableType: 'expression' }]),
				{},
				{},
				structureFor('p1'),
				'2.3.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('expression local variables')
			expect(returnedLocalVariables(result)).toEqual([simpleVar])
		})
	})

	describe('local variable input fields', () => {
		const dropdownInput = {
			type: 'dropdown',
			label: 'Channel',
			choices: [
				{ id: 1, label: 'One' },
				{ id: 2, label: 'Two' },
			],
		} as const
		const simpleVarWithInput = {
			variableName: 'a',
			variableType: 'simple',
			startupValue: 1,
			input: dropdownInput,
		} as const
		const otherVar = { variableName: 'b', variableType: 'simple', startupValue: 'x' } as const

		function presetWithLocalVariables(localVariables: unknown[]): CompanionPresetDefinitions<InstanceTypes> {
			return { p1: { ...validSimple(), localVariables: localVariables as any } }
		}

		function returnedLocalVariables(result: ReturnType<typeof sanitisePresetDefinitions>): unknown[] | undefined {
			return (result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>).localVariables
		}

		it('keeps a valid input field without warning', () => {
			const { result, msgs } = runSanitise(
				presetWithLocalVariables([simpleVarWithInput, otherVar]),
				{},
				{},
				structureFor('p1'),
				'2.3.0',
			)
			expect(msgs).toHaveLength(0)
			expect(returnedLocalVariables(result)).toEqual([simpleVarWithInput, otherVar])
		})

		it('strips an input field without a label, and warns', () => {
			const variable = { ...otherVar, input: { type: 'checkbox' } }
			const { result, msgs } = runSanitise(presetWithLocalVariables([variable]), {}, {}, structureFor('p1'), '2.3.0')
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('input field')
			expect(returnedLocalVariables(result)).toEqual([otherVar])
		})

		it('strips properties which do not apply to a local variable input', () => {
			const variable = {
				...otherVar,
				input: {
					type: 'textinput',
					label: 'Name',
					id: 'nope',
					default: 'nope',
					isVisibleExpression: 'true',
					disableAutoExpression: true,
					expressionDescription: 'nope',
					useVariables: true,
					multiline: true,
				},
			}
			const { result, msgs } = runSanitise(presetWithLocalVariables([variable]), {}, {}, structureFor('p1'), '2.3.0')
			expect(msgs).toHaveLength(0)
			expect(returnedLocalVariables(result)).toEqual([
				{ ...otherVar, input: { type: 'textinput', label: 'Name', multiline: true } },
			])
		})

		it('strips the input field when the module api version is too old, and warns', () => {
			const { result, msgs } = runSanitise(
				presetWithLocalVariables([simpleVarWithInput, otherVar]),
				{},
				{},
				structureFor('p1'),
				'2.2.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('input field')
			expect(msgs[0]).toContain('My Preset')
			expect(returnedLocalVariables(result)).toEqual([
				{ variableName: 'a', variableType: 'simple', startupValue: 1 },
				otherVar,
			])
		})

		it('strips a malformed input field, keeping the variable, and warns', () => {
			const { result, msgs } = runSanitise(
				presetWithLocalVariables([
					{ ...otherVar, input: { type: 'static-text', value: 'hi' } },
					{ ...simpleVarWithInput, input: { type: 'dropdown' } },
				]),
				{},
				{},
				structureFor('p1'),
				'2.3.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('input field')
			expect(returnedLocalVariables(result)).toEqual([
				otherVar,
				{ variableName: 'a', variableType: 'simple', startupValue: 1 },
			])
		})
	})

	describe('template variables without an input field', () => {
		const withInput = {
			variableName: 'a',
			variableType: 'simple',
			startupValue: 1,
			input: { type: 'number', label: 'A', min: 0, max: 10 },
		} as const
		const withoutInput = { variableName: 'b', variableType: 'simple', startupValue: 'x' } as const
		const notTemplated = { variableName: 'c', variableType: 'simple', startupValue: 'y' } as const

		function templateStructure(group: Record<string, unknown>): CompanionPresetSection<InstanceTypes>[] {
			return [
				{
					id: 's1',
					name: 'Section',
					definitions: [
						{
							id: 'g1',
							type: 'template',
							name: 'Group',
							presetId: 'p1',
							templateValues: [{ value: 1 }],
							...group,
						} as any,
					],
				},
			]
		}

		function presets(localVariables: unknown[]): CompanionPresetDefinitions<InstanceTypes> {
			return { p1: { ...validSimple(), localVariables: localVariables as any } }
		}

		it('warns for templated variables without an input', () => {
			const msgs = runCapture(
				presets([withInput, withoutInput, notTemplated]),
				{},
				{},
				templateStructure({ templateVariableName: 'a', commonVariableValues: { b: 'z' } }),
				'2.3.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('no input defined')
			expect(msgs[0]).toContain('s1/g1: b')
			expect(msgs[0]).not.toContain(': a')
			expect(msgs[0]).not.toContain(': c')
		})

		it('checks each variant of an alternatives preset', () => {
			const msgs = runCapture(
				{
					p1: {
						type: 'alternatives',
						variants: [
							{ ...validSimple(), localVariables: [withInput] },
							{ ...validSimple(), localVariables: [{ ...withInput, input: undefined }] },
						],
					},
				} as unknown as CompanionPresetDefinitions<InstanceTypes>,
				{},
				{},
				templateStructure({ templateVariableName: 'a' }),
				'2.3.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('s1/g1: a')
		})

		it('does not warn when every templated variable has an input', () => {
			const msgs = runCapture(presets([withInput]), {}, {}, templateStructure({ templateVariableName: 'a' }), '2.3.0')
			expect(msgs).toHaveLength(0)
		})

		it('does not warn when the module api version is too old to define inputs', () => {
			const msgs = runCapture(
				presets([withoutInput]),
				{},
				{},
				templateStructure({ templateVariableName: 'b' }),
				'2.2.0',
			)
			expect(msgs).toHaveLength(0)
		})
	})

	describe('local variable values not valid for their input', () => {
		const dropdown: CompanionPresetLocalVariableInputField = {
			type: 'dropdown',
			label: 'Channel',
			choices: [
				{ id: 1, label: 'One' },
				{ id: 2, label: 'Two' },
			],
		}

		function presetWithVariable(variable: Record<string, unknown>): CompanionPresetDefinitions<InstanceTypes> {
			return {
				p1: {
					...validSimple(),
					localVariables: [{ variableName: 'a', variableType: 'simple', ...variable } as any],
				},
			}
		}

		function templateStructure(group: Record<string, unknown>): CompanionPresetSection<InstanceTypes>[] {
			return [
				{
					id: 's1',
					name: 'Section',
					definitions: [
						{ id: 'g1', type: 'template', name: 'Group', presetId: 'p1', templateVariableName: 'a', ...group } as any,
					],
				},
			]
		}

		it.each([
			['textinput', { type: 'textinput', label: 'A' }, 'x', 1],
			['number', { type: 'number', label: 'A', min: 0, max: 10 }, 5, 11],
			['checkbox', { type: 'checkbox', label: 'A' }, true, 'true'],
			['colorpicker', { type: 'colorpicker', label: 'A' }, 0xff0000, true],
			['dropdown', dropdown, 2, '2'],
			['dropdown with allowCustom', { ...dropdown, allowCustom: true }, 'custom', 3],
			['multidropdown', { ...dropdown, type: 'multidropdown' }, [1, 2], 1],
		])('checks the startup value of a %s', (_name, input, validValue, invalidValue) => {
			expect(
				runCapture(presetWithVariable({ input, startupValue: validValue }), {}, {}, structureFor('p1'), '2.3.0'),
			).toHaveLength(0)

			const msgs = runCapture(
				presetWithVariable({ input, startupValue: invalidValue }),
				{},
				{},
				structureFor('p1'),
				'2.3.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('not valid for their input')
			expect(msgs[0]).toContain('My Preset: a')
		})

		it('keeps a startup value which is not valid for the input', () => {
			const { result } = runSanitise(
				presetWithVariable({ input: dropdown, startupValue: 3 }),
				{},
				{},
				structureFor('p1'),
				'2.3.0',
			)
			const preset = result.presets['p1'] as CompanionSimplePresetDefinition<InstanceTypes>
			expect(preset.localVariables).toEqual([
				{ variableName: 'a', variableType: 'simple', input: dropdown, startupValue: 3 },
			])
		})

		it('checks the template values of a template group', () => {
			const msgs = runCapture(
				presetWithVariable({ input: dropdown, startupValue: 1 }),
				{},
				{},
				templateStructure({ templateValues: [{ value: 1 }, { value: 3 }] }),
				'2.3.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('not valid for their input')
			expect(msgs[0]).toContain('s1/g1: a')
		})

		it('checks the common values of a template group', () => {
			const msgs = runCapture(
				{
					p1: {
						...validSimple(),
						localVariables: [
							{ variableName: 'a', variableType: 'simple', startupValue: 1, input: dropdown },
							{ variableName: 'b', variableType: 'simple', startupValue: 1, input: dropdown },
						],
					},
				},
				{},
				{},
				templateStructure({ templateValues: [{ value: 2 }], commonVariableValues: { b: 'nope' } }),
				'2.3.0',
			)
			expect(msgs).toHaveLength(1)
			expect(msgs[0]).toContain('s1/g1: b')
			expect(msgs[0]).not.toContain(': a')
		})

		it('does not check values when the module api version is too old for inputs', () => {
			const msgs = runCapture(
				presetWithVariable({ input: dropdown, startupValue: 3 }),
				{},
				{},
				templateStructure({ templateValues: [{ value: 3 }] }),
				'2.2.0',
			)
			expect(msgs.some((m) => m.includes('not valid for their input'))).toBe(false)
		})
	})

	describe('alternatives entries', () => {
		it('keeps all valid variants of an alternatives entry, in order', () => {
			const presets = {
				p1: {
					type: 'alternatives',
					variants: [validLayered({ name: 'Layered' }), validSimple({ name: 'Simple' })],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs).toHaveLength(0)
			const group = result.presets['p1'] as any
			expect(group.type).toBe('alternatives')
			expect(group.variants.map((v: any) => v.type)).toEqual(['layered', 'simple'])
		})

		it('drops only the individually-invalid variant, keeping valid siblings, and warns', () => {
			const presets = {
				p1: {
					type: 'alternatives',
					// The second variant is missing steps/feedbacks/style, so it is invalid
					variants: [validSimple({ name: 'Good' }), { type: 'simple', name: 'Bad' }],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('could not be validated') && m.includes('Bad'))).toBe(true)
			const group = result.presets['p1'] as any
			expect(group.variants.map((v: any) => v.name)).toEqual(['Good'])
		})

		it('drops the whole group when no variant survives validation', () => {
			const presets = {
				p1: { type: 'alternatives', variants: [{ type: 'simple', name: 'Bad' }] },
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(result.presets).not.toHaveProperty('p1')
			// The group vanishing should be surfaced, not silent
			expect(msgs.some((m) => m.includes('could not be validated'))).toBe(true)
		})

		it('flags an alternatives entry whose variants array is empty', () => {
			const presets = {
				p1: { type: 'alternatives', name: 'Group', variants: [] },
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('could not be validated'))).toBe(true)
			expect(result.presets).not.toHaveProperty('p1')
		})

		it('validates the content of each variant, warning about unknown ids inside a variant', () => {
			const presets = {
				p1: {
					type: 'alternatives',
					variants: [validSimple({ name: 'V1', feedbacks: [{ feedbackId: 'nope', options: {}, style: {} }] })],
				},
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const msgs = runCapture(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('unknown feedback definitions') && m.includes('V1'))).toBe(true)
		})

		it('does not flag an alternatives group referenced by structure as missing or unreferenced', () => {
			const presets = {
				p1: { type: 'alternatives', variants: [validSimple({ name: 'Simple' })] },
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const msgs = runCapture(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('do not exist in presets'))).toBe(false)
			expect(msgs.some((m) => m.includes('not referenced by structure'))).toBe(false)
		})

		it('flags an alternatives entry whose variants field is not an array', () => {
			const presets = {
				p1: { type: 'alternatives', name: 'Group', variants: 'nope' },
			} as unknown as CompanionPresetDefinitions<InstanceTypes>
			const { result, msgs } = runSanitise(presets, {}, {}, structureFor('p1'))
			expect(msgs.some((m) => m.includes('could not be validated'))).toBe(true)
			expect(result.presets).not.toHaveProperty('p1')
		})
	})
})
