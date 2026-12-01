import { Icon, type IconName } from './Icon'

/** Stands in for a module that isn't built yet. */
export function Placeholder({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <div className="view">
      <div className="empty">
        <Icon className="empty-art" name={icon} size={30} strokeWidth={1.4} />
        <h2>{title}</h2>
        <p>{text}</p>
      </div>
    </div>
  )
}
