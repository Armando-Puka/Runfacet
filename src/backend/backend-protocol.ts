export const requestHeader = 'x-runfacet-request'
export const maxSteps = 256
export type ProbeManifest = { path: string; hash: string; functions: { id: string; start: number; end: number; line: number; last: number }[] }
export interface Launch { root: string; files: ProbeManifest[] }

export type BackendEvent =
  | { kind: 'receive' }
  | { kind: 'enter'; id: string; at: number }
  | { kind: 'query'; index: number; engine: string; operation: string; at: number; owner?: string }
  | { kind: 'settle'; index: number; duration: number; failed: boolean }
  | { kind: 'finish'; duration: number; aborted: boolean }
  | { kind: 'truncated' }

export type BackendPacket =
  | { type: 'listen'; port: number; ipv6: boolean; secure: boolean }
  | { type: 'events'; token: string; batch: BackendEvent[] }
