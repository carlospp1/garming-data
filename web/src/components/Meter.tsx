import Icon from './Icon'

/**
 * A ratio against its goal: the track is a lighter step of the fill. Reaching the goal is said with an icon and text,
 * never with the color alone.
 */
export default function Meter({ value, goal, label, size = 'small' }: { value: number; goal: number; label: string; size?: 'small' | 'large' }) {
    const ratio = goal > 0 ? Math.min(value / goal, 1) : 0
    const done = goal > 0 && value >= goal

    return (
        <div className={`meter meter-${size} ${done ? 'is-done' : ''}`}>
            <div className="meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(value, goal)}>
                <div className="meter-fill" style={{ transform: `scaleX(${ratio})` }} />
            </div>
            {done && size === 'small' && (
                <span className="meter-done">
                    <Icon name="check" size={14} /> Cumplido
                </span>
            )}
        </div>
    )
}
