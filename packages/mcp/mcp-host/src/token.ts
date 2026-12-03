/**
 * Bearer-token minting, hashing, and Authorization-header parsing for the MCP
 * host. Tokens are opaque 256-bit secrets; only their SHA-256 digest is kept.
 *
 * @module
 */

import { createHash, randomBytes } from 'node:crypto'

/** Random entropy per bearer token; 32 bytes produce a 43-character base64url value. */
const TOKEN_BYTES = 32

/** Matches the RFC 6750 `Bearer` credential with a non-empty token. */
const BEARER_HEADER = /^Bearer[ \t]+(\S+)$/i

/**
 * Mint one opaque bearer token.
 * @returns a fresh base64url token that carries 256 bits of entropy.
 */
export function mintToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url')
}

/**
 * Hash a bearer token for storage and lookup.
 * @param token - the presented bearer token.
 * @returns its lowercase hex SHA-256 digest.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/**
 * Extract the token from an HTTP `Authorization` header value.
 * @param header - raw header value, or null/undefined when absent.
 * @returns the bearer token, or undefined for any other scheme or an empty credential.
 */
export function parseBearerAuthorization(header: string | null | undefined): string | undefined {
  if (header === null || header === undefined) return undefined
  return BEARER_HEADER.exec(header)?.[1]
}
