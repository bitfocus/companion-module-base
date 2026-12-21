import { describe, expect, it } from 'vitest'
import type { JsonObject } from '../../common/json-value.js'
import { parseBonjourDeviceValue, type BonjourServiceDefaults } from '../bonjour.js'

const defaults: BonjourServiceDefaults = { type: 'oca', protocol: 'tcp' }

describe('parseBonjourDeviceValue', () => {
	describe('host:port string', () => {
		it.each([
			['192.168.0.1:65000', '192.168.0.1', 65000, '192.168.0.1:65000'],
			[' 10.0.0.2:80 ', '10.0.0.2', 80, '10.0.0.2:80'],
			['device.local:9000', 'device.local', 9000, 'device.local:9000'],
			// Companion writes ipv6 addresses without brackets
			['fe80::1:8000', 'fe80::1', 8000, '[fe80::1]:8000'],
			['[fe80::1]:8000', 'fe80::1', 8000, '[fe80::1]:8000'],
		])('%s', (value, host, port, name) => {
			expect(parseBonjourDeviceValue(value, defaults)).toEqual({
				name,
				fqdn: null,
				hostname: null,
				type: 'oca',
				protocol: 'tcp',
				host,
				port,
				txt: {},
			})
		})

		it.each([
			'',
			'192.168.0.1',
			'192.168.0.1:',
			':80',
			'192.168.0.1:abc',
			'192.168.0.1:0',
			'192.168.0.1:70000',
			'[::1]',
		])('rejects %j', (value) => {
			expect(parseBonjourDeviceValue(value, defaults)).toBeNull()
		})
	})

	describe('service object', () => {
		const service = {
			name: 'Studio',
			fqdn: 'Studio._oca._udp.local',
			hostname: 'studio.local',
			type: 'oca',
			protocol: 'udp',
			host: '192.168.0.5',
			port: 65000,
			txt: { model: 'X1' },
		}

		it('keeps a complete value', () => {
			expect(parseBonjourDeviceValue(service, defaults)).toEqual(service)
		})

		it('fills in missing fields', () => {
			expect(parseBonjourDeviceValue({ host: '192.168.0.5', port: 65000 }, defaults)).toEqual({
				name: '192.168.0.5:65000',
				fqdn: null,
				hostname: null,
				type: 'oca',
				protocol: 'tcp',
				host: '192.168.0.5',
				port: 65000,
				txt: {},
			})
		})

		it('replaces malformed fields', () => {
			expect(
				parseBonjourDeviceValue(
					{ ...service, name: 5, fqdn: '', hostname: {}, type: '', protocol: 'sctp', txt: ['a'] },
					defaults,
				),
			).toEqual({
				name: '192.168.0.5:65000',
				fqdn: null,
				hostname: null,
				type: 'oca',
				protocol: 'tcp',
				host: '192.168.0.5',
				port: 65000,
				txt: {},
			})
		})

		it('normalises txt values to strings', () => {
			expect(
				parseBonjourDeviceValue({ ...service, txt: { a: 'x', b: true, c: 2, d: false, e: null, f: {} } }, defaults)
					?.txt,
			).toEqual({ a: 'x', b: '', c: '2', d: 'false' })
		})

		it('keeps a __proto__ txt key', () => {
			const txt = parseBonjourDeviceValue({ ...service, txt: JSON.parse('{"__proto__":"x"}') }, defaults)?.txt
			expect(Object.hasOwn(txt ?? {}, '__proto__')).toBe(true)
			expect(txt?.['__proto__']).toBe('x')
		})

		it('can be stored in a JsonObject config', () => {
			// Fails to compile if the type isn't assignable to JsonObject
			const config: JsonObject = { device: parseBonjourDeviceValue(service, defaults) }
			expect(config.device).toEqual(service)
		})

		it.each([
			['no host', { ...service, host: '' }],
			['no port', { ...service, port: undefined }],
			['port as string', { ...service, port: '65000' }],
			['port out of range', { ...service, port: 65536 }],
		])('rejects %s', (_name, value) => {
			expect(parseBonjourDeviceValue(value, defaults)).toBeNull()
		})
	})

	it.each([null, undefined, 5, true, []])('gives null for %j', (value) => {
		expect(parseBonjourDeviceValue(value, defaults)).toBeNull()
	})
})
