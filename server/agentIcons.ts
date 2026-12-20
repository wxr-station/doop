import { eq } from 'drizzle-orm'
import { db } from './db/index.ts'
import * as t from './db/schema.ts'
import { MAX_AGENT_ICON_BYTES, agentIconUrl } from '../shared/customAgents.ts'
import { sniffMime, storeAsset } from './assets.ts'

/**
 * Custom agents' pictures (shared/customAgents.ts `agentIconUrl`). The bytes
 * are an ordinary immutable `/a/` asset, as a profile photo's are, and the
 * agent's row points at one. The type is read from the bytes, never from the
 * name or header the browser sent, and an agent may only point at an asset
 * that is a PNG or SVG within the size limit: viewers load it in an <img>,
 * which runs no script an SVG carries, and `/a/` serves SVG under a CSP that
 * loads nothing.
 */

export class AgentIconError extends Error {}

const ICON_EXT = { 'image/png': 'png', 'image/svg+xml': 'svg' } as const
type IconMime = keyof typeof ICON_EXT

function iconExt(mime: string | undefined): string | undefined {
  return mime && mime in ICON_EXT ? ICON_EXT[mime as IconMime] : undefined
}

/** Store an uploaded icon and return its URL, for the agent form to send
 *  with the agent. */
export async function storeAgentIcon(userId: string, buf: Buffer): Promise<string> {
  if (buf.length === 0) throw new AgentIconError('choose an image file')
  if (buf.length > MAX_AGENT_ICON_BYTES)
    throw new AgentIconError(`the icon is over ${MAX_AGENT_ICON_BYTES / 1024} KB — use a smaller image`)
  const mime = sniffMime(buf)
  const ext = iconExt(mime)
  if (!mime || !ext) throw new AgentIconError('png and svg icons are accepted')
  const asset = await storeAsset(buf, { mime, ext }, { ownerId: userId, uploadedBy: userId })
  return `/a/${asset.id}.${asset.ext}`
}

/** Whether an icon URL names a PNG or SVG within the size limit that a person
 *  uploaded outside any canvas (as `storeAgentIcon` does) and that
 *  `uploadedByTeam` says belongs to the agent's team: the shape alone would let
 *  an agent wear any other upload, a canvas's images included. */
export async function isAgentIcon(icon: string, uploadedByTeam: (ownerId: string) => boolean): Promise<boolean> {
  if (agentIconUrl(icon) !== icon) return false
  const [, file = ''] = icon.split('/a/')
  const [id = '', ext = ''] = file.split('.')
  const [row] = await db.select().from(t.assets).where(eq(t.assets.id, id))
  if (!row || row.canvasId || !row.ownerId || !uploadedByTeam(row.ownerId)) return false
  return row.ext === ext && iconExt(row.mime) === ext && row.size <= MAX_AGENT_ICON_BYTES
}
