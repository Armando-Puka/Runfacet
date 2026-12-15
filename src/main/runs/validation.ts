import { repositoryPath } from '../repository.js'
import type { Stage } from '../../shared/map-types.js'

export const kinds: Stage[] = ['interface', 'entry', 'logic', 'data', 'integration', 'result']

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function text(value: unknown, max: number, field: string): string
export function text(value: unknown, max: number, field: string, optional: true): string | undefined
export function text(value: unknown, max: number, field: string, optional = false) {
  if (optional && value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('Invalid ' + field + '.')
  return value.trim()
}

export function reference(value: unknown) {
  if (!record(value)) throw new Error('Invalid source range.')
  const path = repositoryPath(value.path)
  const { start, end } = value
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isInteger(start) || !Number.isInteger(end) ||
      start < 1 || end < start || end - start > 120) throw new Error('Invalid source range.')
  return { path, start, end }
}
