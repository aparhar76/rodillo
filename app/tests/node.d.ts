/** Just enough of Node for the check on real routes, without adding dependencies. */
declare module 'node:fs' {
  export function existsSync(p: URL | string): boolean;
  export function readdirSync(p: URL | string, options?: { recursive?: boolean; encoding?: 'utf8' }): string[];
  export function readFileSync(p: URL): Uint8Array<ArrayBuffer>;
  export function readFileSync(p: URL | string, encoding: 'utf8'): string;
}
