import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Download, Info, LoaderCircle, RotateCcw, X } from 'lucide-react'
import type { AiEvent, BootstrapData, ChatAttachment, PrinterDevice, ProjectState, SliceRecord, UpdateStatus } from '../../shared/types'
import { TitleBar } from './components/TitleBar'
import { Sidebar, type AppView } from './components/Sidebar'
import { AIView, type LiveRun } from './components/AIView'
import { ModelsView } from './components/ModelsView'
import { GCodeView } from './components/GCodeView'
import { PrintersView } from './components/PrintersView'
import { MaterialDialog } from './components/MaterialDialog'
import { MaintenanceDialog } from './components/MaintenanceDialog'
import { PrinterSettingsDialog } from './components/PrinterSettingsDialog'
import { SettingsView } from './components/SettingsView'
import { CalibrationView, AboutView } from './components/InfoViews'
import { SetupWizard } from './components/SetupWizard'
import { Viewer3D } from './components/Viewer3D'
import { activeModel, activeVersion } from './lib/project'

interface Toast {
  tone: 'success' | 'error' | 'info'
  text: string
}

interface FullscreenViewer {
  modelId: string
  versionId?: string
}

type UpdatePrompt = Extract<UpdateStatus, { state: 'available' | 'downloading' | 'downloaded' }>

export default function App() {
  const [data, setData] = useState<BootstrapData | null>(null)
  const [view, setView] = useState<AppView>('ai')
  const [liveRun, setLiveRun] = useState<LiveRun | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [operation, setOperation] = useState<{ stage: string; message: string; percent: number } | null>(null)
  const [toast, setToast] = useState<Toast | null>(null)
  const [fullscreen, setFullscreen] = useState<FullscreenViewer | null>(null)
  const [startupError, setStartupError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [photos, setPhotos] = useState<ChatAttachment[]>([])
  const [materialDialog, setMaterialDialog] = useState(false)
  const [maintenanceDialog, setMaintenanceDialog] = useState<{ initial: { deviceId: string; procedureId: string; title: string; sourceUrl: string } | null; deviceId?: string } | null>(null)
  const [printerSettingsDeviceId, setPrinterSettingsDeviceId] = useState<string | null>(null)
  const [setupOpen, setSetupOpen] = useState(false)
  const [updatePrompt, setUpdatePrompt] = useState<UpdatePrompt | null>(null)
  const dismissedUpdateRef = useRef('')
  const installAfterDownloadRef = useRef(false)

  const project = data?.project ?? null
  const model = project ? activeModel(project) : null
  const version = project ? activeVersion(project) : null
  const materialColor = project?.materialColor || data?.materials.find((m) => m.id === project?.materialId)?.color || '#2f7ef7'

  useEffect(() => {
    let canceled = false
    window.api.getBootstrap().then((bootstrap) => {
      if (!canceled) setData(bootstrap)
    }).catch((error) => {
      if (!canceled) setStartupError(error instanceof Error ? error.message : String(error))
    })
    const removeProject = window.api.onProjectUpdated((incoming) => {
      setData((current) => current ? { ...current, project: incoming } : current)
    })
    const removeBootstrap = window.api.onBootstrapUpdated((incoming) => {
      setData(incoming)
    })
    const removeOperation = window.api.onOperationProgress((progress) => {
      setOperation({ stage: progress.stage, message: progress.message, percent: progress.percent })
    })
    const removeDevices = window.api.onDevicesUpdated((incoming: PrinterDevice[]) => {
      setData((current) => current ? { ...current, devices: incoming } : current)
    })
    const removeAi = window.api.onAiEvent((event) => handleAiEvent(event))
    return () => {
      canceled = true
      removeProject()
      removeBootstrap()
      removeOperation()
      removeDevices()
      removeAi()
    }
  }, [])

  useEffect(() => {
    if (data?.showSetup) setSetupOpen(true)
  }, [data?.showSetup])

  useEffect(() => {
    const handleStatus = (status: UpdateStatus): void => {
      if (status.state === 'available' || status.state === 'downloading' || status.state === 'downloaded') {
        if (!status.version || status.version === dismissedUpdateRef.current) return
        setUpdatePrompt(status)
        if (status.state === 'downloaded' && installAfterDownloadRef.current) {
          installAfterDownloadRef.current = false
          void installUpdateFromPrompt()
        }
        return
      }
      if (status.state === 'error') {
        installAfterDownloadRef.current = false
        setUpdatePrompt(null)
        setToast({ tone: 'error', text: status.message ?? 'Не удалось проверить обновления.' })
        return
      }
      if (status.state === 'not-available' || status.state === 'disabled' || status.state === 'portable') {
        setUpdatePrompt(null)
      }
    }
    const remove = window.api.onUpdateStatus((status) => handleStatus(status))
    void window.api.getUpdateStatus().then((result) => {
      if (result.ok && result.data) handleStatus(result.data)
    })
    return remove
  }, [])

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') setFullscreen(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    setPhotos([])
    setMaterialDialog(false)
    setMaintenanceDialog(null)
    setPrinterSettingsDeviceId(null)
  }, [project?.id])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), 5500)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    let depth = 0
    const enter = (event: DragEvent): void => {
      if (!event.dataTransfer?.types.includes('Files')) return
      event.preventDefault()
      depth++
      setDragging(true)
    }
    const over = (event: DragEvent): void => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }
    const leave = (event: DragEvent): void => {
      event.preventDefault()
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const drop = async (event: DragEvent): Promise<void> => {
      event.preventDefault()
      depth = 0
      setDragging(false)
      const files = Array.from(event.dataTransfer?.files ?? [])
      const paths = files.map((file) => window.api.getPathForFile(file)).filter(Boolean)
      if (paths.length === 0) return
      const photoPaths = paths.filter((path) => /\.(jpe?g|png|webp|bmp)$/i.test(path))
      const modelPaths = paths.filter((path) => /\.(stl|3mf)$/i.test(path))
      if (photoPaths.length > 0) {
        const result = await window.api.addPhotoPaths(photoPaths)
        if (result.ok && result.data) {
          setPhotos((current) => [...current, ...result.data as ChatAttachment[]])
          notify('success', `Добавлено фотографий: ${result.data.length}.`)
        } else notify('error', result.error ?? 'Не удалось добавить фотографии.')
      }
      if (modelPaths.length > 0) {
        setOperation({ stage: 'import', message: 'Импортирую и анализирую модель…', percent: 10 })
        const result = await window.api.importModelPaths(modelPaths)
        setOperation(null)
        if (result.ok && result.data) {
          setData((current) => current ? { ...current, project: result.data as ProjectState } : current)
          notify('success', 'Модель импортирована и проанализирована.')
        } else {
          notify('error', result.error ?? 'Не удалось импортировать модель.')
        }
      }
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [])

  function handleAiEvent(event: AiEvent): void {
    if (event.type === 'run-start') {
      setAiBusy(true)
      setLiveRun({ runId: event.runId, messageId: event.messageId, userMessage: event.userMessage, steps: [], text: '' })
      return
    }
    if (event.type === 'ui-action') {
      if (event.action === 'open-material-catalog') setMaterialDialog(true)
      return
    }
    if (event.type === 'step') {
      setLiveRun((current) => {
        if (!current || current.runId !== event.runId) return current
        const steps = current.steps.filter((step) => step.id !== event.step.id)
        steps.push(event.step)
        return { ...current, steps: steps.sort((a, b) => a.startedAt.localeCompare(b.startedAt)) }
      })
      return
    }
    if (event.type === 'text') {
      setLiveRun((current) => current && current.runId === event.runId ? { ...current, text: event.text } : current)
      return
    }
    if (event.type === 'run-complete') {
      setAiBusy(false)
      setLiveRun(null)
      setData((current) => {
        if (!current) return current
        const messages = current.project.messages.some((m) => m.id === event.message.id)
          ? current.project.messages
          : [...current.project.messages, event.message]
        return { ...current, project: { ...current.project, messages } }
      })
      setOperation(null)
      return
    }
    if (event.type === 'run-error') {
      setAiBusy(false)
      setLiveRun(null)
      setOperation(null)
      setToast({ tone: 'error', text: event.error })
      setData((current) => {
        if (!current) return current
        const messages = current.project.messages.some((m) => m.id === event.message.id)
          ? current.project.messages
          : [...current.project.messages, event.message]
        return { ...current, project: { ...current.project, messages } }
      })
    }
  }

  const notify = (tone: Toast['tone'], text: string): void => setToast({ tone, text })

  function updateProject(next: ProjectState): void {
    setData((current) => current ? { ...current, project: next } : current)
  }

  async function sendMessage(text: string, photoIds: string[] = []): Promise<void> {
    if (aiBusy) return
    setAiBusy(true)
    try {
      const result = await window.api.sendAiMessage(text, photoIds)
      if (!result.ok) {
        setAiBusy(false)
        notify('error', result.error ?? 'AI не смог принять запрос.')
      } else {
        setPhotos([])
        if (view !== 'ai') setView('ai')
      }
    } catch (error) {
      setAiBusy(false)
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  async function pickPhotos(): Promise<void> {
    const result = await window.api.pickPhotos()
    if (!result.ok) { notify('error', result.error ?? 'Не удалось добавить фотографии.'); return }
    if (result.data && result.data.length > 0) {
      setPhotos((current) => [...current, ...result.data as ChatAttachment[]])
      notify('success', `Добавлено фотографий: ${result.data.length}.`)
    }
  }

  async function pastePhoto(): Promise<void> {
    const result = await window.api.addClipboardPhoto()
    if (!result.ok) { notify('error', result.error ?? 'Не удалось вставить изображение из буфера обмена.'); return }
    if (result.data && result.data.length > 0) {
      setPhotos((current) => [...current, ...result.data as ChatAttachment[]])
      notify('success', 'Скриншот добавлен в чат.')
    } else {
      notify('info', 'В буфере обмена нет изображения.')
    }
  }

  async function clearChat(): Promise<void> {
    if (!window.confirm('Очистить историю чата? Это действие нельзя отменить.')) return
    const result = await window.api.clearChat()
    if (!result.ok || !result.data) { notify('error', result.error ?? 'Не удалось очистить чат.'); return }
    setData((current) => current ? { ...current, project: result.data as ProjectState } : current)
    setPhotos([])
    setLiveRun(null)
    notify('success', 'История чата очищена.')
  }

  useEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const hasImage = Array.from(event.clipboardData?.items ?? []).some((item) => item.kind === 'file' && item.type.startsWith('image/'))
      if (!hasImage) return
      event.preventDefault()
      void pastePhoto()
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  async function removePhoto(photoId: string): Promise<void> {
    setPhotos((current) => current.filter((photo) => photo.id !== photoId))
    const result = await window.api.removeAttachment(photoId)
    if (!result.ok) notify('error', result.error ?? 'Не удалось убрать фотографию.')
  }

  async function stopRun(): Promise<void> {
    if (!liveRun) return
    await window.api.cancelAiRun(liveRun.runId)
  }

  async function installUpdateFromPrompt(): Promise<void> {
    const result = await window.api.installUpdate()
    if (!result.ok) {
      installAfterDownloadRef.current = false
      setToast({ tone: 'error', text: result.error ?? 'Не удалось установить обновление.' })
    }
  }

  function dismissUpdate(): void {
    if (updatePrompt?.version) dismissedUpdateRef.current = updatePrompt.version
    installAfterDownloadRef.current = false
    setUpdatePrompt(null)
  }

  async function updateNow(): Promise<void> {
    if (!updatePrompt) return
    if (updatePrompt.state === 'downloaded') {
      await installUpdateFromPrompt()
      return
    }
    // autoDownload already starts on update-available; just remember that
    // installation should happen as soon as the archive is ready.
    installAfterDownloadRef.current = true
  }

  async function importFiles(paths?: string[]): Promise<void> {
    try {
      if (paths?.length) {
        setOperation({ stage: 'import', message: 'Импортирую и анализирую модель…', percent: 10 })
        const result = await window.api.importModelPaths(paths)
        setOperation(null)
        if (result.ok && result.data) {
          updateProject(result.data)
          notify('success', 'Модель импортирована и проанализирована.')
        } else notify('error', result.error ?? 'Не удалось импортировать модель.')
        return
      }
      setOperation({ stage: 'import', message: 'Импортирую и анализирую модель…', percent: 10 })
      const result = await window.api.pickAndImportModels()
      setOperation(null)
      if (!result.ok) notify('error', result.error ?? 'Не удалось импортировать модель.')
      else if (result.data) {
        updateProject(result.data)
        notify('success', 'Модель импортирована и проанализирована.')
      }
    } catch (error) {
      setOperation(null)
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  async function prepare(): Promise<void> {
    if (operation) return
    const plateId = project?.plates?.length ? project.activePlateId ?? project.plates[0]?.id : null
    if (plateId) {
      setOperation({ stage: 'preparing', message: 'Готовлю выбранную пластину…', percent: 4 })
      try {
        const result = await window.api.slicePlate(plateId)
        setOperation(null)
        if (result.ok && result.data) {
          updateProject(result.data.project)
          notify('success', `Пластина готова: ${result.data.slice.stats?.layerCount ?? '—'} слоёв, ${result.data.slice.stats?.weightGrams?.toFixed(1) ?? '—'} г.`)
        } else {
          notify('error', result.error ?? 'Не удалось подготовить пластину.')
        }
      } catch (error) {
        setOperation(null)
        notify('error', error instanceof Error ? error.message : String(error))
      }
      return
    }
    setOperation({ stage: 'preparing', message: 'Готовлю профили и запускаю OrcaSlicer…', percent: 4 })
    try {
      const result = await window.api.prepareModel({})
      setOperation(null)
      if (result.ok && result.data) {
        updateProject(result.data.project)
        notify('success', `G-code готов: ${result.data.slice.stats?.layerCount ?? '—'} слоёв, ${result.data.slice.stats?.weightGrams?.toFixed(1) ?? '—'} г.`)
      } else {
        notify('error', result.error ?? 'Не удалось подготовить G-code.')
      }
    } catch (error) {
      setOperation(null)
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  async function selectPlate(plateId: string): Promise<void> {
    try {
      const result = await window.api.selectPlate(plateId)
      if (result.ok && result.data) updateProject(result.data)
      else if (!result.ok) notify('error', result.error ?? 'Не удалось выбрать пластину.')
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  async function selectModel(modelId: string): Promise<void> {
    try {
      const result = await window.api.selectModel(modelId)
      if (result.ok && result.data) updateProject(result.data)
      else if (!result.ok) notify('error', result.error ?? 'Не удалось выбрать модель.')
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  async function preparePlates(): Promise<void> {
    if (operation) return
    setOperation({ stage: 'preparing', message: 'Раскладываю детали по пластинам…', percent: 4 })
    try {
      const result = await window.api.planPlates({})
      setOperation(null)
      if (result.ok && result.data) {
        updateProject(result.data.project)
        const skipped = result.data.skipped.length
        const count = result.data.project.plates?.length ?? 0
        notify('success', `Разложено пластин: ${count}.${skipped ? ` Не поместилось: ${skipped}.` : ''}`)
      } else {
        notify('error', result.error ?? 'Не удалось разложить детали по пластинам.')
      }
    } catch (error) {
      setOperation(null)
      notify('error', error instanceof Error ? error.message : String(error))
    }
  }

  async function openGcode(sliceId?: string): Promise<void> {
    const result = await window.api.openGcode(sliceId)
    if (!result.ok) notify('error', result.error ?? 'Не удалось открыть G-code.')
  }

  function openViewer(): void {
    if (!model || !version) return
    setFullscreen({ modelId: model.id, versionId: version.id })
  }

  function onView(next: AppView): void {
    setView(next)
  }

  const sidebarProject = project ?? ({ name: 'Загрузка…' } as ProjectState)
  const ready = Boolean(data?.aiStatus.available)

  if (startupError) {
    return (
      <div className="app-shell">
        <TitleBar />
        <div className="fatal-screen">
          <span className="fatal-icon"><AlertCircle size={32} /></span>
          <h1>Не удалось запустить 3dprintAI</h1>
          <p>{startupError}</p>
          <button className="primary-button" onClick={() => window.location.reload()}>Повторить</button>
        </div>
      </div>
    )
  }

  if (!data || !project) {
    return (
      <div className="app-shell">
        <TitleBar />
        <div className="boot-screen">
          <div className="boot-logo"><span /><span /><span /><span /></div>
          <h1>3dprintAI</h1>
          <p>Загружаю проект и проверяю инструменты…</p>
          <LoaderCircle size={22} className="spin" />
        </div>
      </div>
    )
  }

  return (
    <div className="app-shell">
      <TitleBar />
      <div className="app-body">
        <Sidebar view={view} onView={onView} project={sidebarProject} devices={data.devices} materials={data.materials} aiReady={ready} onOpenMaterials={() => setMaterialDialog(true)} />
        <div className="content-shell">
          {view === 'ai' && (
            <AIView
              data={data}
              project={project}
              liveRun={liveRun}
              aiBusy={aiBusy}
              operation={operation}
              photos={photos}
              onSend={sendMessage}
              onStop={() => void stopRun()}
              onImport={() => void importFiles()}
              onPickPhotos={() => void pickPhotos()}
              onRemovePhoto={(photoId) => void removePhoto(photoId)}
              onClearChat={() => void clearChat()}
              onPrepare={() => void prepare()}
              onPreparePlates={() => void preparePlates()}
              onSelectPlate={(plateId) => void selectPlate(plateId)}
              onSelectModel={(modelId) => void selectModel(modelId)}
              onOpenViewer={openViewer}
              onOpenSettings={() => setView('settings')}
              onOpenProcedure={(invite) => setMaintenanceDialog({ initial: invite, deviceId: invite.deviceId })}
              onBootstrap={setData}
              notify={notify}
            />
          )}
          {view === 'models' && (
            <ModelsView
              data={data}
              project={project}
              onProject={updateProject}
              onBootstrap={setData}
              notify={notify}
              onOpenViewer={openViewer}
              onOpenGcode={() => setView('gcode')}
            />
          )}
          {view === 'gcode' && (
            <GCodeView
              data={data}
              project={project}
              onProject={updateProject}
              onPrepare={() => void prepare()}
              notify={notify}
              busy={Boolean(operation) || aiBusy}
            />
          )}
          {view === 'printers' && (
            <PrintersView
              data={data}
              project={project}
              busy={Boolean(operation) || aiBusy}
              onBootstrap={setData}
              onProject={updateProject}
              notify={notify}
              onOpenMaintenance={(deviceId) => setMaintenanceDialog({ initial: null, deviceId })}
              onOpenSettings={(deviceId) => setPrinterSettingsDeviceId(deviceId)}
            />
          )}
          {view === 'calibration' && (
            <CalibrationView data={data} project={project} onProject={updateProject} onBootstrap={setData} notify={notify} onNavigate={setView} />
          )}
          {view === 'settings' && (
            <SettingsView data={data} project={project} onBootstrap={setData} onProject={updateProject} notify={notify} onOpenSetup={() => setSetupOpen(true)} />
          )}
          {view === 'about' && <AboutView data={data} notify={notify} />}
        </div>
      </div>

      <MaterialDialog
        open={materialDialog}
        data={data}
        project={project}
        onClose={() => setMaterialDialog(false)}
        onProject={updateProject}
        onBootstrap={setData}
        notify={notify}
      />

      {printerSettingsDeviceId && data.devices.find((device) => device.id === printerSettingsDeviceId) && (
        <PrinterSettingsDialog
          device={data.devices.find((device) => device.id === printerSettingsDeviceId)!}
          materials={data.materials}
          onOpenMaterials={() => { setPrinterSettingsDeviceId(null); setMaterialDialog(true) }}
          onClose={() => setPrinterSettingsDeviceId(null)}
          onBootstrap={setData}
          notify={notify}
        />
      )}

      <MaintenanceDialog
        open={maintenanceDialog !== null}
        data={data}
        initial={maintenanceDialog?.initial ?? null}
        initialDeviceId={maintenanceDialog?.deviceId ?? null}
        onClose={() => setMaintenanceDialog(null)}
        onBootstrap={setData}
        notify={notify}
      />

      {operation && view !== 'ai' && (
        <div className="global-operation">
          <LoaderCircle size={15} className="spin" />
          <span>{operation.message}</span>
          <span>{Math.round(operation.percent)}%</span>
        </div>
      )}

      {setupOpen && (
        <SetupWizard
          data={data}
          onBootstrap={setData}
          onClose={() => setSetupOpen(false)}
          onOpenSettings={() => { setSetupOpen(false); setView('settings') }}
          notify={notify}
        />
      )}

      {updatePrompt && (
        <div className="update-modal-backdrop" role="dialog" aria-modal="true" aria-label="Доступно обновление 3dprintAI">
          <div className="update-modal">
            <div className="update-modal-head">
              <span className="update-modal-icon"><Download size={21} /></span>
              <div>
                <span className="eyebrow">Обновление 3dprintAI</span>
                <h2>{updatePrompt.state === 'downloaded' ? `Версия ${updatePrompt.version} готова` : `Доступна версия ${updatePrompt.version ?? ''}`}</h2>
              </div>
              <button className="icon-button" onClick={dismissUpdate} title="Закрыть"><X size={16} /></button>
            </div>
            <p className="update-modal-text">
              {updatePrompt.state === 'downloaded'
                ? 'Обновление скачано. Перезапустить приложение и установить сейчас?'
                : updatePrompt.state === 'downloading'
                  ? 'Скачиваем обновление в фоне. Можно подождать или отложить установку.'
                  : 'Скачаем обновление в фоне. После загрузки приложение перезапустится и установит его.'}
            </p>
            {updatePrompt.state === 'downloading' && (
              <div className="update-modal-progress">
                <div className="update-progress"><span style={{ width: `${updatePrompt.percent ?? 0}%` }} /></div>
                <span>{updatePrompt.percent ?? 0}%</span>
              </div>
            )}
            <div className="update-modal-actions">
              <button className="secondary-button" onClick={dismissUpdate}>Позже</button>
              <button className="primary-button" onClick={() => void updateNow()} disabled={updatePrompt.state === 'downloading'}>
                {updatePrompt.state === 'downloading' ? <LoaderCircle size={15} className="spin" /> : updatePrompt.state === 'downloaded' ? <RotateCcw size={15} /> : <Download size={15} />}
                {updatePrompt.state === 'downloading' ? 'Скачивается…' : updatePrompt.state === 'downloaded' ? 'Обновить и перезапустить' : 'Обновить'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.tone}`}>
          {toast.tone === 'success' ? <CheckCircle2 size={18} /> : toast.tone === 'error' ? <AlertCircle size={18} /> : <Info size={18} />}
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)}><X size={14} /></button>
        </div>
      )}

      {fullscreen && (
        <div className="viewer-overlay">
          <div className="viewer-overlay-head">
            <div><span className="eyebrow">3D-просмотр</span><h2>{model?.name}</h2></div>
            <button className="icon-button" onClick={() => setFullscreen(null)}><X size={19} /></button>
          </div>
          <Viewer3D modelId={fullscreen.modelId} versionId={fullscreen.versionId} color={materialColor} className="fullscreen-viewer" />
        </div>
      )}

      {dragging && (
        <div className="drag-overlay">
          <div className="drag-card">
            <span className="drag-icon"><PlusIcon /></span>
            <h2>Отпустите файл</h2>
            <p>STL или 3MF будет добавлен в проект и проверен</p>
          </div>
        </div>
      )}
    </div>
  )
}

function PlusIcon() {
  return <svg width="30" height="30" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
}
