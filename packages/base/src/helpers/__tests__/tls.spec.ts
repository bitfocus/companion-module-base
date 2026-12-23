import { createHash, createPublicKey, X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import https from 'node:https'
import net, { type AddressInfo } from 'node:net'
import tls from 'node:tls'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CompanionTlsTrustValue, CompanionUntrustedCertificate } from '../../module-api/config.js'
import { InstanceStatus } from '../../module-api/enums.js'
import { TCPHelper } from '../tcp.js'
import { TelnetHelper } from '../telnet.js'
import { createTlsVerifier, TlsUntrustedCertificateError } from '../tls.js'

function fixture(name: string): string {
	return readFileSync(new URL(`./fixtures/tls/${name}`, import.meta.url), 'utf8')
}

const CA = fixture('ca.crt')
const LEAF = { cert: fixture('leaf.crt'), key: fixture('leaf.key') }
const LEAF_EXPIRED = { cert: fixture('leaf-expired.crt'), key: fixture('leaf.key') }
const DEVICE = { cert: fixture('device.crt'), key: fixture('device.key') }
const DEVICE_REISSUED = { cert: fixture('device-reissued.crt'), key: fixture('device.key') }
const OTHER = { cert: fixture('other.crt'), key: fixture('other.key') }

function sha256(data: Buffer): string {
	return createHash('sha256').update(data).digest('hex')
}
function publicKeyOf(certPem: string): string {
	return sha256(createPublicKey(certPem).export({ type: 'spki', format: 'der' }))
}
function fingerprintOf(certPem: string): string {
	return sha256(new X509Certificate(certPem).raw)
}

const DEVICE_PIN: CompanionTlsTrustValue = {
	mode: 'pinned',
	publicKey: publicKeyOf(DEVICE.cert),
	fingerprint: fingerprintOf(DEVICE.cert),
}

interface TestServer {
	port: number
	/** Everything the server received, from every connection */
	received: () => string
	/** Resolves once every connection to the server has closed */
	allClosed: () => Promise<void>
	close: () => Promise<void>
}

const servers: TestServer[] = []
afterEach(async () => {
	await Promise.all(servers.splice(0).map(async (server) => server.close()))
})

async function startTlsServer(identity: { cert: string; key: string }): Promise<TestServer> {
	const chunks: Buffer[] = []
	const open = new Set<tls.TLSSocket>()
	let onAllClosed: (() => void) | undefined

	const server = tls.createServer(identity, (socket) => {
		open.add(socket)
		socket.on('data', (data) => chunks.push(data))
		socket.on('error', () => null)
		socket.on('close', () => {
			open.delete(socket)
			if (open.size === 0) onAllClosed?.()
		})
	})
	server.on('tlsClientError', () => null)

	return registerServer(server, {
		received: () => Buffer.concat(chunks).toString(),
		allClosed: async () => {
			// Give a rejected handshake time to reach the server
			await new Promise((resolve) => setTimeout(resolve, 50))
			if (open.size === 0) return
			await new Promise<void>((resolve) => (onAllClosed = resolve))
		},
	})
}

async function startHttpsServer(identity: { cert: string; key: string }): Promise<TestServer & { requests: number }> {
	const result = { requests: 0 }
	const server = https.createServer(identity, (_req, res) => {
		result.requests++
		res.end('hello')
	})
	server.on('tlsClientError', () => null)

	return Object.assign(result, await registerServer(server, { received: () => '', allClosed: async () => undefined }))
}

async function registerServer(
	server: tls.Server,
	extra: Pick<TestServer, 'received' | 'allClosed'>,
): Promise<TestServer> {
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

	const testServer: TestServer = {
		...extra,
		port: (server.address() as AddressInfo).port,
		close: async () =>
			new Promise((resolve) => {
				server.close(() => resolve())
				// Close keep-alive connections too
				;(server as https.Server).closeAllConnections?.()
			}),
	}
	servers.push(testServer)
	return testServer
}

function createTestVerifier(trust: CompanionTlsTrustValue | undefined) {
	const report = vi.fn<(certificate: CompanionUntrustedCertificate | null) => void>()
	const verifier = createTlsVerifier({ getTrust: () => trust, report })
	return { verifier, report }
}

/** Connect, write straight away, and wait for the socket to be trusted or to fail */
async function connectAndWrite(
	verifier: ReturnType<typeof createTlsVerifier>,
	options: tls.ConnectionOptions,
): Promise<{ socket: tls.TLSSocket; secureConnect: number; error: Error | null }> {
	const result = { secureConnect: 0, error: null as Error | null }
	const socket = verifier.connect(options, () => result.secureConnect++)
	socket.on('secureConnect', () => result.secureConnect++)

	// Written before the handshake, so it must not be sent unless the certificate is trusted
	socket.write('SECRET')

	await new Promise<void>((resolve) => {
		socket.once('secureConnect', () => resolve())
		socket.once('error', (error) => {
			result.error = error
			resolve()
		})
	})

	return { socket, ...result }
}

describe('createTlsVerifier', () => {
	describe('connect', () => {
		it('accepts a verified certificate in verify mode', async () => {
			const server = await startTlsServer(LEAF)
			const { verifier, report } = createTestVerifier({ mode: 'verify' })

			const { socket, secureConnect, error } = await connectAndWrite(verifier, {
				host: 'localhost',
				port: server.port,
				ca: CA,
			})
			socket.end()
			await server.allClosed()

			expect(error).toBeNull()
			expect(secureConnect).toBe(2)
			expect(report).toHaveBeenCalledExactlyOnceWith(null)
			expect(server.received()).toBe('SECRET')
		})

		it('control: a socket closed after the handshake has sent what was written early', async () => {
			// Shows that the server sees early writes when the check isn't done during the handshake, so the tests
			// which expect nothing to arrive can fail
			const server = await startTlsServer(DEVICE)

			const socket = tls.connect({ host: '127.0.0.1', port: server.port, rejectUnauthorized: false })
			socket.write('SECRET')
			await new Promise((resolve) => socket.once('secureConnect', resolve))
			await new Promise((resolve) => setTimeout(resolve, 50))
			socket.destroy()
			await server.allClosed()

			expect(server.received()).toBe('SECRET')
		})

		it('treats a missing value as verify', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier, report } = createTestVerifier(undefined)

			const { error } = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			await server.allClosed()

			expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
			expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'self-signed' }))
			expect(server.received()).toBe('')
		})

		it('rejects and reports a self-signed certificate, without sending anything', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier, report } = createTestVerifier({ mode: 'verify' })

			const { socket, secureConnect, error } = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			await server.allClosed()

			const expected: CompanionUntrustedCertificate = {
				host: '127.0.0.1',
				port: server.port,
				publicKey: publicKeyOf(DEVICE.cert),
				fingerprint: fingerprintOf(DEVICE.cert),
				reason: 'self-signed',
				errorCode: 'DEPTH_ZERO_SELF_SIGNED_CERT',
				subject: 'device.local',
				issuer: 'device.local',
				validTo: new Date(new X509Certificate(DEVICE.cert).validTo).toISOString(),
			}
			expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
			expect((error as TlsUntrustedCertificateError).certificate).toEqual(expected)
			expect(report).toHaveBeenCalledExactlyOnceWith(expected)
			expect(secureConnect).toBe(0)
			expect(socket.destroyed).toBe(true)
			expect(server.received()).toBe('')
		})

		it('checks the hostname, even when the caller passes its own check', async () => {
			const server = await startTlsServer(LEAF)
			const { verifier, report } = createTestVerifier({ mode: 'verify' })

			const { error } = await connectAndWrite(verifier, {
				host: '127.0.0.1',
				port: server.port,
				ca: CA,
				servername: 'wrong.example',
				checkServerIdentity: () => undefined,
			})
			await server.allClosed()

			expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
			expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'wrong-hostname' }))
			expect(server.received()).toBe('')
		})

		it('applies a stricter check passed by the caller, after the hostname check', async () => {
			const server = await startTlsServer(LEAF)
			const { verifier, report } = createTestVerifier({ mode: 'verify' })

			const { error } = await connectAndWrite(verifier, {
				host: '127.0.0.1',
				port: server.port,
				ca: CA,
				checkServerIdentity: () => new Error('Not the expected device'),
			})
			await server.allClosed()

			expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
			expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'other' }))
			expect(server.received()).toBe('')
		})

		it('still rejects the certificate when reporting it fails', async () => {
			const server = await startTlsServer(DEVICE)
			const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
			const verifier = createTlsVerifier({
				getTrust: () => ({ mode: 'verify' }),
				report: () => {
					throw new Error('report failed')
				},
			})
			try {
				const { error } = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
				await server.allClosed()

				expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
				expect(server.received()).toBe('')
				expect(consoleError).toHaveBeenCalledOnce()
			} finally {
				consoleError.mockRestore()
			}
		})

		it('accepts the pinned public key', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier, report } = createTestVerifier(DEVICE_PIN)

			const { socket, error } = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			socket.end()
			await server.allClosed()

			expect(error).toBeNull()
			expect(report).toHaveBeenCalledExactlyOnceWith(null)
			expect(server.received()).toBe('SECRET')
		})

		it('accepts a certificate re-issued with the pinned public key', async () => {
			const server = await startTlsServer(DEVICE_REISSUED)
			const { verifier } = createTestVerifier(DEVICE_PIN)

			const { socket, error } = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			socket.end()

			expect(error).toBeNull()
		})

		it('reports a different public key as changed', async () => {
			const server = await startTlsServer(OTHER)
			const { verifier, report } = createTestVerifier(DEVICE_PIN)

			const { error } = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			await server.allClosed()

			expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
			expect(report).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({ reason: 'changed', publicKey: publicKeyOf(OTHER.cert) }),
			)
			expect(server.received()).toBe('')
		})

		it('accepts a verified certificate when another key is pinned', async () => {
			const server = await startTlsServer(LEAF)
			const { verifier } = createTestVerifier(DEVICE_PIN)

			const { socket, error } = await connectAndWrite(verifier, { host: 'localhost', port: server.port, ca: CA })
			socket.end()

			expect(error).toBeNull()
		})

		it('accepts anything in any mode', async () => {
			const server = await startTlsServer(OTHER)
			const { verifier, report } = createTestVerifier({ mode: 'any' })

			const { socket, error } = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			socket.end()
			await server.allClosed()

			expect(error).toBeNull()
			expect(report).toHaveBeenCalledExactlyOnceWith(null)
			expect(server.received()).toBe('SECRET')
		})

		it.each([
			['expired', LEAF_EXPIRED, { host: 'localhost', ca: CA }, 'CERT_HAS_EXPIRED'],
			[
				'wrong-hostname',
				LEAF,
				{ host: '127.0.0.1', servername: 'wrong.example', ca: CA },
				'ERR_TLS_CERT_ALTNAME_INVALID',
			],
			['unknown-issuer', LEAF, { host: 'localhost' }, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'],
		] as const)('reports %s', async (reason, identity, options, errorCode) => {
			const server = await startTlsServer(identity)
			const { verifier, report } = createTestVerifier({ mode: 'verify' })

			const { error } = await connectAndWrite(verifier, { ...options, port: server.port })
			await server.allClosed()

			expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
			expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason, errorCode }))
			expect(server.received()).toBe('')
		})

		it('reads the trust for each connection', async () => {
			const server = await startTlsServer(DEVICE)
			let trust: CompanionTlsTrustValue = { mode: 'verify' }
			const verifier = createTlsVerifier({ getTrust: () => trust, report: () => null })

			const first = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			expect(first.error).toBeInstanceOf(TlsUntrustedCertificateError)

			trust = DEVICE_PIN
			const second = await connectAndWrite(verifier, { host: '127.0.0.1', port: server.port })
			second.socket.end()
			expect(second.error).toBeNull()
		})
	})

	describe('httpsAgent', () => {
		async function get(agent: https.Agent, port: number): Promise<string> {
			return new Promise((resolve, reject) => {
				https
					.get({ host: '127.0.0.1', port, path: '/', agent }, (res) => {
						let body = ''
						res.on('data', (data) => (body += data))
						res.on('end', () => resolve(body))
					})
					.on('error', reject)
			})
		}

		it('makes a request to a pinned host', async () => {
			const server = await startHttpsServer(DEVICE)
			const { verifier, report } = createTestVerifier(DEVICE_PIN)
			const agent = verifier.httpsAgent()

			try {
				await expect(get(agent, server.port)).resolves.toBe('hello')
				expect(report).toHaveBeenCalledWith(null)
			} finally {
				agent.destroy()
			}
		})

		it('does not resume sessions, so that each certificate is checked', async () => {
			const server = await startHttpsServer(DEVICE)
			let trust: CompanionTlsTrustValue = DEVICE_PIN
			const report = vi.fn()
			const verifier = createTlsVerifier({ getTrust: () => trust, report })
			const agent = verifier.httpsAgent()

			const reused: boolean[] = []
			const originalCreateConnection = agent.createConnection.bind(agent)
			agent.createConnection = (options, callback) =>
				originalCreateConnection(options, (error, socket) => {
					if (socket) reused.push((socket as tls.TLSSocket).isSessionReused())
					callback?.(error, socket)
				})

			try {
				await expect(get(agent, server.port)).resolves.toBe('hello')
				await expect(get(agent, server.port)).resolves.toBe('hello')
				expect(reused).toEqual([false, false])

				trust = { mode: 'verify' }
				await expect(get(agent, server.port)).rejects.toBeInstanceOf(TlsUntrustedCertificateError)
				expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ reason: 'self-signed' }))
			} finally {
				agent.destroy()
			}
		})

		it('fails a request to an untrusted host, without sending it', async () => {
			const server = await startHttpsServer(OTHER)
			const { verifier, report } = createTestVerifier(DEVICE_PIN)
			const agent = verifier.httpsAgent()

			try {
				await expect(get(agent, server.port)).rejects.toBeInstanceOf(TlsUntrustedCertificateError)
				expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'changed' }))
				expect(server.requests).toBe(0)
			} finally {
				agent.destroy()
			}
		})
	})

	describe('undiciConnector', () => {
		async function connect(
			connector: ReturnType<ReturnType<typeof createTlsVerifier>['undiciConnector']>,
			port: number,
		): Promise<tls.TLSSocket> {
			return new Promise((resolve, reject) => {
				connector({ hostname: '127.0.0.1', protocol: 'https:', port: String(port) }, (error, socket) => {
					if (error) reject(error)
					else resolve(socket)
				})
			})
		}

		it('gives the socket once it is trusted', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier } = createTestVerifier(DEVICE_PIN)

			const socket = await connect(verifier.undiciConnector(), server.port)
			expect(socket.alpnProtocol).toBe(false)
			socket.end()
		})

		it('fails for an untrusted certificate', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier, report } = createTestVerifier({ mode: 'verify' })

			await expect(connect(verifier.undiciConnector(), server.port)).rejects.toBeInstanceOf(
				TlsUntrustedCertificateError,
			)
			expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'self-signed' }))
		})

		it('times out a handshake which never completes', async () => {
			// Accepts the connection, but never answers
			const sockets = new Set<net.Socket>()
			const server = net.createServer((socket) => sockets.add(socket))
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
			try {
				const { verifier } = createTestVerifier({ mode: 'verify' })

				await expect(
					connect(verifier.undiciConnector({ connectTimeout: 50 }), (server.address() as AddressInfo).port),
				).rejects.toThrow('Timed out connecting')
			} finally {
				for (const socket of sockets) socket.destroy()
				server.close()
			}
		})

		it('passes extra options to tls.connect', async () => {
			const server = await startTlsServer(LEAF)
			const { verifier } = createTestVerifier({ mode: 'verify' })

			// The leaf is for 127.0.0.1 as well as localhost, and is trusted through the ca
			const socket = await connect(verifier.undiciConnector({ ca: CA }), server.port)
			socket.end()
		})
	})

	describe('TCPHelper', () => {
		async function waitForEvent(tcp: TCPHelper, event: 'connect' | 'error'): Promise<unknown> {
			return new Promise((resolve) => tcp.once(event, resolve))
		}

		it('connects once the certificate is trusted', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier } = createTestVerifier(DEVICE_PIN)

			const tcp = new TCPHelper('127.0.0.1', server.port, { tls: verifier })
			const statuses: InstanceStatus[] = []
			tcp.on('status_change', (status) => statuses.push(status))
			tcp.on('error', () => null)
			try {
				expect(tcp.send('early')).toBe(false)

				await waitForEvent(tcp, 'connect')
				expect(tcp.isConnected).toBe(true)
				expect(statuses).toEqual([InstanceStatus.Ok])

				await tcp.sendAsync('hello')
				await vi.waitFor(() => expect(server.received()).toBe('hello'))
			} finally {
				tcp.destroy()
			}
		})

		it('is not connected while reconnecting with a new socket', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier } = createTestVerifier(DEVICE_PIN)

			const tcp = new TCPHelper('127.0.0.1', server.port, { tls: verifier })
			const statuses: InstanceStatus[] = []
			tcp.on('status_change', (status) => statuses.push(status))
			tcp.on('error', () => null)
			try {
				await waitForEvent(tcp, 'connect')

				expect(tcp.connect()).toBe(true)
				expect(tcp.isConnected).toBe(false)
				expect(tcp.send('early')).toBe(false)

				await waitForEvent(tcp, 'connect')
				expect(tcp.isConnected).toBe(true)
				expect(statuses).toEqual([InstanceStatus.Ok, InstanceStatus.Connecting, InstanceStatus.Ok])
			} finally {
				tcp.destroy()
			}
		})

		it('fails and retries for an untrusted certificate', async () => {
			const server = await startTlsServer(DEVICE)
			const { verifier, report } = createTestVerifier({ mode: 'verify' })

			const tcp = new TCPHelper('127.0.0.1', server.port, { tls: verifier, reconnect_interval: 20 })
			const statuses: InstanceStatus[] = []
			tcp.on('status_change', (status) => statuses.push(status))
			const connect = vi.fn()
			tcp.on('connect', connect)
			try {
				const error = await waitForEvent(tcp, 'error')
				expect(error).toBeInstanceOf(TlsUntrustedCertificateError)
				expect(statuses).toEqual([InstanceStatus.UnknownError])

				// It tries again, with a new socket
				await waitForEvent(tcp, 'error')
				expect(report).toHaveBeenCalledTimes(2)
				expect(connect).not.toHaveBeenCalled()
				expect(tcp.isConnected).toBe(false)
			} finally {
				tcp.destroy()
			}
		})
	})
})

describe('TelnetHelper', () => {
	it('does not support tls', () => {
		const { verifier } = createTestVerifier({ mode: 'verify' })

		expect(() => new TelnetHelper('127.0.0.1', 23, { tls: verifier } as any)).toThrow('TLS is not supported')
	})
})
