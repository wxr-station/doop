import type { AgentRole } from '../../shared/agents'
import { agentIconUrl } from '../../shared/customAgents'
import { DoopMark } from './Logo'
import { cn } from '@/lib/utils'

/** A role's badge: a filled circle in the role's crew color with the white
 *  Doop mark inside, as on the marketing site's team section. A custom agent
 *  with an icon wears it instead, filling the circle. `size` is the circle's
 *  diameter; the mark takes about half of it. An unknown role gets a neutral
 *  ink circle so a stale card still reads.
 *
 *  The icon only ever loads through an <img> (never inline markup), and only
 *  from an address `agentIconUrl` accepts, so an SVG icon runs no script. */
export function RoleMark({
  role,
  size = 14,
  className,
  style,
}: {
  role?: Pick<AgentRole, 'color' | 'icon'>
  size?: number
  className?: string
  style?: React.CSSProperties
}) {
  const icon = agentIconUrl(role?.icon)
  return (
    <span
      className={cn('inline-grid flex-none place-items-center overflow-hidden rounded-full align-middle', className)}
      style={{ width: size, height: size, background: role?.color ?? 'var(--ink-faint)', ...style }}
      aria-hidden
    >
      {icon ? (
        <img src={icon} alt="" draggable={false} className="block size-full object-cover" />
      ) : (
        <DoopMark size={Math.round(size * 0.55)} color="#fff" className="block" />
      )}
    </span>
  )
}
