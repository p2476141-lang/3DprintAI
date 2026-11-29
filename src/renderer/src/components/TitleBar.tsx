import { Minus, Square, X } from 'lucide-react'

export function TitleBar() {
  return (
    <div className="titlebar">
      <div className="titlebar-left no-drag">
        <span className="traffic-dot traffic-red" />
        <span className="traffic-dot traffic-yellow" />
        <span className="traffic-dot traffic-green" />
        <span className="titlebar-title">3dprintAI</span>
      </div>
      <div className="titlebar-drag" />
      <div className="window-controls no-drag">
        <button className="window-button" aria-label="Свернуть" onClick={() => window.api.minimizeWindow()}>
          <Minus size={15} strokeWidth={1.8} />
        </button>
        <button className="window-button" aria-label="Развернуть" onClick={() => window.api.toggleMaximize()}>
          <Square size={12} strokeWidth={1.8} />
        </button>
        <button className="window-button window-close" aria-label="Закрыть" onClick={() => window.api.closeWindow()}>
          <X size={15} strokeWidth={1.8} />
        </button>
      </div>
    </div>
  )
}
