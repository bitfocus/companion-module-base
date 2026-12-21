import type { JsonValue } from '../../common/json-value.js'
import type { DropdownChoice } from '../input.js'

/** Flatten a type, so that editors show the resulting properties instead of the type expression */
export type Simplify<T> = { [K in keyof T]: T[K] } & {}

/** Narrow the `id` of a field to the keys of the values it is for */
export type WithKey<TField extends { id: string }, TKey extends string> = Simplify<
	{
		/** The unique id of this field within the group */
		id: TKey
	} & Omit<TField, 'id'>
>

/** Narrow the ids of the choices of a dropdown field */
export type WithChoiceIds<
	TField extends { choices: unknown; default: unknown },
	TChoiceId extends JsonValue,
	TDefault extends JsonValue,
> = Simplify<
	Omit<TField, 'choices' | 'default'> & {
		/** The possible choices */
		choices: DropdownChoice<TChoiceId>[]
		/** The default selected value(s) */
		default: TDefault
	}
>
