import { createHash, X509Certificate } from 'node:crypto'
import https from 'node:https'
import { isIP, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import tls from 'node:tls'
import type {
	CompanionTlsTrustValue,
	CompanionUntrustedCertificate,
	CompanionUntrustedCertificateReason,
} from '../module-api/config.js'

export interface TlsVerifierOptions {
	/**
	 * Get the current value of the `tls-trust` config field. Called for each connection.
	 * When it gives undefined, as for a config saved before the field existed, only verified certificates are accepted
	 */
	getTrust: () => CompanionTlsTrustValue | undefined
	/**
	 * Called with the certificate of each connection which was not trusted, and with null for each one which was.
	 * Pass it on to `reportUntrustedCertificate`, which ignores repeats.
	 *
	 * ### Example
	 * ```ts
	 * report: (certificate) => this.reportUntrustedCertificate('tlsTrust', certificate)
	 * ```
	 */
	report: (certificate: CompanionUntrustedCertificate | null) => void
}

/**
 * The connector function of undici, for `new Agent({ connect })`.
 * Typed here, so that this doesn't depend on undici
 */
export type TlsVerifierUndiciConnector = (
	options: {
		hostname: string
		host?: string
		protocol: string
		port: string
		servername?: string
		localAddress?: string | null
		httpSocket?: Socket
	},
	callback: (...args: [error: null, socket: tls.TLSSocket] | [error: Error, socket: null]) => void,
) => void

export interface TlsVerifier {
	/**
	 * A replacement for `tls.connect`, which only accepts a certificate trusted by the `tls-trust` field.
	 * `secureConnect` is only emitted once the certificate is trusted. An untrusted certificate is reported, and the
	 * socket is destroyed with a {@link TlsUntrustedCertificateError} before anything written to it is sent.
	 * The `rejectUnauthorized` and `session` options are ignored: a resumed session has no certificate to check.
	 */
	connect(options: tls.ConnectionOptions, secureConnectListener?: () => void): tls.TLSSocket

	/**
	 * Create an agent for `node:https`, which only accepts certificates trusted by the `tls-trust` field.
	 * Also works for libraries which take an agent, such as `ws`, axios (`httpsAgent`) and got (`agent.https`).
	 * A request to a host with an untrusted certificate fails with a {@link TlsUntrustedCertificateError}.
	 *
	 * ### Example
	 * ```ts
	 * const ws = new WebSocket(`wss://${host}`, { agent: verifier.httpsAgent() })
	 * ```
	 */
	httpsAgent(options?: https.AgentOptions): https.Agent

	/**
	 * Create a connector for undici, which `fetch` and `WebSocket` use, that only accepts certificates trusted by the
	 * `tls-trust` field. A request to a host with an untrusted certificate fails with a {@link TlsUntrustedCertificateError}.
	 *
	 * ### Example
	 * ```ts
	 * import { Agent } from 'undici'
	 * const dispatcher = new Agent({ connect: verifier.undiciConnector() })
	 * const res = await fetch(`https://${host}/api`, { dispatcher })
	 * ```
	 * @param options Extra options for `tls.connect`, such as `ca`
	 */
	undiciConnector(options?: TlsVerifierUndiciConnectorOptions): TlsVerifierUndiciConnector
}

export interface TlsVerifierUndiciConnectorOptions extends tls.ConnectionOptions {
	/**
	 * How long to wait for the connection to be established and trusted, in milliseconds, as undici doesn't apply its
	 * own timeout to a custom connector.
	 * Default: 10000
	 */
	connectTimeout?: number
}

/**
 * The error a connection is destroyed with, when its certificate is not trusted
 */
export class TlsUntrustedCertificateError extends Error {
	readonly certificate: CompanionUntrustedCertificate

	constructor(certificate: CompanionUntrustedCertificate) {
		super(`The TLS certificate of ${certificate.host}:${certificate.port} is not trusted (${certificate.reason})`)
		this.name = 'TlsUntrustedCertificateError'
		this.certificate = certificate
	}
}

/**
 * Create a verifier for TLS connections, which accepts the certificates allowed by a `tls-trust` config field:
 * - a certificate which passes normal verification is always accepted
 * - with `pinned`, a certificate with the pinned public key is accepted, whatever its hostname, expiry and issuer
 * - with `any`, every certificate is accepted
 *
 * Any other certificate is reported, for the user to approve, and the connection is closed.
 * Reconnect in `configUpdated` when the value of the field changes, as open connections are not checked again.
 *
 * ### Example
 * ```ts
 * const verifier = createTlsVerifier({
 * 	getTrust: () => this.config.tlsTrust,
 * 	report: (certificate) => this.reportUntrustedCertificate('tlsTrust', certificate),
 * })
 *
 * const socket = verifier.connect({ host, port })
 * ```
 */
export function createTlsVerifier(options: TlsVerifierOptions): TlsVerifier {
	const guard = (socket: tls.TLSSocket, host: string, port: number): tls.TLSSocket =>
		guardTlsSocket(socket, host, port, options)

	return {
		connect: (connectOptions, secureConnectListener) => {
			const socket = guard(
				tls.connect({ ...connectOptions, ...verifierTlsOptions(connectOptions), session: undefined }),
				connectOptions.host ?? 'localhost',
				connectOptions.port ?? 443,
			)
			if (secureConnectListener) socket.once('secureConnect', secureConnectListener)
			return socket
		},
		httpsAgent: (agentOptions) => new VerifiedHttpsAgent(agentOptions, guard),
		undiciConnector:
			({ connectTimeout = 10_000, ...extraOptions } = {}) =>
			(connectorOptions, callback) => {
				const port = Number(connectorOptions.port) || 443
				// tls.connect passes the net options on, though they aren't in its types
				const tlsOptions: tls.ConnectionOptions & { localAddress?: string } = {
					...extraOptions,
					host: connectorOptions.hostname,
					port,
					servername:
						connectorOptions.servername ?? (isIP(connectorOptions.hostname) ? undefined : connectorOptions.hostname),
					localAddress: connectorOptions.localAddress ?? undefined,
					socket: connectorOptions.httpSocket,
					ALPNProtocols: ['http/1.1'],
					...verifierTlsOptions(extraOptions),
				}
				const socket = guard(tls.connect(tlsOptions), connectorOptions.hostname, port)
				socket.setNoDelay(true)

				const timeout = setTimeout(() => {
					socket.destroy(new Error(`Timed out connecting to ${connectorOptions.hostname}:${port}`))
				}, connectTimeout)
				const clearConnectTimeout = () => clearTimeout(timeout)
				socket.once('secureConnect', clearConnectTimeout)
				socket.once('close', clearConnectTimeout)

				handOverOnceTrusted(socket, callback)
			},
	}
}

/**
 * The certificate is checked by the verifier, rather than by node. The hostname is always checked as normal, so that a
 * caller's own check can't accept any hostname in `verify` mode, though it can still reject more
 */
function verifierTlsOptions(options: { checkServerIdentity?: unknown }): tls.ConnectionOptions {
	// The https and tls options type this differently
	const callerCheck = options.checkServerIdentity as tls.ConnectionOptions['checkServerIdentity']
	return {
		rejectUnauthorized: false,
		checkServerIdentity: (hostname, cert) =>
			tls.checkServerIdentity(hostname, cert) ??
			(callerCheck && callerCheck !== tls.checkServerIdentity ? callerCheck(hostname, cert) : undefined),
	}
}

class VerifiedHttpsAgent extends https.Agent {
	readonly #guard: (socket: tls.TLSSocket, host: string, port: number) => tls.TLSSocket

	constructor(
		options: https.AgentOptions | undefined,
		guard: (socket: tls.TLSSocket, host: string, port: number) => tls.TLSSocket,
	) {
		// A resumed session has no peer certificate to check, so sessions are not cached
		super({ ...options, rejectUnauthorized: false, maxCachedSessions: 0 })
		this.#guard = guard
	}

	/**
	 * The agent passes a callback, so that it only gets the socket once it is trusted.
	 * Without one, the socket is returned straight away, which the guard keeps safe as for `connect`
	 */
	override createConnection(
		options: https.RequestOptions,
		callback?: (error: Error | null, socket: Duplex) => void,
	): Duplex | undefined {
		const socket = this.#guard(
			super.createConnection({ ...options, ...verifierTlsOptions(options) }) as tls.TLSSocket,
			options.host ?? options.hostname ?? 'localhost',
			Number(options.port) || 443,
		)
		if (!callback) return socket

		handOverOnceTrusted(socket, (error, trustedSocket) => callback(error, trustedSocket ?? socket))
		return undefined
	}
}

/**
 * Call the callback once, with the socket once it is trusted, or with the error it fails with
 */
function handOverOnceTrusted(
	socket: tls.TLSSocket,
	callback: (...args: [error: null, socket: tls.TLSSocket] | [error: Error, socket: null]) => void,
): void {
	const onError = (error: Error) => {
		socket.off('secureConnect', onSecure)
		callback(error, null)
	}
	const onSecure = () => {
		socket.off('error', onError)
		callback(null, socket)
	}
	socket.once('error', onError)
	socket.once('secureConnect', onSecure)
}

/**
 * Check the certificate of a socket made with `rejectUnauthorized: false`, before it emits `secureConnect`.
 *
 * Node emits `secureConnect` synchronously from the end of the handshake, before it sends anything which was written
 * to the socket early. This is where Node itself rejects an unauthorized certificate. Destroying the socket here
 * means nothing is sent to an untrusted peer, and `secureConnect` is never emitted for it.
 */
function guardTlsSocket(socket: tls.TLSSocket, host: string, port: number, options: TlsVerifierOptions): tls.TLSSocket {
	// eslint-disable-next-line @typescript-eslint/unbound-method
	const originalEmit = socket.emit
	socket.emit = function (this: tls.TLSSocket, event: string | symbol, ...args: any[]): boolean {
		if (event === 'secureConnect') {
			if (!socket.getPeerCertificate().raw) {
				// Nothing to identify the peer by, so nothing the user could approve
				socket.destroy(new Error(`The TLS peer ${host}:${port} did not send a certificate`))
				return false
			}

			const untrusted = checkCertificate(socket, host, port, options.getTrust())
			try {
				options.report(untrusted)
			} catch (error) {
				// The socket must still be destroyed, and the error not thrown into node's tls internals
				console.error(`Failed to report the TLS certificate of ${host}:${port}:`, error)
			}
			if (untrusted) {
				socket.destroy(new TlsUntrustedCertificateError(untrusted))
				return false
			}
		}
		return (originalEmit as (event: string | symbol, ...args: any[]) => boolean).call(this, event, ...args)
	} as typeof socket.emit

	return socket
}

/**
 * Decide whether the certificate of a connected socket, which has one, is trusted
 * @returns null when it is trusted, otherwise the certificate to report
 */
function checkCertificate(
	socket: tls.TLSSocket,
	host: string,
	port: number,
	trust: CompanionTlsTrustValue | undefined,
): CompanionUntrustedCertificate | null {
	const mode = trust?.mode ?? 'verify'
	if (mode === 'any') return null
	if (socket.authorized) return null

	const certificate = socket.getPeerCertificate()
	// The pubkey of the peer certificate isn't SPKI for every key type, so take it from the certificate
	const publicKey = sha256Hex(new X509Certificate(certificate.raw).publicKey.export({ type: 'spki', format: 'der' }))
	if (trust?.mode === 'pinned' && trust.publicKey === publicKey) return null

	const errorCode = typeof socket.authorizationError === 'string' ? socket.authorizationError : undefined
	return {
		host,
		port,
		publicKey,
		fingerprint: sha256Hex(certificate.raw),
		reason: trust?.mode === 'pinned' ? 'changed' : reasonForError(errorCode),
		errorCode,
		subject: formatDistinguishedName(certificate.subject),
		issuer: formatDistinguishedName(certificate.issuer),
		validTo: certificate.valid_to ? new Date(certificate.valid_to).toISOString() : undefined,
	}
}

function sha256Hex(data: Buffer): string {
	return createHash('sha256').update(data).digest('hex')
}

function reasonForError(errorCode: string | undefined): CompanionUntrustedCertificateReason {
	switch (errorCode) {
		case 'DEPTH_ZERO_SELF_SIGNED_CERT':
		case 'SELF_SIGNED_CERT_IN_CHAIN':
			return 'self-signed'
		case 'CERT_HAS_EXPIRED':
		case 'CERT_NOT_YET_VALID':
			return 'expired'
		case 'UNABLE_TO_GET_ISSUER_CERT':
		case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
		case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
			return 'unknown-issuer'
		case 'ERR_TLS_CERT_ALTNAME_INVALID':
			return 'wrong-hostname'
		default:
			return 'other'
	}
}

/** Prefer the common name, as that is what identifies a device certificate */
function formatDistinguishedName(name: tls.PeerCertificate['subject'] | undefined): string | undefined {
	if (!name) return undefined
	if (typeof name.CN === 'string' && name.CN) return name.CN

	const parts = Object.entries(name).map(([key, value]) => `${key}=${Array.isArray(value) ? value.join('+') : value}`)
	return parts.length > 0 ? parts.join(', ') : undefined
}
