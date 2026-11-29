import { BadgeCheck, Box, Boxes, ChevronDown, ChevronRight, Cpu, FileCode2, Info, Printer, Settings, Sparkles, Wrench, type LucideIcon } from 'lucide-react'
import type { MaterialInfo, PrinterDevice, ProjectState } from '../../../shared/types'

export type AppView = 'ai' | 'models' | 'gcode' | 'printers' | 'calibration' | 'settings' | 'about'

interface SidebarProps {
  view: AppView
  onView: (view: AppView) => void
  project: ProjectState
  devices: PrinterDevice[]
  materials: MaterialInfo[]
  aiReady: boolean
  onOpenMaterials: () => void
}

const NAV: Array<{ id: AppView; label: string; sub?: string; icon: LucideIcon }> = [
  { id: 'ai', label: 'AI-технолог', sub: '(Главный помощник)', icon: Sparkles },
  { id: 'models', label: 'Модели и подготовка', icon: Boxes },
  { id: 'gcode', label: 'G-code', icon: FileCode2 },
  { id: 'printers', label: 'Принтеры', icon: Printer },
  { id: 'calibration', label: 'Калибровки', icon: Wrench },
  { id: 'settings', label: 'Настройки', icon: Settings },
  { id: 'about', label: 'О программе', icon: Info }
] as const

export function Sidebar({ view, onView, project, devices, materials, aiReady, onOpenMaterials }: SidebarProps) {
  const device = devices.find((item) => item.id === project.deviceId)
  const material = materials.find((item) => item.id === project.materialId)
  const color = project.materialColor || material?.color || '#9aa0a6'
  const connection = device?.connection
  return (
    <aside className="sidebar">
      <button className="brand" onClick={() => onView('ai')} title="На главную">
        <span className="brand-mark">
          <Box size={24} strokeWidth={2.1} />
          <span className="brand-mark-dot" />
        </span>
        <span className="brand-copy">
          <span className="brand-name">3dprintAI</span>
          <span className="brand-caption">AI-технолог</span>
        </span>
        <ChevronDown size={15} className="brand-chevron" />
      </button>

      <nav className="nav">
        {NAV.map((item) => {
          const Icon = item.icon
          const active = view === item.id
          return (
            <button
              key={item.id}
              className={`nav-item ${active ? 'active' : ''}`}
              onClick={() => onView(item.id)}
            >
              <span className="nav-icon"><Icon size={19} strokeWidth={active ? 2.2 : 1.9} /></span>
              <span className="nav-label">
                {item.label}
                {item.sub && <small>{item.sub}</small>}
              </span>
              {item.id === 'ai' && <span className={`nav-live ${aiReady ? 'on' : ''}`} />}
            </button>
          )
        })}
      </nav>

      <div className="sidebar-spacer" />

      <div className="capabilities-card">
        <div className="capabilities-title">Что я могу сделать?</div>
        <div className="capability-list">
          <span><BadgeCheck size={16} /> Подготовить модель к печати</span>
          <span><BadgeCheck size={16} /> Разобрать дефекты по фото</span>
          <span><BadgeCheck size={16} /> Подобрать материал и настройки</span>
          <span><BadgeCheck size={16} /> Проверить G-code</span>
        </div>
        <button className="more-link" onClick={() => onView('about')}>
          Больше возможностей <ChevronDown size={14} />
        </button>
      </div>

      <div className="sidebar-footer">
        <span className="project-dot" />
        <span className="sidebar-project" title={project.name}>{project.name}</span>
        <Cpu size={14} />
      </div>
    </aside>
  )
}
