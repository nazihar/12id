import { createHash, timingSafeEqual } from 'node:crypto'

/** An answer other than 200: the status, and a code the caller can act on. */
export class HttpError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
export const sameSecret = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)))
