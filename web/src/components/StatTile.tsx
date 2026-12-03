import type { ReactNode } from 'react'
import Icon, { IconName } from './Icon'

/** label · value (+ unit) · context; optionally a meter against a goal. */
export default function StatTile({ icon, label, value, unit, children }: { icon: IconName; label: string; value: string; unit?: string; children?: ReactNode }) {
    return (
        <article className="tile">
            <h3 className="tile-label">
                <Icon name={icon} size={18} />
                {label}
            </h3>
            <p className="tile-value">
                {value}
                {unit && <span className="tile-unit"> {unit}</span>}
            </p>
            {children && <div className="tile-note">{children}</div>}
        </article>
    )
}
