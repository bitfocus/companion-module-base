import type { CompanionBonjourService } from '../module-api/input.js'
import { formatHostPort } from './util.js'

/**
 * What a `host:port` value doesn't say, for {@link parseBonjourDeviceValue} to fill in.
 * This is the query the module used before switching to `valueFormat: 'service'`.
 */
export interface BonjourServiceDefaults {
	type: string
	protocol: 'tcp' | 'udp'
}

/**
 * Read the value of a `bonjour-device` field with `valueFormat: 'service'`, giving a complete
 * {@link CompanionBonjourService}, or null for 'Manual' or a value which can't be used.
 *
 * It also accepts a `host:port` string, the value from before the field used `valueFormat: 'service'`.
 * Use it in an upgrade script to convert the saved values, and when reading the config.
 *
 * ### Example
 * ```ts
 * const device = parseBonjourDeviceValue(config.device, { type: 'oca', protocol: 'tcp' })
 * ```
 */
export function parseBonjourDeviceValue(
	value: unknown,
	defaults: BonjourServiceDefaults,
): CompanionBonjourService | null {
	if (typeof value === 'string') return parseHostPortString(value, defaults)
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null

	const obj = value as Record<string, unknown>

	const host = typeof obj.host === 'string' ? obj.host.trim() : ''
	const port = parsePort(obj.port)
	if (!host || port === null) return null

	return {
		name: typeof obj.name === 'string' && obj.name ? obj.name : formatHostPort(host, port),
		fqdn: typeof obj.fqdn === 'string' && obj.fqdn ? obj.fqdn : null,
		hostname: typeof obj.hostname === 'string' && obj.hostname ? obj.hostname : null,
		type: typeof obj.type === 'string' && obj.type ? obj.type : defaults.type,
		protocol: obj.protocol === 'tcp' || obj.protocol === 'udp' ? obj.protocol : defaults.protocol,
		host,
		port,
		txt: parseTxt(obj.txt),
	}
}

function parseHostPortString(value: string, defaults: BonjourServiceDefaults): CompanionBonjourService | null {
	const str = value.trim()

	let host: string
	let portStr: string
	if (str.startsWith('[')) {
		// [ipv6]:port
		const end = str.indexOf(']:')
		if (end === -1) return null
		host = str.slice(1, end)
		portStr = str.slice(end + 2)
	} else {
		// The last colon, as an ipv6 address without brackets contains colons
		const index = str.lastIndexOf(':')
		if (index === -1) return null
		host = str.slice(0, index)
		portStr = str.slice(index + 1)
	}

	const port = /^\d+$/.test(portStr) ? parsePort(Number(portStr)) : null
	if (!host || port === null) return null

	return {
		name: formatHostPort(host, port),
		fqdn: null,
		hostname: null,
		type: defaults.type,
		protocol: defaults.protocol,
		host,
		port,
		txt: {},
	}
}

function parsePort(value: unknown): number | null {
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) return null
	return value
}

function parseTxt(value: unknown): Record<string, string> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {}

	const entries: [string, string][] = []
	for (const [key, val] of Object.entries(value)) {
		if (typeof val === 'string') {
			entries.push([key, val])
		} else if (val === true) {
			// A key without a value
			entries.push([key, ''])
		} else if (typeof val === 'number' || typeof val === 'boolean') {
			entries.push([key, String(val)])
		}
	}
	// fromEntries, so a `__proto__` key is kept as a property
	return Object.fromEntries(entries)
}
