import { z } from 'zod'
import {
	createModuleLogger,
	type CompanionGraphicsCompositeElementDefinition,
	type CompanionGraphicsCompositeElementDefinitions,
} from '@companion-module/base'
import type { AssertCoversKeys } from '../schema/common.js'
import { elementSchema } from '../schema/elements.js'
import { inputFieldSchema } from '../schema/options.js'
import { DefinitionsBatcher } from './definitions-batcher.js'
import { BANNED_PROPS } from './util.js'

const logger = createModuleLogger('CompositeElementDefinitionsManager')

const definitionSchema = z.object({
	type: z.literal('composite'),
	name: z.string().min(1),
	sortName: z.string().min(1).optional(),
	description: z.string().optional(),
	options: z.array(inputFieldSchema),
	elements: z.array(elementSchema),
}) satisfies z.ZodType<CompanionGraphicsCompositeElementDefinition>
true satisfies AssertCoversKeys<typeof definitionSchema, CompanionGraphicsCompositeElementDefinition>

export function sanitiseCompositeElementDefinitions(
	definitions: CompanionGraphicsCompositeElementDefinitions<any>,
): CompanionGraphicsCompositeElementDefinitions<any> {
	const result: CompanionGraphicsCompositeElementDefinitions<any> = {}

	const bannedIds: string[] = []
	const invalidSchema: string[] = []

	for (const [id, defn] of Object.entries(definitions)) {
		if (BANNED_PROPS.has(id)) {
			bannedIds.push(id)
			continue
		}

		if (!defn || typeof defn !== 'object') {
			invalidSchema.push(id)
			continue
		}

		const parsed = definitionSchema.safeParse(defn)
		if (!parsed.success) {
			invalidSchema.push(id)
			continue
		}

		result[id] = parsed.data
	}

	if (bannedIds.length > 0) {
		logger.warn(`The following composite element definitions use a reserved id: ${bannedIds.sort().join(', ')}`)
	}
	if (invalidSchema.length > 0) {
		logger.warn(
			`The following composite element definitions failed to validate against the schema: ${invalidSchema.sort().join(', ')}`,
		)
	}

	return result
}

export class CompositeElementManager {
	readonly #hostDefinitions: DefinitionsBatcher<CompanionGraphicsCompositeElementDefinition>

	constructor(
		setCompositeElementDefinitions: (compositeElements: CompanionGraphicsCompositeElementDefinitions) => void,
		updateCompositeElementDefinitions:
			((changed: CompanionGraphicsCompositeElementDefinitions, removedIds: string[]) => void) | undefined,
	) {
		this.#hostDefinitions = new DefinitionsBatcher({
			setAll: (definitions) => setCompositeElementDefinitions(Object.fromEntries(definitions)),
			update: updateCompositeElementDefinitions
				? (changed, removedIds) => updateCompositeElementDefinitions(Object.fromEntries(changed), removedIds)
				: undefined,
		})
	}

	/** Send any pending definition changes to the host immediately */
	flushDefinitions(): void {
		this.#hostDefinitions.flush()
	}

	/**
	 * Add, replace or remove some composite element definitions. Falsy values are removed
	 * @param replaceAll Whether any definitions not included should be removed
	 */
	updateDefinitions(
		compositeElements: Partial<CompanionGraphicsCompositeElementDefinitions<any>>,
		replaceAll: boolean,
	): void {
		// Use a null prototype, so that ids such as `__proto__` are stored as plain keys for the sanitiser to reject
		const toSanitise: CompanionGraphicsCompositeElementDefinitions<any> = Object.create(null)
		const removedIds: string[] = []
		for (const [id, definition] of Object.entries(compositeElements)) {
			if (definition) {
				toSanitise[id] = definition
			} else {
				removedIds.push(id)
			}
		}

		const sanitised = sanitiseCompositeElementDefinitions(toSanitise)

		if (replaceAll) {
			this.#hostDefinitions.clear()
		} else {
			for (const id of removedIds) {
				this.#hostDefinitions.delete(id)
			}
		}

		for (const id of Object.keys(toSanitise)) {
			const definition = Object.hasOwn(sanitised, id) ? sanitised[id] : undefined
			if (definition) {
				this.#hostDefinitions.set(id, definition)
			} else {
				// Failed validation, so treat it as removed rather than leaving a stale definition
				this.#hostDefinitions.delete(id)
			}
		}
	}
}
