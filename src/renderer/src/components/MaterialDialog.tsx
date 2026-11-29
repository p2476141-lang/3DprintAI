import { useEffect, useMemo, useRef, useState } from 'react'
import type { JSX, KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react'
import {
  AlertCircle, Check, CheckCircle2, Droplet, FlaskConical, Info, Layers, Library, LoaderCircle,
  Palette, Pencil, Plus, Printer, RotateCcw, Save, Search, SlidersHorizontal, Tag, Thermometer,
  Trash2, X
} from 'lucide-react'
import type { BootstrapData, MaterialInfo, MaterialInput, ProjectState } from '../../../shared/types'
import './MaterialDialog.css'

export interface MaterialDialogProps {
  open: boolean
  data: BootstrapData
  project: ProjectState
  onClose: () => void
  onProject: (project: ProjectState) => void
  onBootstrap: (data: BootstrapData) => void
  notify: (tone: 'success' | 'error' | 'info', text: string) => void
}

type DialogTab = 'catalog' | 'custom'

interface MaterialFormState {
  name: string
  manufacturer: string
  brand: string
  type: string
  color: string
  colorName: string
  densityGPerCm3: string
  nozzleMin: string
  nozzleRecommended: string
  nozzleMax: string
  bedTemp: string
  bedTempMin: string
  bedTempMax: string
  maxVolumetricSpeed: string
  fanMin: string
  fanMax: string
  chamberTemp: string
  dryingTemperatureC: string
  dryingHours: string
  enclosureRecommended: boolean
  notes: string
}

type NumericFieldKey =
  | 'densityGPerCm3'
  | 'nozzleMin'
  | 'nozzleRecommended'
  | 'nozzleMax'
  | 'bedTemp'
  | 'bedTempMin'
  | 'bedTempMax'
  | 'maxVolumetricSpeed'
  | 'fanMin'
  | 'fanMax'
  | 'chamberTemp'
  | 'dryingTemperatureC'
  | 'dryingHours'

type MaterialFormErrors = Partial<Record<keyof MaterialFormState, string>>
type FormMessage = { tone: 'error' | 'info'; text: string }

interface ValidationResult {
  input: MaterialInput | null
  errors: MaterialFormErrors
}

const MATERIAL_TYPE_OPTIONS = [
  'PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA', 'PC', 'PVA', 'HIPS', 'PLA-CF', 'PETG-CF'
] as const

const DEFAULT_COLOR = '#2F7EF7'

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

export function MaterialDialog(props: MaterialDialogProps): JSX.Element | null {
  const { open, data, project, onClose, onProject, onBootstrap, notify } = props

  const currentMaterial = useMemo(
    () => data.materials.find((material) => material.id === project.materialId) ?? null,
    [data.materials, project.materialId]
  )
  const printer = useMemo(
    () => data.printers.find((item) => item.id === project.printerId) ?? null,
    [data.printers, project.printerId]
  )
  const currentColor = normalizeHex(project.materialColor) ?? normalizeHex(currentMaterial?.color) ?? DEFAULT_COLOR

  const [tab, setTab] = useState<DialogTab>('catalog')
  const [search, setSearch] = useState('')
  const [manufacturerFilter, setManufacturerFilter] = useState('')
  const [typeFilter, setTypeFilter] = useState('')
  const [compatibleOnly, setCompatibleOnly] = useState(false)
  const [colorDrafts, setColorDrafts] = useState<Record<string, string>>({})
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<MaterialFormState>(() => createEmptyForm(currentColor))
  const [formErrors, setFormErrors] = useState<MaterialFormErrors>({})
  const [formMessage, setFormMessage] = useState<FormMessage | null>(null)

  const busyRef = useRef<string | null>(null)
  const onCloseRef = useRef(onClose)
  const dialogRef = useRef<HTMLDivElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const catalogTabRef = useRef<HTMLButtonElement>(null)
  const customTabRef = useRef<HTMLButtonElement>(null)
  const lastFocusedRef = useRef<HTMLElement | null>(null)

  const editingMaterial = editingId
    ? data.materials.find((material) => material.id === editingId) ?? null
    : null

  const manufacturerOptions = useMemo(() => {
    const values = new Set<string>()
    for (const material of data.materials) {
      const value = material.manufacturer?.trim()
      if (value) values.add(value)
    }
    return Array.from(values).sort((left, right) => left.localeCompare(right, 'ru'))
  }, [data.materials])

  const typeFilterOptions = useMemo(() => {
    const values = new Set<string>()
    for (const material of data.materials) {
      if (material.type?.trim()) values.add(material.type.trim())
    }
    return Array.from(values).sort((left, right) => left.localeCompare(right, 'ru'))
  }, [data.materials])

  const typeFormOptions = useMemo(() => {
    const values = new Set<string>(MATERIAL_TYPE_OPTIONS)
    if (editingMaterial?.type) values.add(editingMaterial.type.toUpperCase())
    if (form.type) values.add(form.type.trim().toUpperCase())
    return Array.from(values)
  }, [editingMaterial, form.type])

  const query = search.trim().toLowerCase()
  const filteredMaterials = useMemo(() => {
    return data.materials.filter((material) => {
      if (manufacturerFilter && material.manufacturer !== manufacturerFilter) return false
      if (typeFilter && material.type !== typeFilter) return false
      if (compatibleOnly && !material.profileReady) return false
      if (!query) return true
      return [material.name, material.manufacturer, material.brand, material.type].some((value) =>
        value?.toLowerCase().includes(query)
      )
    })
  }, [data.materials, manufacturerFilter, typeFilter, compatibleOnly, query])

  const customCount = useMemo(
    () => data.materials.filter((material) => material.source === 'custom').length,
    [data.materials]
  )

  const filtersActive = Boolean(search.trim() || manufacturerFilter || typeFilter || compatibleOnly)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return
    setTab('catalog')
    setSearch('')
    setManufacturerFilter('')
    setTypeFilter('')
    setCompatibleOnly(false)
    setColorDrafts({})
    setCardErrors({})
    busyRef.current = null
    setBusy(null)
    setEditingId(null)
    setForm(createEmptyForm(currentColor))
    setFormErrors({})
    setFormMessage(null)
    // Intentionally tied to `open` only: project changes while the dialog is open
    // must not wipe the user's draft.
  }, [open])

  useEffect(() => {
    if (!open) return
    lastFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = dialogRef.current
    dialog?.focus()

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter((element) => element.getClientRects().length > 0)
      if (focusable.length === 0) {
        event.preventDefault()
        dialogRef.current.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || active === dialogRef.current) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      const previous = lastFocusedRef.current
      if (previous && previous.isConnected) previous.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open || !editingId) return
    const timer = window.setTimeout(() => nameInputRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [open, editingId])

  function startBusy(action: string): boolean {
    if (busyRef.current) return false
    busyRef.current = action
    setBusy(action)
    return true
  }

  function finishBusy(): void {
    busyRef.current = null
    setBusy(null)
  }

  function resetForm(): void {
    setEditingId(null)
    setForm(createEmptyForm(currentColor))
    setFormErrors({})
    setFormMessage(null)
  }

  function clearCardError(materialId: string): void {
    setCardErrors((current) => {
      if (!(materialId in current)) return current
      const next = { ...current }
      delete next[materialId]
      return next
    })
  }

  function changeColorDraft(materialId: string, value: string): void {
    setColorDrafts((current) => ({ ...current, [materialId]: value }))
    clearCardError(materialId)
  }

  function updateForm(patch: Partial<MaterialFormState>): void {
    setForm((current) => ({ ...current, ...patch }))
    setFormErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch) as Array<keyof MaterialFormState>) {
        if (next[key]) {
          delete next[key]
          changed = true
        }
      }
      return changed ? next : current
    })
    setFormMessage(null)
  }

  function resetFilters(): void {
    setSearch('')
    setManufacturerFilter('')
    setTypeFilter('')
    setCompatibleOnly(false)
  }

  function startEdit(material: MaterialInfo): void {
    if (material.source !== 'custom') return
    setEditingId(material.id)
    setForm(formFromMaterial(material))
    setFormErrors({})
    setFormMessage(null)
    setTab('custom')
  }

  function cancelEdit(): void {
    resetForm()
  }

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const next: DialogTab = tab === 'catalog' ? 'custom' : 'catalog'
    setTab(next)
    window.setTimeout(() => {
      if (next === 'catalog') catalogTabRef.current?.focus()
      else customTabRef.current?.focus()
    }, 0)
  }

  function validateCurrentForm(): MaterialInput | null {
    const { input, errors } = buildMaterialInput(form)
    setFormErrors(errors)
    if (input) {
      setFormMessage(null)
      return input
    }
    setFormMessage({ tone: 'error', text: 'Проверьте выделенные поля — данные не отправлены.' })
    const firstError = Object.keys(errors)[0]
    if (firstError) {
      window.setTimeout(() => {
        const field = dialogRef.current?.querySelector<HTMLElement>(`[name="${firstError}"]`)
        field?.scrollIntoView({ block: 'center' })
        field?.focus({ preventScroll: true })
      }, 0)
    }
    return null
  }

  async function applyMaterial(material: MaterialInfo): Promise<void> {
    if (!material.profileReady) return
    const rawColor = colorDrafts[material.id] ?? material.color
    const color = normalizeHex(rawColor)
    if (!color) {
      const message = 'Укажите цвет в формате #RRGGBB.'
      setCardErrors((current) => ({ ...current, [material.id]: message }))
      notify('error', message)
      return
    }
    if (!startBusy(`select:${material.id}`)) return
    clearCardError(material.id)
    try {
      const result = await window.api.selectMaterial(material.id, color)
      if (result.ok && result.data) {
        onProject(result.data)
        notify('success', `Материал «${material.name}» выбран для проекта.`)
        onClose()
        return
      }
      const message = result.error ?? 'Не удалось выбрать материал.'
      setCardErrors((current) => ({ ...current, [material.id]: message }))
      notify('error', message)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setCardErrors((current) => ({ ...current, [material.id]: message }))
      notify('error', message)
    } finally {
      finishBusy()
    }
  }

  async function removeCustomMaterial(material: MaterialInfo): Promise<void> {
    if (material.source !== 'custom') return
    const confirmed = window.confirm(
      `Удалить материал «${material.name}» из пользовательского каталога? Это действие нельзя отменить.`
    )
    if (!confirmed) return
    if (!startBusy(`delete:${material.id}`)) return
    clearCardError(material.id)
    try {
      const result = await window.api.deleteCustomMaterial(material.id)
      if (result.ok && result.data) {
        onBootstrap(result.data)
        if (editingId === material.id) resetForm()
        setColorDrafts((current) => {
          if (!(material.id in current)) return current
          const next = { ...current }
          delete next[material.id]
          return next
        })
        setCardErrors((current) => {
          if (!(material.id in current)) return current
          const next = { ...current }
          delete next[material.id]
          return next
        })
        notify('success', `Материал «${material.name}» удалён.`)
        return
      }
      const message = result.error ?? 'Не удалось удалить материал.'
      setCardErrors((current) => ({ ...current, [material.id]: message }))
      notify('error', message)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setCardErrors((current) => ({ ...current, [material.id]: message }))
      notify('error', message)
    } finally {
      finishBusy()
    }
  }

  async function createMaterial(selectAfterCreate: boolean): Promise<void> {
    if (busyRef.current) return
    const input = validateCurrentForm()
    if (!input) return
    if (!startBusy(selectAfterCreate ? 'create-select' : 'create')) return
    const previousIds = new Set(data.materials.map((material) => material.id))
    try {
      const result = await window.api.createCustomMaterial(input)
      if (!result.ok || !result.data) {
        const message = result.error ?? 'Не удалось создать материал.'
        setFormMessage({ tone: 'error', text: message })
        notify('error', message)
        return
      }
      const nextData = result.data
      onBootstrap(nextData)
      const created = findCreatedMaterial(previousIds, nextData.materials, input)
      resetForm()

      if (!selectAfterCreate) {
        resetFilters()
        setTab('catalog')
        notify('success', `Материал «${input.name}» создан.`)
        return
      }

      if (!created) {
        resetFilters()
        setTab('catalog')
        const message = 'Материал создан, но не найден в обновлённом каталоге. Выберите его вручную.'
        setFormMessage({ tone: 'error', text: message })
        notify('error', message)
        return
      }

      const color = normalizeHex(input.color) ?? normalizeHex(created.color) ?? DEFAULT_COLOR
      const selection = await window.api.selectMaterial(created.id, color)
      if (selection.ok && selection.data) {
        onProject(selection.data)
        notify('success', `Материал «${created.name}» создан и выбран для проекта.`)
        onClose()
        return
      }
      const message = selection.error ?? 'Материал создан, но выбрать его не удалось.'
      setFormMessage({ tone: 'error', text: message })
      setCardErrors((current) => ({ ...current, [created.id]: message }))
      notify('error', message)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setFormMessage({ tone: 'error', text: message })
      notify('error', message)
    } finally {
      finishBusy()
    }
  }

  async function saveEditedMaterial(): Promise<void> {
    if (!editingId || busyRef.current) return
    const input = validateCurrentForm()
    if (!input) return
    const materialId = editingId
    if (!startBusy('update')) return
    try {
      const result = await window.api.updateCustomMaterial(materialId, input)
      if (result.ok && result.data) {
        onBootstrap(result.data)
        resetForm()
        setTab('catalog')
        notify('success', `Материал «${input.name}» обновлён.`)
        return
      }
      const message = result.error ?? 'Не удалось обновить материал.'
      setFormMessage({ tone: 'error', text: message })
      notify('error', message)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setFormMessage({ tone: 'error', text: message })
      notify('error', message)
    } finally {
      finishBusy()
    }
  }

  function handleFormSubmit(): void {
    if (busyRef.current) return
    if (editingId) void saveEditedMaterial()
    else void createMaterial(true)
  }

  if (!open) return null

  return (
    <div
      className="material-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="material-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="material-dialog-title"
        aria-describedby="material-dialog-description"
        ref={dialogRef}
        tabIndex={-1}
      >
        <header className="material-dialog-head">
          <div className="material-dialog-heading">
            <span className="material-dialog-mark" aria-hidden="true">
              <Palette size={21} />
            </span>
            <div className="material-dialog-heading-copy">
              <span className="material-dialog-eyebrow">
                <Library size={11} aria-hidden="true" />
                Проект «{project.name}»
              </span>
              <h2 id="material-dialog-title">Материал</h2>
              <div className="material-dialog-sub" id="material-dialog-description">
                <span>
                  Текущий материал: <strong>{currentMaterial?.name ?? 'не найден в каталоге'}</strong>
                </span>
                <span className="material-dialog-dot" aria-hidden="true" />
                <span className="material-dialog-printer">
                  <Printer size={12} aria-hidden="true" />
                  {printer?.name ?? 'принтер не выбран'}
                </span>
                {currentMaterial && (
                  <span className={`material-ready-badge ${currentMaterial.profileReady ? 'ready' : 'not-ready'}`}>
                    {currentMaterial.profileReady ? <CheckCircle2 size={11} aria-hidden="true" /> : <AlertCircle size={11} aria-hidden="true" />}
                    {currentMaterial.profileReady ? 'Профиль готов' : 'Профиль не готов'}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="material-dialog-close"
            aria-label="Закрыть выбор материала"
            title="Закрыть"
            onClick={onClose}
          >
            <X size={19} aria-hidden="true" />
          </button>
        </header>

        <div className="material-dialog-body">
          <aside className="material-dialog-aside" aria-label="Текущая конфигурация проекта">
            <CurrentMaterialPanel material={currentMaterial} printer={printer} color={currentColor} />
          </aside>

          <section className="material-dialog-main">
            <div className="material-tabs" role="tablist" aria-label="Способ выбора материала">
              <button
                type="button"
                role="tab"
                id="material-catalog-tab"
                aria-selected={tab === 'catalog'}
                aria-controls="material-catalog-panel"
                tabIndex={tab === 'catalog' ? 0 : -1}
                ref={catalogTabRef}
                className="material-tab"
                onClick={() => setTab('catalog')}
                onKeyDown={handleTabKeyDown}
              >
                <Library size={14} aria-hidden="true" />
                Каталог
                <span className="material-tab-count">{data.materials.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                id="material-custom-tab"
                aria-selected={tab === 'custom'}
                aria-controls="material-custom-panel"
                tabIndex={tab === 'custom' ? 0 : -1}
                ref={customTabRef}
                className="material-tab"
                onClick={() => setTab('custom')}
                onKeyDown={handleTabKeyDown}
              >
                <FlaskConical size={14} aria-hidden="true" />
                Свой материал
                {customCount > 0 && <span className="material-tab-count">{customCount}</span>}
              </button>
            </div>

            {tab === 'catalog' ? (
              <div
                className="material-tab-panel material-catalog-panel"
                role="tabpanel"
                id="material-catalog-panel"
                aria-labelledby="material-catalog-tab"
              >
                <div className="material-filters">
                  <div className="material-filter-row">
                    <div className="material-search">
                      <Search size={14} aria-hidden="true" />
                      <input
                        type="search"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Название, производитель, марка, тип"
                        aria-label="Поиск материалов"
                      />
                    </div>
                    <label className="material-select-wrap">
                      <span className="material-select-label">Производитель</span>
                      <select
                        value={manufacturerFilter}
                        onChange={(event) => setManufacturerFilter(event.target.value)}
                        aria-label="Фильтр по производителю"
                      >
                        <option value="">Все производители</option>
                        {manufacturerOptions.map((manufacturer) => (
                          <option key={manufacturer} value={manufacturer}>{manufacturer}</option>
                        ))}
                      </select>
                    </label>
                    <label className="material-select-wrap">
                      <span className="material-select-label">Тип</span>
                      <select
                        value={typeFilter}
                        onChange={(event) => setTypeFilter(event.target.value)}
                        aria-label="Фильтр по типу материала"
                      >
                        <option value="">Все типы</option>
                        {typeFilterOptions.map((type) => (
                          <option key={type} value={type}>{type}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="material-filter-foot">
                    <label className="material-compat-toggle">
                      <input
                        type="checkbox"
                        checked={compatibleOnly}
                        onChange={(event) => setCompatibleOnly(event.target.checked)}
                      />
                      <span>Только совместимые с принтером</span>
                    </label>
                    <div className="material-results">
                      <span role="status" aria-live="polite">
                        {filteredMaterials.length} из {data.materials.length}
                      </span>
                      {filtersActive && (
                        <button type="button" className="material-clear-filters" onClick={resetFilters}>
                          <RotateCcw size={11} aria-hidden="true" />
                          Сбросить
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {filteredMaterials.length === 0 ? (
                  <div className="material-empty">
                    <span className="material-empty-icon" aria-hidden="true"><Search size={26} /></span>
                    <h3>Материалы не найдены</h3>
                    <p>Измените поиск или сбросьте фильтры. Каталог показывает только реальные материалы, установленные в системе или добавленные вами.</p>
                    {filtersActive && (
                      <button type="button" className="material-secondary-button" onClick={resetFilters}>
                        <RotateCcw size={13} aria-hidden="true" />
                        Сбросить фильтры
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    className="material-card-list"
                    tabIndex={0}
                    aria-label="Список материалов"
                    aria-busy={busy !== null}
                  >
                    {filteredMaterials.map((material) => (
                      <MaterialCard
                        key={material.id}
                        material={material}
                        isCurrent={material.id === project.materialId}
                        color={colorDrafts[material.id] ?? (material.id === project.materialId ? currentColor : material.color)}
                        onColorChange={(value) => changeColorDraft(material.id, value)}
                        onSelect={() => void applyMaterial(material)}
                        onEdit={() => startEdit(material)}
                        onDelete={() => void removeCustomMaterial(material)}
                        actionsDisabled={busy !== null}
                        selecting={busy === `select:${material.id}`}
                        deleting={busy === `delete:${material.id}`}
                        error={cardErrors[material.id]}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div
                className="material-tab-panel material-custom-panel"
                role="tabpanel"
                id="material-custom-panel"
                aria-labelledby="material-custom-tab"
              >
                <CustomMaterialForm
                  form={form}
                  errors={formErrors}
                  message={formMessage}
                  editingMaterial={editingMaterial}
                  typeOptions={typeFormOptions}
                  busy={busy !== null}
                  nameInputRef={nameInputRef}
                  onChange={updateForm}
                  onSubmit={handleFormSubmit}
                  onSave={() => void createMaterial(false)}
                  onCancelEdit={cancelEdit}
                />
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

interface MaterialCardProps {
  material: MaterialInfo
  isCurrent: boolean
  color: string
  onColorChange: (value: string) => void
  onSelect: () => void
  onEdit: () => void
  onDelete: () => void
  actionsDisabled: boolean
  selecting: boolean
  deleting: boolean
  error?: string
}

function MaterialCard(props: MaterialCardProps): JSX.Element {
  const {
    material, isCurrent, color, onColorChange, onSelect, onEdit, onDelete,
    actionsDisabled, selecting, deleting, error
  } = props
  const ready = material.profileReady
  const note = material.profileNote?.trim()
  const fallbackNote = 'Профиль не готов для выбранного принтера — выбор материала недоступен.'
  const noteText = note || fallbackNote
  const noteId = `material-profile-note-${material.id}`
  const swatchColor = normalizeHex(color) ?? normalizeHex(material.color) ?? '#9AA0A6'
  const colorInputValue = normalizeHex(color) ?? normalizeHex(material.color) ?? DEFAULT_COLOR
  const bedHint = formatBedHint(material)
  const nozzleHint = formatNozzleHint(material)

  return (
    <article className={`material-card ${isCurrent ? 'current' : ''}`} aria-label={`Материал ${material.name}`}>
      <div className="material-card-head">
        <span
          className="material-card-swatch"
          style={{ backgroundColor: swatchColor }}
          title={`Цвет: ${normalizeHex(color) ?? swatchColor}`}
          aria-hidden="true"
        />
        <div className="material-card-body">
          <div className="material-card-title">
            <h3>{material.name}</h3>
            {isCurrent && (
              <span className="material-badge current">
                <Check size={10} aria-hidden="true" />
                Текущий
              </span>
            )}
            <span className={`material-badge ${material.source ?? 'catalog'}`}>{sourceLabel(material.source)}</span>
          </div>
          <p className="material-card-meta">
            {material.manufacturer || material.brand
              ? `${material.manufacturer || '—'} · ${material.brand || '—'}`
              : 'Производитель и марка не указаны'}
          </p>
          <div className="material-card-facts">
            <span title="Тип материала">
              <Tag size={12} aria-hidden="true" />
              {material.type || 'тип не указан'}
            </span>
            <span title={nozzleHint}>
              <Thermometer size={12} aria-hidden="true" />
              {formatNozzle(material)}
            </span>
            <span title={bedHint}>
              <Layers size={12} aria-hidden="true" />
              Стол: {formatBed(material)}
            </span>
            {material.densityGPerCm3 > 0 && (
              <span title="Плотность материала">
                <Droplet size={12} aria-hidden="true" />
                {material.densityGPerCm3} г/см³
              </span>
            )}
          </div>
          <div className="material-card-profile">
            <span className={`material-ready-badge ${ready ? 'ready' : 'not-ready'}`}>
              {ready ? <CheckCircle2 size={11} aria-hidden="true" /> : <AlertCircle size={11} aria-hidden="true" />}
              {ready ? 'Профиль готов' : 'Профиль не готов'}
            </span>
            {material.profileName && <span className="material-profile-name">{material.profileName}</span>}
            {!ready && (
              <span className="material-profile-note" id={noteId}>
                {noteText}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="material-card-actions">
        {material.source === 'custom' && (
          <>
            <button
              type="button"
              className="material-mini-button"
              onClick={onEdit}
              disabled={actionsDisabled}
              aria-label={`Изменить материал ${material.name}`}
            >
              <Pencil size={12} aria-hidden="true" />
              Изменить
            </button>
            <button
              type="button"
              className="material-mini-button danger"
              onClick={onDelete}
              disabled={actionsDisabled}
              aria-label={`Удалить материал ${material.name}`}
            >
              {deleting
                ? <LoaderCircle size={12} className="material-spinner" aria-hidden="true" />
                : <Trash2 size={12} aria-hidden="true" />}
              Удалить
            </button>
          </>
        )}
        <div className="material-card-apply">
          <div className="material-card-color">
            <span className="material-card-color-label">
              <Palette size={11} aria-hidden="true" />
              Цвет
            </span>
            <div className="material-color-input">
              <input
                type="color"
                className="material-color-native"
                value={colorInputValue}
                onChange={(event) => onColorChange(event.target.value.toUpperCase())}
                aria-label={`Цвет для материала ${material.name}`}
                disabled={actionsDisabled}
              />
              <input
                type="text"
                className="material-hex-input"
                value={color}
                maxLength={7}
                spellCheck={false}
                onChange={(event) => onColorChange(event.target.value)}
                aria-label={`HEX-код цвета для материала ${material.name}`}
                disabled={actionsDisabled}
              />
            </div>
          </div>
          <button
            type="button"
            className="material-select-button"
            onClick={onSelect}
            disabled={!ready || actionsDisabled}
            title={ready ? `Выбрать материал «${material.name}»` : noteText}
            aria-label={`Выбрать материал ${material.name}`}
            aria-describedby={!ready ? noteId : undefined}
          >
            {selecting
              ? <LoaderCircle size={13} className="material-spinner" aria-hidden="true" />
              : <Check size={13} aria-hidden="true" />}
            Выбрать
          </button>
        </div>
      </div>

      {error && (
        <p className="material-inline-error" role="alert">
          <AlertCircle size={12} aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </article>
  )
}

interface CurrentMaterialPanelProps {
  material: MaterialInfo | null
  printer: BootstrapData['printers'][number] | null
  color: string
}

function CurrentMaterialPanel({ material, printer, color }: CurrentMaterialPanelProps): JSX.Element {
  return (
    <>
      <div className="material-aside-title">
        <span>Текущий материал</span>
        <span className="material-aside-hint">проект</span>
      </div>
      {material ? (
        <section className="material-current-card" aria-label="Информация о текущем материале">
          <div className="material-current-top">
            <span className="material-current-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
            <div className="material-current-copy">
              <h3>{material.name}</h3>
              <p>{material.type}{material.colorName ? ` · ${material.colorName}` : ''}</p>
              <code className="material-current-hex">{color}</code>
            </div>
          </div>
          <div className="material-current-facts">
            <CurrentFact label="Производитель" value={material.manufacturer || '—'} />
            <CurrentFact label="Марка" value={material.brand || '—'} />
            <CurrentFact label="Тип" value={material.type || '—'} />
            <CurrentFact
              label="Плотность"
              value={material.densityGPerCm3 > 0 ? `${material.densityGPerCm3} г/см³` : '—'}
            />
            <CurrentFact label="Сопло" value={formatNozzle(material)} />
            <CurrentFact label="Стол" value={formatBed(material)} />
            <CurrentFact label="Профиль" value={material.profileName || '—'} />
            <CurrentFact label="Источник" value={sourceLabel(material.source)} />
          </div>
          <ReadinessState material={material} printerName={printer?.name ?? null} />
          {material.profileSource && (
            <p className="material-current-profile">
              <strong>Источник профиля:</strong> {material.profileSource}
            </p>
          )}
          {material.dataSource && <p className="material-data-source">{material.dataSource}</p>}
        </section>
      ) : (
        <section className="material-current-card" aria-label="Информация о текущем материале">
          <p className="material-current-empty">
            Материал проекта не найден в каталоге. Выберите реальный материал в списке справа.
          </p>
        </section>
      )}

      <div className="material-aside-title">
        <span>Принтер проекта</span>
      </div>
      {printer ? (
        <section className="material-printer-card" aria-label="Принтер проекта">
          <div className="material-printer-head">
            <span className="material-printer-icon" aria-hidden="true"><Printer size={16} /></span>
            <div className="material-printer-copy">
              <strong>{printer.name}</strong>
              <span>{printer.vendor} · сопло {printer.nozzleDiameter} мм</span>
            </div>
          </div>
          <p className="material-printer-meta">
            {printer.buildVolume.x}×{printer.buildVolume.y}×{printer.buildVolume.z} мм · макс. {printer.maxNozzleTemp} °C
          </p>
          <div className={`material-printer-state ${printer.profileReady ? 'ready' : 'not-ready'}`}>
            {printer.profileReady
              ? <CheckCircle2 size={13} aria-hidden="true" />
              : <AlertCircle size={13} aria-hidden="true" />}
            <span>
              {printer.profileReady
                ? 'Профиль принтера готов'
                : `Профиль принтера не готов${printer.profileNote ? `: ${printer.profileNote}` : '.'}`}
            </span>
          </div>
          {printer.profileReady && printer.profileNote && (
            <p className="material-profile-note">{printer.profileNote}</p>
          )}
        </section>
      ) : (
        <section className="material-printer-card" aria-label="Принтер проекта">
          <p className="material-current-empty">Принтер не выбран.</p>
        </section>
      )}
    </>
  )
}

function CurrentFact({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="material-current-fact">
      <span>{label}</span>
      <strong title={value}>{value}</strong>
    </div>
  )
}

function ReadinessState({ material, printerName }: { material: MaterialInfo; printerName: string | null }): JSX.Element {
  const note = material.profileNote?.trim()
  return (
    <div className={`material-ready-state ${material.profileReady ? 'ready' : 'not-ready'}`}>
      {material.profileReady
        ? <CheckCircle2 size={15} aria-hidden="true" />
        : <AlertCircle size={15} aria-hidden="true" />}
      <div>
        <strong>{material.profileReady ? 'Профиль готов' : 'Профиль не готов'}</strong>
        <span>
          {material.profileReady
            ? (printerName
              ? `Материал совместим с принтером ${printerName}.`
              : 'Материал совместим с выбранным принтером.')
            : (note ?? 'Выбор материала заблокирован, пока для него нет готового профиля.')}
        </span>
      </div>
    </div>
  )
}

interface CustomMaterialFormProps {
  form: MaterialFormState
  errors: MaterialFormErrors
  message: FormMessage | null
  editingMaterial: MaterialInfo | null
  typeOptions: string[]
  busy: boolean
  nameInputRef: RefObject<HTMLInputElement | null>
  onChange: (patch: Partial<MaterialFormState>) => void
  onSubmit: () => void
  onSave: () => void
  onCancelEdit: () => void
}

function CustomMaterialForm(props: CustomMaterialFormProps): JSX.Element {
  const {
    form, errors, message, editingMaterial, typeOptions, busy, nameInputRef,
    onChange, onSubmit, onSave, onCancelEdit
  } = props
  const editing = Boolean(editingMaterial)

  return (
    <form
      className="material-form"
      noValidate
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <div className="material-form-head">
        <span className="material-form-head-icon" aria-hidden="true">
          {editing ? <Pencil size={17} /> : <Plus size={18} />}
        </span>
        <div className="material-form-head-copy">
          <h3>{editing ? 'Редактирование своего материала' : 'Новый свой материал'}</h3>
          <p>
            {editing
              ? `Изменения применятся к «${editingMaterial?.name ?? ''}». Профиль будет пересобран после сохранения.`
              : 'Заполните реальные параметры материала. Значения проверяются на клиенте и не отправляются с NaN.'}
          </p>
          {editingMaterial && (
            <p className="material-form-profile-line">
              <span className={`material-ready-badge ${editingMaterial.profileReady ? 'ready' : 'not-ready'}`}>
                {editingMaterial.profileReady ? <CheckCircle2 size={11} aria-hidden="true" /> : <AlertCircle size={11} aria-hidden="true" />}
                {editingMaterial.profileReady ? 'Профиль готов' : 'Профиль не готов'}
              </span>
              <span>{editingMaterial.profileName || 'Профиль без имени'}{editingMaterial.profileNote ? ` · ${editingMaterial.profileNote}` : ''}</span>
            </p>
          )}
        </div>
      </div>

      <fieldset className="material-form-fieldset" disabled={busy}>
        <section className="material-form-section">
          <div className="material-form-section-head">
            <span className="material-form-section-icon" aria-hidden="true"><Tag size={15} /></span>
            <div>
              <h4>Основное</h4>
              <p>Название, производитель и тип так, как они будут показаны в проекте.</p>
            </div>
          </div>
          <div className="material-form-grid">
            <TextField
              className="material-field-full"
              name="name"
              label="Название"
              value={form.name}
              onChange={(value) => onChange({ name: value })}
              error={errors.name}
              maxLength={120}
              required
              placeholder="Например, PLA Basic Blue"
              inputRef={nameInputRef}
            />
            <TextField
              name="manufacturer"
              label="Производитель"
              value={form.manufacturer}
              onChange={(value) => onChange({ manufacturer: value })}
              error={errors.manufacturer}
              maxLength={80}
              required
              placeholder="Bambu Lab"
            />
            <TextField
              name="brand"
              label="Марка / линейка"
              value={form.brand}
              onChange={(value) => onChange({ brand: value })}
              error={errors.brand}
              maxLength={80}
              required
              placeholder="Basic"
            />
            <SelectField
              name="type"
              label="Тип"
              value={form.type}
              options={typeOptions}
              optionLabel={typeOptionLabel}
              onChange={(value) => onChange({ type: value })}
              error={errors.type}
              hint="Поддержки растворимого типа — PVA."
              required
            />
            <TextField
              name="colorName"
              label="Название цвета"
              value={form.colorName}
              onChange={(value) => onChange({ colorName: value })}
              error={errors.colorName}
              maxLength={40}
              placeholder="синий"
              hint="Необязательно."
            />
            <div className={`material-field material-field-full ${errors.color ? 'invalid' : ''}`}>
              <span className="material-field-label" id="material-color-label">
                Цвет
                <span className="material-required" aria-hidden="true"> *</span>
              </span>
              <ColorInput
                value={form.color}
                onChange={(value) => onChange({ color: value })}
                label="Цвет материала"
                fallback={DEFAULT_COLOR}
                inputName="color"
                error={errors.color}
                describedBy="color-hint"
              />
              <span className="material-field-hint" id="color-hint">
                Формат #RRGGBB. Цвет сохраняется в профиле материала.
              </span>
              {errors.color && (
                <span className="material-field-error" id="color-error">
                  <AlertCircle size={11} aria-hidden="true" />
                  {errors.color}
                </span>
              )}
            </div>
          </div>
        </section>

        <section className="material-form-section">
          <div className="material-form-section-head">
            <span className="material-form-section-icon" aria-hidden="true"><Thermometer size={15} /></span>
            <div>
              <h4>Температуры</h4>
              <p>Диапазоны сопла и стола проверяются на возрастание: минимум ≤ рекомендуемая ≤ максимум.</p>
            </div>
          </div>
          <div className="material-form-grid three">
            <NumberField
              name="densityGPerCm3"
              label="Плотность, г/см³"
              value={form.densityGPerCm3}
              onChange={(value) => onChange({ densityGPerCm3: value })}
              error={errors.densityGPerCm3}
              min={0.5}
              max={3}
              step={0.01}
              required
            />
            <NumberField
              name="bedTemp"
              label="Стол, °C"
              value={form.bedTemp}
              onChange={(value) => onChange({ bedTemp: value })}
              error={errors.bedTemp}
              min={0}
              max={160}
              step={1}
              required
            />
            <NumberField
              name="chamberTemp"
              label="Камера, °C"
              value={form.chamberTemp}
              onChange={(value) => onChange({ chamberTemp: value })}
              error={errors.chamberTemp}
              min={0}
              max={100}
              step={1}
              hint="Необязательно."
            />
            <NumberField
              name="nozzleMin"
              label="Сопло: минимум, °C"
              value={form.nozzleMin}
              onChange={(value) => onChange({ nozzleMin: value })}
              error={errors.nozzleMin}
              min={120}
              max={400}
              step={1}
              required
            />
            <NumberField
              name="nozzleRecommended"
              label="Сопло: рекомендуется, °C"
              value={form.nozzleRecommended}
              onChange={(value) => onChange({ nozzleRecommended: value })}
              error={errors.nozzleRecommended}
              min={120}
              max={400}
              step={1}
              required
            />
            <NumberField
              name="nozzleMax"
              label="Сопло: максимум, °C"
              value={form.nozzleMax}
              onChange={(value) => onChange({ nozzleMax: value })}
              error={errors.nozzleMax}
              min={120}
              max={400}
              step={1}
              required
            />
            <NumberField
              name="bedTempMin"
              label="Стол: минимум, °C"
              value={form.bedTempMin}
              onChange={(value) => onChange({ bedTempMin: value })}
              error={errors.bedTempMin}
              min={0}
              max={160}
              step={1}
              hint="Необязательно."
            />
            <NumberField
              name="bedTempMax"
              label="Стол: максимум, °C"
              value={form.bedTempMax}
              onChange={(value) => onChange({ bedTempMax: value })}
              error={errors.bedTempMax}
              min={0}
              max={160}
              step={1}
              hint="Необязательно."
            />
          </div>
        </section>

        <section className="material-form-section">
          <div className="material-form-section-head">
            <span className="material-form-section-icon" aria-hidden="true"><SlidersHorizontal size={15} /></span>
            <div>
              <h4>Слайсинг и охлаждение</h4>
              <p>Объёмный расход и обдув — необязательные ограничения для подготовки G-code.</p>
            </div>
          </div>
          <div className="material-form-grid three">
            <NumberField
              name="maxVolumetricSpeed"
              label="Макс. расход, мм³/с"
              value={form.maxVolumetricSpeed}
              onChange={(value) => onChange({ maxVolumetricSpeed: value })}
              error={errors.maxVolumetricSpeed}
              min={0.1}
              max={100}
              step={0.1}
              hint="Необязательно."
            />
            <NumberField
              name="fanMin"
              label="Обдув: минимум, %"
              value={form.fanMin}
              onChange={(value) => onChange({ fanMin: value })}
              error={errors.fanMin}
              min={0}
              max={100}
              step={1}
              hint="Необязательно."
            />
            <NumberField
              name="fanMax"
              label="Обдув: максимум, %"
              value={form.fanMax}
              onChange={(value) => onChange({ fanMax: value })}
              error={errors.fanMax}
              min={0}
              max={100}
              step={1}
              hint="Необязательно."
            />
          </div>
        </section>

        <section className="material-form-section">
          <div className="material-form-section-head">
            <span className="material-form-section-icon" aria-hidden="true"><FlaskConical size={15} /></span>
            <div>
              <h4>Сушка и камера</h4>
              <p>Условия хранения и печати, которые важны для качества модели.</p>
            </div>
          </div>
          <div className="material-form-grid">
            <NumberField
              name="dryingTemperatureC"
              label="Сушка, °C"
              value={form.dryingTemperatureC}
              onChange={(value) => onChange({ dryingTemperatureC: value })}
              error={errors.dryingTemperatureC}
              min={30}
              max={120}
              step={1}
              hint="Необязательно."
            />
            <NumberField
              name="dryingHours"
              label="Сушка, часы"
              value={form.dryingHours}
              onChange={(value) => onChange({ dryingHours: value })}
              error={errors.dryingHours}
              min={0.5}
              max={48}
              step={0.5}
              hint="Необязательно."
            />
            <label className="material-checkbox-field">
              <input
                type="checkbox"
                checked={form.enclosureRecommended}
                onChange={(event) => onChange({ enclosureRecommended: event.target.checked })}
              />
              <span className="material-checkbox-copy">
                Закрытая камера
                <small>Отметьте, если производитель рекомендует печатать с закрытой камерой.</small>
              </span>
            </label>
          </div>
        </section>

        <section className="material-form-section">
          <div className="material-form-section-head">
            <span className="material-form-section-icon" aria-hidden="true"><Info size={15} /></span>
            <div>
              <h4>Заметки</h4>
              <p>Ограничения, адгезия, особенности сушки — то, что важно помнить.</p>
            </div>
          </div>
          <label className="material-field material-field-full">
            <span className="material-field-label">Заметки</span>
            <textarea
              id="notes"
              name="notes"
              value={form.notes}
              maxLength={2000}
              rows={3}
              placeholder="Например: требует сушки перед печатью, слабая межслойная адгезия…"
              onChange={(event) => onChange({ notes: event.target.value })}
            />
            <span className="material-field-hint">Необязательно. {form.notes.length}/2000</span>
          </label>
        </section>
      </fieldset>

      {message && (
        <div className={`material-form-message ${message.tone === 'info' ? 'info' : ''}`} role="alert">
          {message.tone === 'error'
            ? <AlertCircle size={13} aria-hidden="true" />
            : <Info size={13} aria-hidden="true" />}
          <span>{message.text}</span>
        </div>
      )}

      <div className="material-form-actions">
        <p className="material-form-required-hint">
          <span aria-hidden="true">*</span> — обязательные поля. Данные проверяются до отправки.
        </p>
        <div className="material-form-buttons">
          {editing ? (
            <button type="button" className="material-secondary-button" onClick={onCancelEdit} disabled={busy}>
              <X size={13} aria-hidden="true" />
              Отменить
            </button>
          ) : (
            <button type="button" className="material-secondary-button" onClick={onSave} disabled={busy}>
              {busy
                ? <LoaderCircle size={13} className="material-spinner" aria-hidden="true" />
                : <Save size={13} aria-hidden="true" />}
              Сохранить
            </button>
          )}
          <button type="submit" className="material-primary-button" disabled={busy}>
            {busy
              ? <LoaderCircle size={13} className="material-spinner" aria-hidden="true" />
              : editing ? <Save size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
            {editing ? 'Сохранить изменения' : 'Создать и выбрать'}
          </button>
        </div>
      </div>
    </form>
  )
}

interface TextFieldProps {
  name: string
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
  hint?: string
  placeholder?: string
  maxLength?: number
  required?: boolean
  className?: string
  inputRef?: RefObject<HTMLInputElement | null>
}

function TextField(props: TextFieldProps): JSX.Element {
  const { name, label, value, onChange, error, hint, placeholder, maxLength, required, className, inputRef } = props
  return (
    <label className={`material-field ${error ? 'invalid' : ''} ${className ?? ''}`.trim()}>
      <span className="material-field-label">
        {label}
        {required && <span className="material-required" aria-hidden="true"> *</span>}
      </span>
      <input
        id={name}
        name={name}
        type="text"
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        ref={inputRef}
        aria-required={required ? true : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${name}-error` : hint ? `${name}-hint` : undefined}
      />
      {hint && !error && <span className="material-field-hint" id={`${name}-hint`}>{hint}</span>}
      {error && (
        <span className="material-field-error" id={`${name}-error`}>
          <AlertCircle size={11} aria-hidden="true" />
          {error}
        </span>
      )}
    </label>
  )
}

interface NumberFieldProps {
  name: NumericFieldKey
  label: string
  value: string
  onChange: (value: string) => void
  error?: string
  hint?: string
  min: number
  max: number
  step: number
  required?: boolean
}

function NumberField(props: NumberFieldProps): JSX.Element {
  const { name, label, value, onChange, error, hint, min, max, step, required } = props
  return (
    <label className={`material-field ${error ? 'invalid' : ''}`}>
      <span className="material-field-label">
        {label}
        {required && <span className="material-required" aria-hidden="true"> *</span>}
      </span>
      <input
        id={name}
        name={name}
        type="number"
        inputMode="decimal"
        value={value}
        min={min}
        max={max}
        step={step}
        placeholder="—"
        onChange={(event) => onChange(event.target.value)}
        aria-required={required ? true : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${name}-error` : hint ? `${name}-hint` : undefined}
      />
      {hint && !error && <span className="material-field-hint" id={`${name}-hint`}>{hint}</span>}
      {error && (
        <span className="material-field-error" id={`${name}-error`}>
          <AlertCircle size={11} aria-hidden="true" />
          {error}
        </span>
      )}
    </label>
  )
}

interface SelectFieldProps {
  name: string
  label: string
  value: string
  options: string[]
  optionLabel?: (value: string) => string
  onChange: (value: string) => void
  error?: string
  hint?: string
  required?: boolean
}

function SelectField(props: SelectFieldProps): JSX.Element {
  const { name, label, value, options, optionLabel, onChange, error, hint, required } = props
  return (
    <label className={`material-field ${error ? 'invalid' : ''}`}>
      <span className="material-field-label">
        {label}
        {required && <span className="material-required" aria-hidden="true"> *</span>}
      </span>
      <select
        id={name}
        name={name}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-required={required ? true : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${name}-error` : hint ? `${name}-hint` : undefined}
      >
        <option value="">Выберите значение</option>
        {options.map((option) => (
          <option key={option} value={option}>{optionLabel ? optionLabel(option) : option}</option>
        ))}
      </select>
      {hint && !error && <span className="material-field-hint" id={`${name}-hint`}>{hint}</span>}
      {error && (
        <span className="material-field-error" id={`${name}-error`}>
          <AlertCircle size={11} aria-hidden="true" />
          {error}
        </span>
      )}
    </label>
  )
}

interface ColorInputProps {
  value: string
  onChange: (value: string) => void
  label: string
  fallback: string
  inputName?: string
  error?: string
  describedBy?: string
}

function ColorInput(props: ColorInputProps): JSX.Element {
  const { value, onChange, label, fallback, inputName, error, describedBy } = props
  const colorValue = normalizeHex(value) ?? fallback
  const hexId = inputName ? `${inputName}-hex` : undefined
  return (
    <div className={`material-color-input ${error ? 'invalid' : ''}`}>
      <input
        type="color"
        className="material-color-native"
        value={colorValue}
        onChange={(event) => onChange(event.target.value.toUpperCase())}
        aria-label={`${label}: выбрать цвет`}
      />
      <input
        id={hexId}
        name={inputName}
        type="text"
        className="material-hex-input"
        value={value}
        maxLength={7}
        spellCheck={false}
        placeholder="#RRGGBB"
        onChange={(event) => onChange(event.target.value)}
        aria-label={`${label}: HEX-код`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error && inputName ? `${inputName}-error` : describedBy}
      />
    </div>
  )
}

function createEmptyForm(color: string): MaterialFormState {
  return {
    name: '',
    manufacturer: '',
    brand: '',
    type: '',
    color: normalizeHex(color) ?? DEFAULT_COLOR,
    colorName: '',
    densityGPerCm3: '',
    nozzleMin: '',
    nozzleRecommended: '',
    nozzleMax: '',
    bedTemp: '',
    bedTempMin: '',
    bedTempMax: '',
    maxVolumetricSpeed: '',
    fanMin: '',
    fanMax: '',
    chamberTemp: '',
    dryingTemperatureC: '',
    dryingHours: '',
    enclosureRecommended: false,
    notes: ''
  }
}

function formFromMaterial(material: MaterialInfo): MaterialFormState {
  return {
    name: material.name,
    manufacturer: material.manufacturer ?? '',
    brand: material.brand ?? '',
    type: material.type.toUpperCase(),
    color: normalizeHex(material.color) ?? DEFAULT_COLOR,
    colorName: material.colorName ?? '',
    densityGPerCm3: formatNumber(material.densityGPerCm3),
    nozzleMin: formatNumber(material.nozzleMin),
    nozzleRecommended: formatNumber(material.nozzleRecommended),
    nozzleMax: formatNumber(material.nozzleMax),
    bedTemp: formatNumber(material.bedTemp),
    bedTempMin: formatNumber(material.bedTempMin),
    bedTempMax: formatNumber(material.bedTempMax),
    maxVolumetricSpeed: formatNumber(material.maxVolumetricSpeed),
    fanMin: formatNumber(material.fanMin),
    fanMax: formatNumber(material.fanMax),
    chamberTemp: formatNumber(material.chamberTemp),
    dryingTemperatureC: formatNumber(material.dryingTemperatureC),
    dryingHours: formatNumber(material.dryingHours),
    enclosureRecommended: material.enclosureRecommended ?? false,
    notes: material.notes ?? ''
  }
}

function buildMaterialInput(form: MaterialFormState): ValidationResult {
  const errors: MaterialFormErrors = {}

  const name = form.name.trim()
  if (!name) errors.name = 'Укажите название материала.'
  const manufacturer = form.manufacturer.trim()
  if (!manufacturer) errors.manufacturer = 'Укажите производителя материала.'
  const brand = form.brand.trim()
  if (!brand) errors.brand = 'Укажите марку или линейку материала.'
  const type = form.type.trim().toUpperCase()
  if (!type) errors.type = 'Выберите тип материала.'
  else if (!/^[A-Z][A-Z0-9+._-]{1,20}$/.test(type)) {
    errors.type = 'Тип записывается латиницей: PLA, PETG, ABS, PA…'
  }
  const color = normalizeHex(form.color)
  if (!color) errors.color = 'Укажите цвет в формате #RRGGBB.'

  const numeric = (
    key: NumericFieldKey,
    label: string,
    min: number,
    max: number,
    options: { required?: boolean; integer?: boolean } = {}
  ): number | undefined => {
    const raw = form[key].trim()
    if (!raw) {
      if (options.required) errors[key] = `Заполните поле «${label}».`
      return undefined
    }
    const parsed = Number(raw.replace(',', '.'))
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      errors[key] = `${label}: допустимо от ${min} до ${max}${options.integer ? ' (целое число)' : ''}.`
      return undefined
    }
    return options.integer ? Math.round(parsed) : Math.round(parsed * 1000) / 1000
  }

  const density = numeric('densityGPerCm3', 'Плотность, г/см³', 0.5, 3, { required: true })
  const nozzleMin = numeric('nozzleMin', 'Минимальная температура сопла, °C', 120, 400, { required: true, integer: true })
  const nozzleRecommended = numeric('nozzleRecommended', 'Рекомендуемая температура сопла, °C', 120, 400, { required: true, integer: true })
  const nozzleMax = numeric('nozzleMax', 'Максимальная температура сопла, °C', 120, 400, { required: true, integer: true })
  if (
    nozzleMin !== undefined && nozzleRecommended !== undefined && nozzleMax !== undefined &&
    !(nozzleMin <= nozzleRecommended && nozzleRecommended <= nozzleMax)
  ) {
    errors.nozzleRecommended = 'Температуры сопла должны возрастать: минимум ≤ рекомендуемая ≤ максимум.'
  }
  const bedTemp = numeric('bedTemp', 'Температура стола, °C', 0, 160, { required: true, integer: true })
  const bedTempMin = numeric('bedTempMin', 'Минимальная температура стола, °C', 0, 160, { integer: true })
  const bedTempMax = numeric('bedTempMax', 'Максимальная температура стола, °C', 0, 160, { integer: true })
  if (bedTempMin !== undefined && bedTempMax !== undefined && bedTempMin > bedTempMax) {
    errors.bedTempMin = 'Минимум температуры стола не может быть больше максимума.'
  }
  const maxVolumetricSpeed = numeric('maxVolumetricSpeed', 'Максимальный объёмный расход, мм³/с', 0.1, 100)
  const fanMin = numeric('fanMin', 'Минимальный обдув, %', 0, 100, { integer: true })
  const fanMax = numeric('fanMax', 'Максимальный обдув, %', 0, 100, { integer: true })
  if (fanMin !== undefined && fanMax !== undefined && fanMin > fanMax) {
    errors.fanMin = 'Минимальный обдув не может быть больше максимального.'
  }
  const chamberTemp = numeric('chamberTemp', 'Температура камеры, °C', 0, 100, { integer: true })
  const dryingTemperatureC = numeric('dryingTemperatureC', 'Температура сушки, °C', 30, 120, { integer: true })
  const dryingHours = numeric('dryingHours', 'Время сушки, часы', 0.5, 48)

  if (Object.keys(errors).length > 0) return { input: null, errors }

  const input: MaterialInput = {
    name,
    manufacturer,
    brand,
    type,
    color: color!,
    colorName: form.colorName.trim(),
    densityGPerCm3: density!,
    nozzleMin: nozzleMin!,
    nozzleRecommended: nozzleRecommended!,
    nozzleMax: nozzleMax!,
    bedTemp: bedTemp!,
    ...(bedTempMin !== undefined ? { bedTempMin } : {}),
    ...(bedTempMax !== undefined ? { bedTempMax } : {}),
    ...(maxVolumetricSpeed !== undefined ? { maxVolumetricSpeed } : {}),
    ...(fanMin !== undefined ? { fanMin } : {}),
    ...(fanMax !== undefined ? { fanMax } : {}),
    ...(chamberTemp !== undefined ? { chamberTemp } : {}),
    ...(dryingTemperatureC !== undefined ? { dryingTemperatureC } : {}),
    ...(dryingHours !== undefined ? { dryingHours } : {}),
    enclosureRecommended: form.enclosureRecommended,
    notes: form.notes.trim()
  }

  return { input, errors }
}

function findCreatedMaterial(
  previousIds: ReadonlySet<string>,
  materials: MaterialInfo[],
  input: MaterialInput
): MaterialInfo | null {
  const customs = materials.filter((material) => material.source === 'custom')
  const fresh = materials.filter((material) => !previousIds.has(material.id))
  const freshCustoms = fresh.filter((material) => material.source === 'custom')
  const normalizedType = input.type.toUpperCase()
  const matches = (material: MaterialInfo): boolean =>
    material.name === input.name && material.type.toUpperCase() === normalizedType
  const named = freshCustoms.find(matches) ?? fresh.find(matches) ?? customs.find(matches)
  if (named) return named
  if (freshCustoms.length > 0) return freshCustoms[0]
  if (fresh.length > 0) return fresh[0]
  return customs[0] ?? null
}

function normalizeHex(value: string | null | undefined): string | null {
  if (!value) return null
  const match = value.trim().match(/^#?([0-9a-fA-F]{6})$/)
  return match ? `#${match[1].toUpperCase()}` : null
}

function formatNumber(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
}

function positiveNumber(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function formatNozzle(material: MaterialInfo): string {
  const min = positiveNumber(material.nozzleMin)
  const max = positiveNumber(material.nozzleMax)
  if (min !== null && max !== null) return `${min}–${max} °C`
  const recommended = positiveNumber(material.nozzleRecommended)
  if (recommended !== null) return `${recommended} °C`
  if (min !== null) return `от ${min} °C`
  if (max !== null) return `до ${max} °C`
  return 'не указано'
}

function formatNozzleHint(material: MaterialInfo): string {
  const parts: string[] = []
  const min = positiveNumber(material.nozzleMin)
  const max = positiveNumber(material.nozzleMax)
  const recommended = positiveNumber(material.nozzleRecommended)
  if (min !== null && max !== null) parts.push(`диапазон ${min}–${max} °C`)
  else if (min !== null) parts.push(`минимум ${min} °C`)
  else if (max !== null) parts.push(`максимум ${max} °C`)
  if (recommended !== null) parts.push(`рекомендуемая ${recommended} °C`)
  return parts.length > 0 ? `Сопло: ${parts.join(', ')}` : 'Температура сопла не указана'
}

function formatBed(material: MaterialInfo): string {
  const bed = positiveNumber(material.bedTemp)
  if (bed !== null) return `${bed} °C`
  const min = positiveNumber(material.bedTempMin)
  const max = positiveNumber(material.bedTempMax)
  if (min !== null && max !== null) return `${min}–${max} °C`
  return 'не указано'
}

function formatBedHint(material: MaterialInfo): string {
  const parts: string[] = []
  const bed = positiveNumber(material.bedTemp)
  const min = positiveNumber(material.bedTempMin)
  const max = positiveNumber(material.bedTempMax)
  if (bed !== null) parts.push(`рабочая ${bed} °C`)
  if (min !== null && max !== null) parts.push(`диапазон ${min}–${max} °C`)
  else if (min !== null) parts.push(`минимум ${min} °C`)
  else if (max !== null) parts.push(`максимум ${max} °C`)
  return parts.length > 0 ? `Стол: ${parts.join(', ')}` : 'Температура стола не указана'
}

function sourceLabel(source: MaterialInfo['source']): string {
  if (source === 'custom') return 'Свой'
  if (source === 'installed') return 'Установлен'
  if (source === 'preset') return 'Пресет'
  return 'Каталог'
}

function typeOptionLabel(type: string): string {
  return type === 'PVA' ? 'PVA (поддержка)' : type
}